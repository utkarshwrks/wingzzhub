"""The one place where a request is authenticated and authorised.

Every route (except the health check) depends on `get_ctx` or something built
on it. It:

1. verifies the access token (signature, expiry, audience, issuer);
2. opens a database transaction and binds it to the caller, so row-level
   security applies to every query the route makes;
3. loads the caller's role and status from the database (never from the token);
4. rejects logged-out sessions and blocked accounts immediately;
5. applies the per-user rate limit.

The transaction commits when the route returns and rolls back if it raises, so
a multi-step write either happens completely or not at all.
"""

from __future__ import annotations

import hashlib
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass
from typing import Annotated, Any, Literal
from uuid import UUID

import asyncpg
from fastapi import Depends, Header, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.core.errors import forbidden, rate_limited, unauthorized

logger = logging.getLogger("wingz.auth")

Role = Literal["user", "student", "trainer", "admin"]

_bearer = HTTPBearer(auto_error=False, description="Supabase access token")


@dataclass(frozen=True)
class Principal:
    user_id: UUID
    session_id: UUID
    role: Role
    full_name: str
    email: str
    phone: str | None
    must_change_password: bool

    @property
    def is_staff(self) -> bool:
        return self.role in ("admin", "trainer")


@dataclass
class Ctx:
    principal: Principal
    db: asyncpg.Connection[Any]
    request_id: str
    ip: str | None

    async def audit(
        self,
        action: str,
        *,
        entity_type: str | None = None,
        entity_id: UUID | None = None,
        details: dict[str, Any] | None = None,
    ) -> None:
        """Record a sign-in or a write in the audit log. Never pass personal data."""
        await self.db.execute(
            """
            insert into app.audit_log
              (actor_id, actor_role, action, entity_type, entity_id, request_id, ip, details)
            values ($1, $2::app.user_role, $3, $4, $5, $6, $7::inet, $8::jsonb)
            """,
            self.principal.user_id,
            self.principal.role,
            action,
            entity_type,
            entity_id,
            self.request_id,
            self.ip if self.ip and self.ip != "unknown" else None,
            details or {},
        )


def log_denied(request: Request, reason: str, user_id: UUID | None = None) -> None:
    logger.warning(
        "permission_denied",
        extra={
            "event": "permission_denied",
            "reason": reason,
            "request_id": getattr(request.state, "request_id", None),
            "route": getattr(request.scope.get("route"), "path", None),
            "user_id": str(user_id) if user_id else None,
            "ip_hash": getattr(request.state, "ip_hash", None),
        },
    )


async def _base_ctx(
    request: Request,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
) -> AsyncIterator[Ctx]:
    state = request.app.state
    if credentials is None or not credentials.credentials:
        log_denied(request, "missing_token")
        raise unauthorized()

    claims = await state.verifier.verify(credentials.credentials)
    request.state.user_id = str(claims.user_id)

    allowed, retry_after = state.user_limiter.hit(f"user:{claims.user_id}")
    if not allowed:
        raise rate_limited(retry_after)

    async with state.pool.acquire() as conn, conn.transaction():
        # One round trip: tell row-level security who is calling, and load the
        # caller's role, status and whether this session still exists.
        # auth_context answers only for the caller the transaction is bound
        # to. It is given the values set_config has just returned, so the
        # database must run set_config first: the order is not left to the
        # query planner.
        row = await conn.fetchrow(
            """
            with caller as materialized (
              select set_config('app.user_id', $1::uuid::text, true) as user_id,
                     set_config('app.session_id', $2::uuid::text, true) as session_id
            )
            select ac.*
            from caller,
                 lateral app.auth_context(caller.user_id::uuid, caller.session_id::uuid) ac
            where caller.user_id is not null
            """,
            claims.user_id,
            claims.session_id,
        )
        if row is None:
            log_denied(request, "profile_missing", claims.user_id)
            raise unauthorized(
                "profile_missing", "Your account is not set up. Contact WINGZ Academy."
            )
        if not row["session_active"]:
            log_denied(request, "session_revoked", claims.user_id)
            raise unauthorized("session_revoked", "You have been signed out. Please sign in again.")
        if row["status"] != "active":
            log_denied(request, "account_blocked", claims.user_id)
            raise forbidden(
                "account_blocked", "Your access is on hold. Please contact WINGZ Academy."
            )

        request.state.role = row["role"]
        principal = Principal(
            user_id=claims.user_id,
            session_id=claims.session_id,
            role=row["role"],
            full_name=row["full_name"],
            email=row["email"],
            phone=row["phone"],
            must_change_password=row["must_change_password"],
        )
        yield Ctx(
            principal=principal,
            db=conn,
            request_id=request.state.request_id,
            ip=getattr(request.state, "client_ip", None),
        )


