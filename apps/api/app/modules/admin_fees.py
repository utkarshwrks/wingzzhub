"""Admin: fees and payments.

A payment is recorded once and never edited or deleted. A mistake is corrected
by cancelling (voiding) it, which keeps the row with who cancelled it, when and
why. Totals are always worked out by the database from enrolments and the
payments that are not voided.
"""

from __future__ import annotations

import csv
import io
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from typing import Annotated, Any, Literal
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Query, Response
from pydantic import Field

from app.auth.context import AdminDep, Ctx
from app.core import idempotency
from app.core.errors import bad_request, conflict, error_responses, not_found
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel

router = APIRouter(prefix="/admin", tags=["admin: fees"])

# What an admin may choose when recording a payment. The academy takes no card
# payments; 'card' stays readable for any old row.
PaymentModeIn = Literal["upi", "bank_transfer", "cash", "other"]
PaymentMode = Literal["upi", "bank_transfer", "cash", "card", "other"]
FeeState = Literal["no_fee", "not_paid", "partly_paid", "cleared"]
FeeFilter = Literal["due", "cleared", "no_fee"]

Amount = Annotated[Decimal, Field(gt=0, max_digits=12, decimal_places=2)]

# An export is one file, not a page. This is far above the academy's size and
# keeps one request from building an unbounded response.
EXPORT_MAX_ROWS = 20_000


def fee_state(total_fee: Decimal, total_paid: Decimal, total_due: Decimal) -> FeeState:
    """The label shown next to a fee. Decided here, never in the browser."""
    if total_fee <= 0:
        return "no_fee"
    if total_paid <= 0:
        return "not_paid"
    return "partly_paid" if total_due > 0 else "cleared"


# --- CSV -----------------------------------------------------------------------

_FORMULA_STARTS = ("=", "+", "-", "@", "\t", "\r")


def csv_cell(value: Any) -> str:
    """Text for one cell. A cell a spreadsheet would run as a formula is made inert."""
    text = "" if value is None else str(value)
    return "'" + text if text.startswith(_FORMULA_STARTS) else text


# India has one time zone and no daylight saving, so a fixed offset is exact
# and needs no time zone database on the server.
IST = timezone(timedelta(hours=5, minutes=30))


def csv_time_ist(value: datetime | None) -> str | None:
    """A moment as Indian time, "2026-12-23 17:30:00". Columns that use it say "(IST)"."""
    return None if value is None else value.astimezone(IST).strftime("%Y-%m-%d %H:%M:%S")


# What a person reads in the CSV instead of the stored code.
PAYMENT_MODE_LABELS: dict[str, str] = {
    "upi": "UPI",
    "bank_transfer": "Bank transfer",
    "cash": "Cash",
    "card": "Card",
    "other": "Other",
}


