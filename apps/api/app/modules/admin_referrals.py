"""Admin: referral codes.

A code's text never changes once it exists (people may already have it), but
its discount, limit, dates and on/off switch can. A change applies to people
who claim the code from then on: a claim keeps the discount it was made with.
A code that somebody has claimed cannot be deleted, only switched off.
"""

from __future__ import annotations

import secrets
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Query, Response
from pydantic import Field, field_validator

from app.auth.context import AdminDep, Ctx
from app.core.errors import AppError, ErrorDetail, conflict, error_responses, not_found
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel
from app.modules.admin_fees import like_pattern
from app.modules.referrals import DiscountType

router = APIRouter(prefix="/admin/referral-codes", tags=["admin: referral codes"])

# No look-alike characters, so a code read out over the phone is not mistyped.
_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
_GENERATED_LENGTH = 8

CodeStatus = Literal["active", "inactive", "scheduled", "expired", "used_up"]

CodeText = Annotated[str, Field(min_length=4, max_length=20, pattern=r"^[A-Za-z0-9]+$")]
Note = Annotated[str, Field(min_length=1, max_length=300)]
DiscountValue = Annotated[Decimal, Field(gt=0, max_digits=12, decimal_places=2)]
MaxRedemptions = Annotated[int, Field(ge=1, le=1_000_000)]


def generate_code() -> str:
    return "".join(secrets.choice(_CODE_ALPHABET) for _ in range(_GENERATED_LENGTH))


def _invalid(field: str, message: str) -> AppError:
    return AppError(
        422,
        "validation_error",
        "Some fields are not valid.",
        details=[ErrorDetail(field=field, message=message)],
    )


def check_rules(
    discount_type: str, discount_value: Decimal, starts_on: date | None, expires_on: date | None
) -> None:
    """The rules that involve two fields. The database enforces them as well."""
    if discount_type == "percent" and discount_value > 100:
        raise _invalid("discount_value", "A percentage cannot be more than 100.")
    if starts_on is not None and expires_on is not None and expires_on < starts_on:
        raise _invalid("expires_on", "The last day cannot be before the first day.")


class CreateReferralCode(RequestModel):
    # Left out, the API makes one up.
    code: CodeText | None = None
    note: Note | None = None
    discount_type: DiscountType
    discount_value: DiscountValue
    # Left out or null: any number of people may use the code.
    max_redemptions: MaxRedemptions | None = None
    # Both days are inclusive, in Indian time.
    starts_on: date | None = None
    expires_on: date | None = None
    is_active: bool = True

    @field_validator("code")
    @classmethod
    def _capitals(cls, value: str | None) -> str | None:
        return None if value is None else value.upper()


class UpdateReferralCode(RequestModel):
    """Only the fields that are sent change. Null clears the note, the limit or a date."""

    note: Note | None = None
    discount_type: DiscountType | None = None
    discount_value: DiscountValue | None = None
    max_redemptions: MaxRedemptions | None = None
    starts_on: date | None = None
    expires_on: date | None = None
    is_active: bool | None = None


class ReferralCode(ResponseModel):
    id: UUID
    code: str
    note: str | None
    discount_type: DiscountType
    discount_value: Decimal
    max_redemptions: int | None
    starts_on: date | None
    expires_on: date | None
    is_active: bool
    # Whether it can be claimed today, and if not, why. Decided by the database.
    status: CodeStatus
    # People who claimed it, how many of those had the discount taken off a
    # fee, and the rupees taken off in total.
    redemptions: int
    applied: int
    discount_total: Decimal
    created_at: datetime
    updated_at: datetime


class Redemption(ResponseModel):
    user_id: UUID
    full_name: str
    email: str
    role: Literal["user", "student", "trainer", "admin"]
    discount_type: DiscountType
    discount_value: Decimal
    redeemed_at: datetime
    applied: bool
    course_title: str | None
    list_fee: Decimal | None
    discount_amount: Decimal | None


