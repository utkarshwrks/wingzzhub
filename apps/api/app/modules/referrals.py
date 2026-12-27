"""Referral codes: the check the sign-up form makes, and what other modules share.

A code is claimed at the first sign-in (see `claim_on_sign_in`) and its
discount is taken off a course fee when an admin enrols the person (see
`apply_discount`). The rules themselves live in the database, in
supabase/migrations/20261228000501_referral_codes.sql.
"""

from __future__ import annotations

import logging
import re
from datetime import datetime
from decimal import Decimal
from typing import Any, Literal
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Request
from pydantic import Field

from app.auth.context import Ctx
from app.core.errors import error_responses, rate_limited
from app.core.schemas import RequestModel, ResponseModel

logger = logging.getLogger("wingz.referrals")

router = APIRouter(prefix="/referral-codes", tags=["referral codes"])

DiscountType = Literal["percent", "amount"]
ClaimResult = Literal["claimed", "already", "not_eligible", "invalid"]

# What a person may type: letters and digits, with spaces or hyphens between
# them. The database removes the spaces and hyphens and compares in capitals.
TYPED_CODE = r"^[A-Za-z0-9][A-Za-z0-9 -]{0,39}$"
_TYPED_CODE = re.compile(TYPED_CODE)


class ReferralInfo(ResponseModel):
    """The referral code an account claimed, and what became of its discount."""

    code: str
    discount_type: DiscountType
    discount_value: Decimal
    redeemed_at: datetime
    # True once the discount has been taken off a course fee.
    applied: bool
    # The course fee before the discount, and the rupees taken off it.
    list_fee: Decimal | None
    discount_amount: Decimal | None
    course_title: str | None


def referral_info(value: dict[str, Any] | None) -> ReferralInfo | None:
    """`app.referral_of(...)` as a model."""
    return None if value is None else ReferralInfo(**value)


class CheckCode(RequestModel):
    code: str = Field(min_length=1, max_length=40, pattern=TYPED_CODE)


class CodeCheck(ResponseModel):
    valid: bool
    discount_type: DiscountType | None
    discount_value: Decimal | None


@router.post(
    "/check",
    response_model=CodeCheck,
    responses=error_responses(422, 429),
    summary="Whether a referral code can be used at sign-up",
)
async def check_referral_code(body: CheckCode, request: Request) -> CodeCheck:
    """Needs no sign-in: the person has no account yet.

    It answers only "usable or not" and the discount of a usable code, never
    why a code is refused. Guessing is slowed by a limit per address, on top of
    the sign-up form's own limit and CAPTCHA.
    """
    ip = getattr(request.state, "client_ip", None) or "unknown"
    allowed, retry_after = request.app.state.sensitive_limiter.hit(f"referral_check:{ip}")
    if not allowed:
        raise rate_limited(retry_after)
    async with request.app.state.pool.acquire() as conn:
        row = await conn.fetchrow(
            "select valid, discount_type, discount_value from app.check_referral_code($1)",
            body.code,
        )
    assert row is not None
    return CodeCheck(**dict(row))


async def claim_on_sign_in(ctx: Ctx, code: str | None) -> ClaimResult | None:
    """Claims the code a person gave at sign-up. Never fails the sign-in.

    Only a general user can claim, so nothing is asked of the database for
    students and staff. The code arrives from sign-up metadata, which the
    account holder can edit: it is treated as typed text and checked in full
    by `app.claim_referral_code`.
    """
    if not code or ctx.principal.role != "user" or not _TYPED_CODE.fullmatch(code):
        return None
    try:
        # A savepoint: if the claim fails, the sign-in around it still commits.
        async with ctx.db.transaction():
            result: ClaimResult = await ctx.db.fetchval("select app.claim_referral_code($1)", code)
    except asyncpg.PostgresError:
        logger.exception("referral_claim_failed", extra={"event": "referral_claim_failed"})
        return None
    return result


async def apply_discount(ctx: Ctx, user_id: UUID) -> Decimal | None:
    """Takes a claimed, unused discount off the person's largest course fee.

    Call it after courses were added or fees changed. Returns the rupees taken
    off, or None when there was nothing to do.
    """
    discount: Decimal | None = await ctx.db.fetchval(
        "select app.apply_referral_discount($1)", user_id
    )
    if discount is not None:
        await ctx.audit(
            "referral.applied",
            entity_type="profile",
            entity_id=user_id,
            details={"discount": str(discount)},
        )
    return discount