# scope="function": the transaction is committed before the response is sent,
# so a client never sees success for a write that then fails to commit.
BaseCtxDep = Annotated[Ctx, Depends(_base_ctx, scope="function")]


async def get_ctx(request: Request, ctx: BaseCtxDep) -> Ctx:
    """Authenticated caller who has also completed any forced password change."""
    if ctx.principal.must_change_password:
        log_denied(request, "password_change_required", ctx.principal.user_id)
        raise forbidden(
            "password_change_required", "Please set your own password before continuing."
        )
    return ctx


CtxDep = Annotated[Ctx, Depends(get_ctx, scope="function")]


def require_roles(*roles: Role) -> Callable[[Request, Ctx], Awaitable[Ctx]]:
    async def dependency(request: Request, ctx: CtxDep) -> Ctx:
        if ctx.principal.role not in roles:
            log_denied(request, "role_required", ctx.principal.user_id)
            raise forbidden()
        return ctx

    return dependency


AdminDep = Annotated[Ctx, Depends(require_roles("admin"), scope="function")]
StaffDep = Annotated[Ctx, Depends(require_roles("admin", "trainer"), scope="function")]


def require_feature(feature_key: str) -> Callable[[Request, Ctx], Awaitable[Ctx]]:
    """The caller must be allowed the feature by the admin's feature access settings."""

    async def dependency(request: Request, ctx: CtxDep) -> Ctx:
        allowed = await ctx.db.fetchval("select app.feature_allowed($1)", feature_key)
        if not allowed:
            log_denied(request, f"feature:{feature_key}", ctx.principal.user_id)
            raise forbidden("feature_not_available", "This feature is not available to you yet.")
        return ctx

    return dependency


def FeatureDep(feature_key: str) -> Any:
    return Depends(require_feature(feature_key), scope="function")


def hash_device_id(device_id: str) -> str:
    return hashlib.sha256(device_id.encode()).hexdigest()


async def require_current_device(
    request: Request,
    ctx: CtxDep,
    x_device_id: Annotated[str | None, Header(min_length=16, max_length=128)] = None,
) -> Ctx:
    """Students may open paid content only from their current registered device."""
    if ctx.principal.role != "student":
        return ctx
    ok = x_device_id is not None and await ctx.db.fetchval(
        "select app.device_is_current($1)", hash_device_id(x_device_id)
    )
    if not ok:
        log_denied(request, "device_not_current", ctx.principal.user_id)
        raise forbidden(
            "device_not_current",
            "Your account is active on another device. Sign in again to use this one.",
        )
    return ctx


DeviceDep = Depends(require_current_device, scope="function")


async def ensure_course_access(request: Request, ctx: Ctx, course_id: UUID) -> None:
    """Enrollment check: active enrollment inside its dates, or staff."""
    if not await ctx.db.fetchval("select app.has_course_access($1)", course_id):
        log_denied(request, "not_enrolled", ctx.principal.user_id)
        raise forbidden(
            "not_enrolled", "You are not enrolled in this course, or your access has ended."
        )