class RedemptionPage(ResponseModel):
    items: list[Redemption]
    page: PageMeta


_SELECT = """
    select c.id, c.code, c.note, c.discount_type, c.discount_value, c.max_redemptions,
           c.starts_on, c.expires_on, c.is_active, app.referral_code_status(c.id) as status,
           u.redemptions, u.applied, u.discount_total, c.created_at, c.updated_at
    from app.referral_codes c
    cross join lateral (
      select count(*) as redemptions, count(r.applied_at) as applied,
             coalesce(sum(r.discount_amount), 0)::numeric(12, 2) as discount_total
      from app.referral_redemptions r
      where r.code_id = c.id
    ) u
"""


async def _one(ctx: Ctx, code_id: UUID) -> ReferralCode:
    row = await ctx.db.fetchrow(_SELECT + " where c.id = $1", code_id)
    if row is None:
        raise not_found("Referral code not found.")
    return ReferralCode(**dict(row))


@router.get(
    "",
    response_model=list[ReferralCode],
    responses=error_responses(401, 403, 422),
    summary="Every referral code, newest first",
)
async def admin_list_referral_codes(
    ctx: AdminDep,
    q: Annotated[
        str | None, Query(min_length=1, max_length=80, description="Part of the code or its note")
    ] = None,
) -> list[ReferralCode]:
    rows = await ctx.db.fetch(
        _SELECT
        + """
        where ($1::text is null or c.code ilike $1 or coalesce(c.note, '') ilike $1)
        order by c.created_at desc, c.id
        limit 1000
        """,
        like_pattern(q),
    )
    return [ReferralCode(**dict(r)) for r in rows]


_INSERT = """
    insert into app.referral_codes
      (code, note, discount_type, discount_value, max_redemptions, starts_on, expires_on,
       is_active, created_by)
    values ($1, $2, $3::app.discount_type, $4, $5, $6, $7, $8, $9)
    on conflict (code) do nothing
    returning id
"""


@router.post(
    "",
    response_model=ReferralCode,
    status_code=201,
    responses=error_responses(401, 403, 409, 422),
    summary="Create a referral code. Without `code`, one is generated.",
)
async def admin_create_referral_code(body: CreateReferralCode, ctx: AdminDep) -> ReferralCode:
    check_rules(body.discount_type, body.discount_value, body.starts_on, body.expires_on)
    values: tuple[Any, ...] = (
        body.note,
        body.discount_type,
        body.discount_value,
        body.max_redemptions,
        body.starts_on,
        body.expires_on,
        body.is_active,
        ctx.principal.user_id,
    )
    code_id: UUID | None = None
    if body.code is not None:
        code_id = await ctx.db.fetchval(_INSERT, body.code, *values)
        if code_id is None:
            raise conflict("code_exists", "That code already exists. Choose another.")
    else:
        # A generated code that happens to exist is simply made again.
        for _ in range(8):
            code_id = await ctx.db.fetchval(_INSERT, generate_code(), *values)
            if code_id is not None:
                break
        if code_id is None:
            raise conflict("code_exists", "A code could not be generated. Please try again.")
    await ctx.audit(
        "referral_code.created",
        entity_type="referral_code",
        entity_id=code_id,
        details={"generated": body.code is None},
    )
    return await _one(ctx, code_id)


