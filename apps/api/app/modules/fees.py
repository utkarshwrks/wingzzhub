"""The signed-in student's own fees and payments."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from uuid import UUID

from fastapi import APIRouter

from app.auth.context import CtxDep, FeatureDep
from app.core.errors import error_responses
from app.core.schemas import LimitParam, OffsetParam, PageMeta, ResponseModel
from app.modules.admin_fees import FeeState, PaymentMode, fee_state
from app.modules.referrals import ReferralInfo, referral_info

router = APIRouter(prefix="/me", tags=["fees"], dependencies=[FeatureDep("fees")])


class MyCourseFee(ResponseModel):
    enrollment_id: UUID
    course_id: UUID
    course_title: str
    enrollment_status: str
    fee_amount: Decimal
    paid_amount: Decimal
    due_amount: Decimal
    next_due_on: date | None
    access_until: date | None
    state: FeeState


class MyFees(ResponseModel):
    total_fee: Decimal
    total_paid: Decimal
    total_due: Decimal
    state: FeeState
    next_due_on: date | None
    courses: list[MyCourseFee]
    # The referral code I signed up with. A course fee above already has its
    # discount taken off.
    referral: ReferralInfo | None = None


class MyPayment(ResponseModel):
    id: UUID
    course_title: str | None
    amount: Decimal
    mode: PaymentMode
    paid_on: date
    reference: str | None
    created_at: datetime


class MyPaymentPage(ResponseModel):
    items: list[MyPayment]
    page: PageMeta


@router.get(
    "/fees",
    response_model=MyFees,
    responses=error_responses(401, 403),
    summary="My fee summary, per course",
)
async def get_my_fees(ctx: CtxDep) -> MyFees:
    """Totals count every payment of mine that was not cancelled, including ones
    not tied to a course. The status labels are decided here."""
    me = ctx.principal.user_id
    totals = await ctx.db.fetchrow(
        "select total_fee, total_paid, total_due, app.referral_of(user_id) as referral "
        "from app.student_fee_summary where user_id = $1",
        me,
    )
    assert totals is not None
    rows = await ctx.db.fetch(
        """
        select e.id as enrollment_id, e.course_id, c.title as course_title,
               e.status as enrollment_status, e.fee_amount, s.paid_amount, s.due_amount,
               e.next_due_on, e.access_until
        from app.enrollments e
        join app.courses c on c.id = e.course_id
        join app.enrollment_fee_summary s on s.enrollment_id = e.id
        where e.user_id = $1 and e.status <> 'cancelled'
        order by c.sort_order, c.title
        """,
        me,
    )
    courses = [
        MyCourseFee(**dict(r), state=fee_state(r["fee_amount"], r["paid_amount"], r["due_amount"]))
        for r in rows
    ]
    due_dates = [c.next_due_on for c in courses if c.next_due_on and c.due_amount > 0]
    return MyFees(
        total_fee=totals["total_fee"],
        total_paid=totals["total_paid"],
        total_due=totals["total_due"],
        state=fee_state(totals["total_fee"], totals["total_paid"], totals["total_due"]),
        next_due_on=min(due_dates) if due_dates else None,
        courses=courses,
        referral=referral_info(totals["referral"]),
    )


@router.get(
    "/payments",
    response_model=MyPaymentPage,
    responses=error_responses(401, 403, 422),
    summary="My payment history",
)
async def list_my_payments(
    ctx: CtxDep, limit: LimitParam = 50, offset: OffsetParam = 0
) -> MyPaymentPage:
    """Cancelled payments are left out. Internal notes are not shown."""
    me = ctx.principal.user_id
    rows = await ctx.db.fetch(
        """
        select pay.id, c.title as course_title, pay.amount, pay.mode, pay.paid_on,
               pay.reference, pay.created_at
        from app.payments pay
        left join app.enrollments e on e.id = pay.enrollment_id
        left join app.courses c on c.id = e.course_id
        where pay.user_id = $1 and pay.voided_at is null
        order by pay.paid_on desc, pay.created_at desc, pay.id
        limit $2 offset $3
        """,
        me,
        limit,
        offset,
    )
    total: int = await ctx.db.fetchval(
        "select count(*) from app.payments where user_id = $1 and voided_at is null", me
    )
    return MyPaymentPage(
        items=[MyPayment(**dict(r)) for r in rows],
        page=PageMeta(total=total, limit=limit, offset=offset),
    )
