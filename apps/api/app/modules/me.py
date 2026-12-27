"""The signed-in user's own account."""

from __future__ import annotations

from datetime import date
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Header, Request
from pydantic import Field

from app.auth.context import BaseCtxDep, Ctx, CtxDep, Role, hash_device_id, log_denied
from app.core.errors import (
    bad_request,
    error_responses,
    forbidden,
    rate_limited,
    unavailable,
)
from app.core.schemas import RequestModel, ResponseModel
from app.integrations.ai.registry import ai_configured
from app.integrations.supabase_admin import AuthAdminError
from app.modules.referrals import ClaimResult, claim_on_sign_in

router = APIRouter(prefix="/me", tags=["me"])

FeatureMode = Literal["all_users", "enrolled", "courses", "coming_soon"]


class FeatureState(ResponseModel):
    key: str
    title: str
    mode: FeatureMode
    allowed: bool


class MyEnrollment(ResponseModel):
    course_id: UUID
    course_slug: str
    course_title: str
    course_icon: str | None
    access_until: date | None
    has_access: bool


class Me(ResponseModel):
    id: UUID
    role: Role
    full_name: str
    email: str
    phone: str | None
    must_change_password: bool
    features: list[FeatureState]
    enrollments: list[MyEnrollment]


class UpdateMe(RequestModel):
    full_name: str | None = Field(default=None, min_length=1, max_length=120)
    phone: str | None = Field(default=None, min_length=7, max_length=20, pattern=r"^[0-9+ -]+$")


class ChangePassword(RequestModel):
    new_password: str = Field(min_length=10, max_length=72)


class SessionStart(RequestModel):
    device_label: str = Field(default="", max_length=120)
    # The referral code the person gave when they signed up, if any. It is
    # claimed here, at the first sign-in. Anything unusable is ignored: a bad
    # code never stops a sign-in.
    referral_code: str | None = Field(default=None, max_length=200)


class SessionStarted(ResponseModel):
    device: Literal["ok", "limit"]
    # What happened to `referral_code`. Null when none was sent or the caller
    # is not a general user.
    referral: ClaimResult | None = None


class Done(ResponseModel):
    ok: Literal[True] = True


async def _load_me(ctx: Ctx, request: Request) -> Me:
    p = ctx.principal
    # AI practice reads as "Coming soon" until a provider key is configured,
    # whatever the feature switch says.
    ai_ready = ai_configured(request.app.state)
    # One statement for both lists: every statement is a round trip to a
    # database in another country, and this route is called on every page.
    row = await ctx.db.fetchrow("select features, enrollments from app.my_account()")
    assert row is not None
    features: list[dict[str, Any]] = row["features"]
    enrollments: list[dict[str, Any]] = row["enrollments"]
    return Me(
        id=p.user_id,
        role=p.role,
        full_name=p.full_name,
        email=p.email,
        phone=p.phone,
        must_change_password=p.must_change_password,
        features=[
            FeatureState(
                key=f["feature_key"],
                title=f["title"],
                mode="coming_soon" if hidden else f["mode"],
                allowed=f["allowed"] and not hidden,
            )
            for f in features
            for hidden in [f["feature_key"] == "ai_practice" and not ai_ready]
        ],
        enrollments=[MyEnrollment(**e) for e in enrollments],
    )


@router.get("", response_model=Me, responses=error_responses(401, 403), summary="My account")
async def get_me(request: Request, ctx: BaseCtxDep) -> Me:
    """Profile, enrollments and the features this user may use. Drives the app shell."""
    return await _load_me(ctx, request)


@router.patch(
    "", response_model=Me, responses=error_responses(401, 403, 422), summary="Update my details"
)
async def update_me(body: UpdateMe, request: Request, ctx: CtxDep) -> Me:
    """General users and staff may change their own name and phone.

    A student's name and phone are printed in the watermark and shown on the
    leaderboard, so only the academy changes them: 403 `managed_by_academy`.
    """
    changed = sorted(body.model_fields_set & {"full_name", "phone"})
    changed = [name for name in changed if getattr(body, name) is not None]
    if not changed:
        return await _load_me(ctx, request)
    if ctx.principal.role == "student":
        log_denied(request, "managed_by_academy", ctx.principal.user_id)
        raise forbidden(
            "managed_by_academy", "Ask WINGZ Academy to change your name or phone number."
        )
    row = await ctx.db.fetchrow(
        """
        update app.profiles
        set full_name = coalesce($2, full_name), phone = coalesce($3, phone)
        where id = $1
        returning full_name, phone
        """,
        ctx.principal.user_id,
        body.full_name,
        body.phone,
    )
    # Which fields, never their values.
    await ctx.audit(
        "profile.updated",
        entity_type="profile",
        entity_id=ctx.principal.user_id,
        details={"fields": changed},
    )
    me = await _load_me(ctx, request)
    if row is not None:
        me.full_name, me.phone = row["full_name"], row["phone"]
    return me


@router.post(
    "/password",
    response_model=Done,
    responses=error_responses(400, 401, 403, 422, 429, 503),
    summary="Set a new password",
)
async def change_password(body: ChangePassword, request: Request, ctx: BaseCtxDep) -> Done:
    """Also completes the forced password change of an admin-created account."""
    allowed, retry_after = request.app.state.sensitive_limiter.hit(
        f"password:{ctx.principal.user_id}"
    )
    if not allowed:
        raise rate_limited(retry_after)
    local_part = ctx.principal.email.split("@")[0]
    if len(local_part) >= 4 and local_part in body.new_password.lower():
        raise bad_request("weak_password", "Choose a password that does not contain your email.")
    try:
        await request.app.state.auth_admin.set_password(ctx.principal.user_id, body.new_password)
    except AuthAdminError as exc:
        if exc.code in ("weak_password", "same_password"):
            raise bad_request(
                "weak_password", "Please choose a stronger, different password."
            ) from exc
        raise unavailable("auth_unavailable", "Could not change the password. Try again.") from exc
    await ctx.db.execute("select app.mark_password_changed()")
    await ctx.audit("auth.password_changed", entity_type="profile", entity_id=ctx.principal.user_id)
    return Done()


@router.post(
    "/session",
    response_model=SessionStarted,
    # `referral` is left out of the answer when there is nothing to say.
    response_model_exclude_none=True,
    responses=error_responses(401, 403, 422),
    summary="Record a sign-in and register this device",
)
async def start_session(
    body: SessionStart,
    ctx: BaseCtxDep,
    x_device_id: Annotated[str, Header(min_length=16, max_length=128)],
) -> SessionStarted:
    """Called once by the web server right after sign-in."""
    result: str = await ctx.db.fetchval(
        "select app.register_device($1, $2)", hash_device_id(x_device_id), body.device_label
    )
    referral = await claim_on_sign_in(ctx, body.referral_code)
    details = {"device": result}
    if referral == "claimed":
        details["referral"] = "claimed"
    await ctx.audit("auth.sign_in", details=details)
    return SessionStarted(device="ok" if result == "ok" else "limit", referral=referral)