@router.patch(
    "/{code_id}",
    response_model=ReferralCode,
    responses=error_responses(401, 403, 404, 422),
    summary="Edit a referral code, or switch it on or off",
)
async def admin_update_referral_code(
    code_id: UUID, body: UpdateReferralCode, ctx: AdminDep
) -> ReferralCode:
    """People who already claimed the code keep the discount they claimed it with."""
    sent = body.model_fields_set
    current = await ctx.db.fetchrow(
        "select discount_type, discount_value, starts_on, expires_on "
        "from app.referral_codes where id = $1 for update",
        code_id,
    )
    if current is None:
        raise not_found("Referral code not found.")
    check_rules(
        body.discount_type or current["discount_type"],
        body.discount_value if body.discount_value is not None else current["discount_value"],
        body.starts_on if "starts_on" in sent else current["starts_on"],
        body.expires_on if "expires_on" in sent else current["expires_on"],
    )
    try:
        await ctx.db.execute(
            """
            update app.referral_codes
            set note = case when $2::boolean then $3::text else note end,
                discount_type = coalesce($4::app.discount_type, discount_type),
                discount_value = coalesce($5::numeric, discount_value),
                max_redemptions = case when $6::boolean then $7::integer else max_redemptions end,
                starts_on = case when $8::boolean then $9::date else starts_on end,
                expires_on = case when $10::boolean then $11::date else expires_on end,
                is_active = coalesce($12::boolean, is_active)
            where id = $1
            """,
            code_id,
            "note" in sent,
            body.note,
            body.discount_type,
            body.discount_value,
            "max_redemptions" in sent,
            body.max_redemptions,
            "starts_on" in sent,
            body.starts_on,
            "expires_on" in sent,
            body.expires_on,
            body.is_active,
        )
    except asyncpg.CheckViolationError as exc:
        raise _invalid("discount_value", "That discount is not valid.") from exc
    await ctx.audit(
        "referral_code.updated",
        entity_type="referral_code",
        entity_id=code_id,
        details={"fields": sorted(sent)},
    )
    return await _one(ctx, code_id)


@router.delete(
    "/{code_id}",
    status_code=204,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Delete a referral code nobody has claimed",
)
async def admin_delete_referral_code(code_id: UUID, ctx: AdminDep) -> Response:
    deleted = await ctx.db.execute(
        """
        delete from app.referral_codes c
        where c.id = $1
          and not exists (select 1 from app.referral_redemptions r where r.code_id = c.id)
        """,
        code_id,
    )
    if deleted != "DELETE 1":
        if not await ctx.db.fetchval("select 1 from app.referral_codes where id = $1", code_id):
            raise not_found("Referral code not found.")
        raise conflict(
            "code_in_use",
            "People have signed up with this code, so it cannot be deleted. Switch it off instead.",
        )
    await ctx.audit("referral_code.deleted", entity_type="referral_code", entity_id=code_id)
    return Response(status_code=204)


@router.get(
    "/{code_id}/redemptions",
    response_model=RedemptionPage,
    responses=error_responses(401, 403, 404, 422),
    summary="The people who signed up with a code, newest first",
)
async def admin_list_referral_redemptions(
    code_id: UUID, ctx: AdminDep, limit: LimitParam = 25, offset: OffsetParam = 0
) -> RedemptionPage:
    rows = await ctx.db.fetch(
        """
        select r.user_id, p.full_name, p.email, p.role, r.discount_type, r.discount_value,
               r.redeemed_at, r.applied_at is not null as applied, c.title as course_title,
               r.list_fee, r.discount_amount,
               (select count(*) from app.referral_redemptions t where t.code_id = $1) as total
        from app.referral_redemptions r
        join app.profiles p on p.id = r.user_id
        left join app.enrollments e on e.id = r.enrollment_id
        left join app.courses c on c.id = e.course_id
        where r.code_id = $1
        order by r.redeemed_at desc, r.id
        limit $2 offset $3
        """,
        code_id,
        limit,
        offset,
    )
    if rows:
        total: int = rows[0]["total"]
    else:
        # An empty page: the code may not exist, or the offset is past the end.
        counted = await ctx.db.fetchrow(
            """
            select (select count(*) from app.referral_redemptions r where r.code_id = c.id) as total
            from app.referral_codes c where c.id = $1
            """,
            code_id,
        )
        if counted is None:
            raise not_found("Referral code not found.")
        total = counted["total"]
    return RedemptionPage(
        items=[Redemption(**{k: v for k, v in dict(r).items() if k != "total"}) for r in rows],
        page=PageMeta(total=total, limit=limit, offset=offset),
    )