def csv_response(filename: str, header: list[str], rows: list[list[Any]]) -> Response:
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\r\n")
    writer.writerow(header)
    for row in rows:
        writer.writerow([csv_cell(v) for v in row])
    return Response(
        content=buffer.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


# --- Models --------------------------------------------------------------------


class RecordPayment(RequestModel):
    amount: Amount
    enrollment_id: UUID | None = None
    mode: PaymentModeIn
    paid_on: date | None = None
    reference: str | None = Field(default=None, min_length=1, max_length=120)
    note: str | None = Field(default=None, min_length=1, max_length=500)


class VoidPayment(RequestModel):
    reason: str = Field(min_length=1, max_length=500)


class Payment(ResponseModel):
    id: UUID
    student_id: UUID
    student_name: str
    enrollment_id: UUID | None
    course_id: UUID | None
    course_title: str | None
    amount: Decimal
    mode: PaymentMode
    paid_on: date
    reference: str | None
    note: str | None
    recorded_by_name: str | None
    created_at: datetime
    voided: bool
    voided_at: datetime | None
    voided_by_name: str | None
    void_reason: str | None
    replayed: bool = False


class PaymentPage(ResponseModel):
    items: list[Payment]
    page: PageMeta


class FeeRow(ResponseModel):
    student_id: UUID
    full_name: str
    email: str
    phone: str | None
    account_status: Literal["active", "blocked"]
    courses: list[str]
    total_fee: Decimal
    total_paid: Decimal
    total_due: Decimal
    state: FeeState
    next_due_on: date | None


class FeeTotals(ResponseModel):
    total_fee: Decimal
    total_paid: Decimal
    total_due: Decimal


class FeePage(ResponseModel):
    items: list[FeeRow]
    totals: FeeTotals
    page: PageMeta


class CourseFee(ResponseModel):
    course_id: UUID
    course_title: str
    enrollments: int
    fee_total: Decimal
    paid_total: Decimal
    due_total: Decimal


class ExpiringAccess(ResponseModel):
    enrollment_id: UUID
    student_id: UUID
    full_name: str
    email: str
    phone: str | None
    course_id: UUID
    course_title: str
    access_until: date
    days_left: int


class PendingDue(ResponseModel):
    student_id: UUID
    full_name: str
    email: str
    phone: str | None
    total_fee: Decimal
    total_paid: Decimal
    total_due: Decimal
    next_due_on: date | None


# --- Reports (also used by the dashboard) ---------------------------------------


async def load_course_fees(ctx: Ctx) -> list[CourseFee]:
    rows = await ctx.db.fetch("select * from app.course_fee_report()")
    return [CourseFee(**dict(r)) for r in rows]


async def load_access_expiring(ctx: Ctx, days: int) -> list[ExpiringAccess]:
    rows = await ctx.db.fetch(
        """
        select enrollment_id, user_id as student_id, full_name, email, phone,
               course_id, course_title, access_until, days_left
        from app.access_expiring($1)
        """,
        days,
    )
    return [ExpiringAccess(**dict(r)) for r in rows]


async def load_top_dues(ctx: Ctx, limit: int) -> list[PendingDue]:
    rows = await ctx.db.fetch(
        """
        select user_id as student_id, full_name, email, phone,
               total_fee, total_paid, total_due, next_due_on
        from app.top_pending_dues($1)
        """,
        limit,
    )
    return [PendingDue(**dict(r)) for r in rows]


@router.get(
    "/fees/courses",
    response_model=list[CourseFee],
    responses=error_responses(401, 403),
    summary="Fees, payments and dues per course",
)
async def admin_course_fee_report(ctx: AdminDep) -> list[CourseFee]:
    return await load_course_fees(ctx)


@router.get(
    "/fees/expiring",
    response_model=list[ExpiringAccess],
    responses=error_responses(401, 403, 422),
    summary="Students whose course access ends soon",
)
async def admin_access_expiring(
    ctx: AdminDep, days: Annotated[int, Query(ge=0, le=365)] = 7
) -> list[ExpiringAccess]:
    return await load_access_expiring(ctx, days)


@router.get(
    "/fees/top-dues",
    response_model=list[PendingDue],
    responses=error_responses(401, 403, 422),
    summary="The students who owe the most",
)
async def admin_top_pending_dues(
    ctx: AdminDep, limit: Annotated[int, Query(ge=1, le=100)] = 5
) -> list[PendingDue]:
    return await load_top_dues(ctx, limit)


# --- Fees table ------------------------------------------------------------------

_FEES_FROM = """
    from app.profiles p
    join app.student_fee_summary f on f.user_id = p.id
    where p.role = 'student'
      and ($1::text is null
           or p.full_name ilike $1 or p.email ilike $1 or coalesce(p.phone, '') ilike $1)
      and ($2::uuid is null or exists (
            select 1 from app.enrollments e
            where e.user_id = p.id and e.course_id = $2 and e.status <> 'cancelled'))
      and ($3::text is null
           or ($3 = 'due' and f.total_due > 0)
           or ($3 = 'cleared' and f.total_fee > 0 and f.total_due = 0)
           or ($3 = 'no_fee' and f.total_fee = 0))
"""

_FEES_COLUMNS = """
    select p.id as student_id, p.full_name, p.email, p.phone, p.status as account_status,
           f.total_fee, f.total_paid, f.total_due,
           coalesce((select array_agg(c.title order by c.sort_order, c.title)
                     from app.enrollments e join app.courses c on c.id = e.course_id
                     where e.user_id = p.id and e.status <> 'cancelled'), '{}') as courses,
           (select min(e.next_due_on) from app.enrollments e
            where e.user_id = p.id and e.status = 'active') as next_due_on
"""
_FEES_TOTALS = """
    select count(*) as total, coalesce(sum(f.total_fee), 0) as total_fee,
           coalesce(sum(f.total_paid), 0) as total_paid, coalesce(sum(f.total_due), 0) as total_due
"""
_FEES_ORDER = " order by f.total_due desc, lower(p.full_name), p.id limit $4 offset $5"
_FEES_SELECT = _FEES_COLUMNS + _FEES_FROM + _FEES_ORDER

SearchParam = Annotated[
    str | None, Query(min_length=1, max_length=80, description="Name, email or phone")
]


def like_pattern(q: str | None) -> str | None:
    """A contains-search where % and _ typed by the user are plain characters."""
    if not q:
        return None
    escaped = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def _fee_row(record: asyncpg.Record) -> FeeRow:
    data = dict(record)
    return FeeRow(**data, state=fee_state(data["total_fee"], data["total_paid"], data["total_due"]))


@router.get(
    "/fees",
    response_model=FeePage,
    responses=error_responses(401, 403, 422),
    summary="Fees of every student, largest due first",
)
async def admin_list_fees(
    ctx: AdminDep,
    limit: LimitParam = 25,
    offset: OffsetParam = 0,
    q: SearchParam = None,
    course_id: Annotated[UUID | None, Query()] = None,
    state: Annotated[FeeFilter | None, Query()] = None,
) -> FeePage:
    """`totals` covers every student matching the filters, not only this page."""
    pattern = like_pattern(q)
    rows = await ctx.db.fetch(_FEES_SELECT, pattern, course_id, state, limit, offset)
    summary = await ctx.db.fetchrow(
        _FEES_TOTALS + _FEES_FROM,
        pattern,
        course_id,
        state,
    )
    assert summary is not None
    return FeePage(
        items=[_fee_row(r) for r in rows],
        totals=FeeTotals(
            total_fee=summary["total_fee"],
            total_paid=summary["total_paid"],
            total_due=summary["total_due"],
        ),
        page=PageMeta(total=summary["total"], limit=limit, offset=offset),
    )


_STATE_LABELS: dict[FeeState, str] = {
    "no_fee": "No fee set",
    "not_paid": "Not paid",
    "partly_paid": "Partly paid",
    "cleared": "Cleared",
}


@router.get(
    "/fees/export.csv",
    response_class=Response,
    responses={200: {"content": {"text/csv": {}}}, **error_responses(401, 403, 422)},
    summary="The fees table as a CSV file",
)
async def admin_export_fees(
    ctx: AdminDep,
    q: SearchParam = None,
    course_id: Annotated[UUID | None, Query()] = None,
    state: Annotated[FeeFilter | None, Query()] = None,
) -> Response:
    rows = await ctx.db.fetch(_FEES_SELECT, like_pattern(q), course_id, state, EXPORT_MAX_ROWS, 0)
    items = [_fee_row(r) for r in rows]
    await ctx.audit("fees.exported", details={"rows": len(items)})
    return csv_response(
        "wingz-fees.csv",
        ["Name", "Email", "Phone", "Courses", "Total fee", "Paid", "Due", "Status", "Next due"],
        [
            [
                i.full_name,
                i.email,
                i.phone,
                "; ".join(i.courses),
                i.total_fee,
                i.total_paid,
                i.total_due,
                _STATE_LABELS[i.state],
                i.next_due_on,
            ]
            for i in items
        ],
    )


# --- Payments --------------------------------------------------------------------

_PAYMENT_SELECT = """
    select pay.id, pay.user_id as student_id, p.full_name as student_name,
           pay.enrollment_id, c.id as course_id, c.title as course_title,
           pay.amount, pay.mode, pay.paid_on, pay.reference, pay.note,
           rb.full_name as recorded_by_name, pay.created_at,
           pay.voided_at is not null as voided, pay.voided_at,
           vb.full_name as voided_by_name, pay.void_reason
    from app.payments pay
    join app.profiles p on p.id = pay.user_id
    left join app.enrollments e on e.id = pay.enrollment_id
    left join app.courses c on c.id = e.course_id
    left join app.profiles rb on rb.id = pay.recorded_by
    left join app.profiles vb on vb.id = pay.voided_by
"""

_PAYMENT_FILTER = """
    where ($1::uuid is null or pay.user_id = $1)
      and ($2::uuid is null or e.course_id = $2)
      and ($3::app.payment_mode is null or pay.mode = $3::app.payment_mode)
      and ($4::date is null or pay.paid_on >= $4)
      and ($5::date is null or pay.paid_on <= $5)
      and ($6::boolean or pay.voided_at is null)
"""

_PAYMENT_COUNT = (
    "select count(*) from app.payments pay left join app.enrollments e on e.id = pay.enrollment_id"
)
_PAYMENT_ORDER = " order by pay.paid_on desc, pay.created_at desc, pay.id"


async def _payment(ctx: Ctx, payment_id: UUID) -> Payment:
    row = await ctx.db.fetchrow(_PAYMENT_SELECT + " where pay.id = $1", payment_id)
    if row is None:
        raise not_found("Payment not found.")
    return Payment(**dict(row))


async def _require_student(ctx: Ctx, student_id: UUID) -> None:
    if not await ctx.db.fetchval(
        "select 1 from app.profiles where id = $1 and role = 'student'", student_id
    ):
        raise not_found("Student not found.")


@router.post(
    "/students/{student_id}/payments",
    response_model=Payment,
    status_code=201,
    responses=error_responses(400, 401, 403, 404, 409, 422),
    summary="Record a payment",
)
async def admin_record_payment(
    student_id: UUID,
    body: RecordPayment,
    response: Response,
    ctx: AdminDep,
    idempotency_key: idempotency.IdempotencyKey,
) -> Payment:
    """One transaction. Sending the same Idempotency-Key again (a double tap, a
    retry after a timeout) returns the first payment instead of recording another.
    """
    route = "POST /admin/students/{student_id}/payments"
    digest = idempotency.request_hash({"student": str(student_id), **body.model_dump(mode="json")})
    replay = await idempotency.find_replay(ctx, idempotency_key, route, digest)
    if replay is not None:
        response.status_code = 200
        payment = await _payment(ctx, UUID(replay["id"]))
        payment.replayed = True
        return payment

    await _require_student(ctx, student_id)
    today: date = await ctx.db.fetchval("select app.today()")
    paid_on = body.paid_on or today
    if paid_on > today:
        raise bad_request("paid_on_in_future", "The payment date cannot be in the future.")

    try:
        async with ctx.db.transaction():
            payment_id: UUID = await ctx.db.fetchval(
                """
                insert into app.payments
                  (user_id, enrollment_id, amount, mode, paid_on, reference, note, recorded_by)
                values ($1, $2, $3, $4::app.payment_mode, $5, $6, $7, $8)
                returning id
                """,
                student_id,
                body.enrollment_id,
                body.amount,
                body.mode,
                paid_on,
                body.reference,
                body.note,
                ctx.principal.user_id,
            )
    except asyncpg.ForeignKeyViolationError as exc:
        raise bad_request(
            "unknown_enrollment", "That course enrolment does not belong to this student."
        ) from exc

    await ctx.audit(
        "payment.recorded",
        entity_type="payment",
        entity_id=payment_id,
        details={
            "student_id": str(student_id),
            "enrollment_id": str(body.enrollment_id) if body.enrollment_id else None,
            "amount": str(body.amount),
            "mode": body.mode,
        },
    )
    try:
        async with ctx.db.transaction():
            await idempotency.remember(
                ctx, idempotency_key, route, digest, 201, {"id": str(payment_id)}
            )
    except asyncpg.UniqueViolationError as exc:
        # The same key arrived twice at the same moment. This one is undone.
        raise conflict(
            "request_in_progress", "This payment is already being saved. Please wait."
        ) from exc
    return await _payment(ctx, payment_id)


@router.get(
    "/students/{student_id}/payments",
    response_model=PaymentPage,
    responses=error_responses(401, 403, 404, 422),
    summary="A student's payments, including cancelled ones",
)
async def admin_list_student_payments(
    student_id: UUID, ctx: AdminDep, limit: LimitParam = 50, offset: OffsetParam = 0
) -> PaymentPage:
    await _require_student(ctx, student_id)
    return await _payment_page(ctx, limit, offset, student_id, None, None, None, None, True)


async def _payment_page(
    ctx: Ctx,
    limit: int,
    offset: int,
    student_id: UUID | None,
    course_id: UUID | None,
    mode: str | None,
    paid_from: date | None,
    paid_to: date | None,
    include_voided: bool,
) -> PaymentPage:
    args = (student_id, course_id, mode, paid_from, paid_to, include_voided)
    rows = await ctx.db.fetch(
        _PAYMENT_SELECT + _PAYMENT_FILTER + _PAYMENT_ORDER + " limit $7 offset $8",
        *args,
        limit,
        offset,
    )
    total: int = await ctx.db.fetchval(
        _PAYMENT_COUNT + _PAYMENT_FILTER,
        *args,
    )
    return PaymentPage(
        items=[Payment(**dict(r)) for r in rows],
        page=PageMeta(total=total, limit=limit, offset=offset),
    )


PaidFrom = Annotated[date | None, Query(alias="from", description="Paid on or after")]
PaidTo = Annotated[date | None, Query(alias="to", description="Paid on or before")]


@router.get(
    "/payments",
    response_model=PaymentPage,
    responses=error_responses(401, 403, 422),
    summary="All payments, newest first",
)
async def admin_list_payments(
    ctx: AdminDep,
    limit: LimitParam = 25,
    offset: OffsetParam = 0,
    student_id: Annotated[UUID | None, Query()] = None,
    course_id: Annotated[UUID | None, Query()] = None,
    mode: Annotated[PaymentMode | None, Query()] = None,
    paid_from: PaidFrom = None,
    paid_to: PaidTo = None,
    include_voided: Annotated[bool, Query()] = True,
) -> PaymentPage:
    return await _payment_page(
        ctx, limit, offset, student_id, course_id, mode, paid_from, paid_to, include_voided
    )


@router.get(
    "/payments/export.csv",
    response_class=Response,
    responses={200: {"content": {"text/csv": {}}}, **error_responses(401, 403, 422)},
    summary="Payments as a CSV file",
)
async def admin_export_payments(
    ctx: AdminDep,
    student_id: Annotated[UUID | None, Query()] = None,
    course_id: Annotated[UUID | None, Query()] = None,
    mode: Annotated[PaymentMode | None, Query()] = None,
    paid_from: PaidFrom = None,
    paid_to: PaidTo = None,
    include_voided: Annotated[bool, Query()] = True,
) -> Response:
    rows = await ctx.db.fetch(
        _PAYMENT_SELECT + _PAYMENT_FILTER + _PAYMENT_ORDER + " limit $7",
        student_id,
        course_id,
        mode,
        paid_from,
        paid_to,
        include_voided,
        EXPORT_MAX_ROWS,
    )
    items = [Payment(**dict(r)) for r in rows]
    await ctx.audit("payments.exported", details={"rows": len(items)})
    return csv_response(
        "wingz-payments.csv",
        [
            "Paid on",
            "Student",
            "Course",
            "Amount",
            "Mode",
            "Reference",
            "Note",
            "Recorded by",
            "Cancelled",
            "Cancel reason",
        ],
        [
            [
                i.paid_on,
                i.student_name,
                i.course_title,
                i.amount,
                PAYMENT_MODE_LABELS.get(i.mode, i.mode),
                i.reference,
                i.note,
                i.recorded_by_name,
                "yes" if i.voided else "",
                i.void_reason,
            ]
            for i in items
        ],
    )


@router.post(
    "/payments/{payment_id}/void",
    response_model=Payment,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Cancel a payment recorded by mistake. It is kept, marked as cancelled.",
)
async def admin_void_payment(payment_id: UUID, body: VoidPayment, ctx: AdminDep) -> Payment:
    await ctx.db.execute("select app.void_payment($1, $2)", payment_id, body.reason)
    await ctx.audit("payment.voided", entity_type="payment", entity_id=payment_id)
    return await _payment(ctx, payment_id)
