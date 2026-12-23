"""Counselling: a student books a one-to-one session with a trainer.

Every rule lives in the database functions these routes call: who may book,
what an open slot is, the limits, the cutoffs, and the constraint that makes a
double booking impossible. The routes pass the request on and let the
database's answer through (see DATABASE_RULES in app/core/errors.py).

Times: availability is kept in India time, but every instant that crosses
this API is UTC (`2026-12-28T04:30:00Z`). Dates in query strings are India
calendar dates.

The trainer's meeting link reaches a student in exactly one way: from
app.my_bookings, for a booking of their own that is still booked, while they
may still use counselling. The routes that return it, and the ones that take
or move a slot, also answer a student only on the device their account is
active on. Cancelling is left open to any signed-in device, so a student can
always give a slot back.

Booking, cancelling and moving each queue mail to a trainer, so together they
are limited to a few a minute per person here, and the database counts the
bookings a student makes in a day (WZ511).
"""

from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Annotated, Any, Literal
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Query, Request, Response
from pydantic import AwareDatetime, Field

from app.auth.context import Ctx, CtxDep, DeviceDep, FeatureDep
from app.core import ics, idempotency
from app.core.errors import conflict, error_responses, not_found, rate_limited
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel

router = APIRouter(prefix="/counselling", tags=["Counselling"])

COUNSELLING = [FeatureDep("counselling")]
# Routes that take or move a slot.
BOOKING = [FeatureDep("counselling"), DeviceDep]
# Routes that show the caller's sessions, and with them the meeting link.
MY_SESSIONS = [DeviceDep]
DEFAULT_RANGE_DAYS = 7

BookingStatus = Literal["booked", "cancelled", "completed", "no_show"]
CancelledBy = Literal["student", "trainer", "admin"]


# --- Models --------------------------------------------------------------------


class Trainer(ResponseModel):
    trainer_id: UUID
    trainer_name: str
    bio: str


class TrainerList(ResponseModel):
    items: list[Trainer]


class Slot(ResponseModel):
    trainer_id: UUID
    trainer_name: str
    starts_at: datetime
    ends_at: datetime


class SlotList(ResponseModel):
    # The India dates that were searched, both included.
    from_date: date
    to_date: date
    timezone: Literal["Asia/Kolkata"] = "Asia/Kolkata"
    slots: list[Slot]


class BookingLimits(ResponseModel):
    upcoming: int
    max_upcoming: int
    max_per_week: int
    min_notice_minutes: int
    cancel_cutoff_minutes: int
    max_reschedules: int
    horizon_days: int


class Booking(ResponseModel):
    id: UUID
    trainer_id: UUID
    trainer_name: str
    starts_at: datetime
    ends_at: datetime
    status: BookingStatus
    topic: str
    # Present only while the booking is booked.
    meeting_url: str | None
    cancel_reason: str | None
    cancelled_by: CancelledBy | None
    rescheduled_from: UUID | None
    reschedule_count: int
    # Whether the student may still cancel or move it.
    can_change: bool
    created_at: datetime
    replayed: bool = False


class BookingPage(ResponseModel):
    items: list[Booking]
    page: PageMeta


class BookSlot(RequestModel):
    trainer_id: UUID
    # The exact start of a slot from GET /counselling/slots, with its time zone.
    starts_at: AwareDatetime
    topic: str = Field(default="", max_length=500)


class CancelBooking(RequestModel):
    reason: str | None = Field(default=None, max_length=500)


class RescheduleBooking(RequestModel):
    starts_at: AwareDatetime


# --- Helpers -------------------------------------------------------------------


async def _booking(ctx: Ctx, booking_id: UUID) -> Booking:
    """One booking of the caller's, as the database chooses to show it."""
    row = await ctx.db.fetchrow("select * from app.my_bookings(1, 0, $1)", booking_id)
    if row is None:
        raise not_found("Booking not found.")
    return Booking(**dict(row))


def limit_booking_changes(request: Request, ctx: Ctx) -> None:
    """Booking, cancelling and moving share one small allowance per person per
    minute: each of them sends mail to a trainer."""
    allowed, retry_after = request.app.state.sensitive_limiter.hit(
        f"booking_change:{ctx.principal.user_id}"
    )
    if not allowed:
        raise rate_limited(retry_after)


async def _wait_for_same_key(ctx: Ctx, key: str) -> None:
    """Requests that carry the same Idempotency-Key take turns. The lock is
    held until this request's transaction ends, so a second tap that arrives
    while the first is still being saved waits here and then finds the first
    one's answer, instead of running into the booking it is a copy of."""
    await ctx.db.execute(
        "select pg_advisory_xact_lock(hashtextextended($1, 0))",
        f"app.idempotency_keys:{ctx.principal.user_id}:{key}",
    )


async def _already_cancelled(ctx: Ctx, booking_id: UUID) -> Booking | None:
    """The caller's booking if they cancelled it themselves already. A session
    that was moved is not one of these: its place was taken by a new booking."""
    found: bool = await ctx.db.fetchval(
        """
        select exists (
          select 1 from app.bookings b
          where b.id = $1 and b.student_id = $2
            and b.status = 'cancelled' and b.cancelled_by_kind = 'student'
            and not exists (select 1 from app.bookings n where n.rescheduled_from = b.id)
        )
        """,
        booking_id,
        ctx.principal.user_id,
    )
    return await _booking(ctx, booking_id) if found else None


async def _already_moved(ctx: Ctx, booking_id: UUID, starts_at: datetime) -> Booking | None:
    """The booking the caller's session was moved to, if it was already moved
    to exactly this time and that booking still stands."""
    new_id: UUID | None = await ctx.db.fetchval(
        """
        select n.id from app.bookings n
        where n.rescheduled_from = $1 and n.student_id = $2
          and n.starts_at = $3 and n.status = 'booked'
        """,
        booking_id,
        ctx.principal.user_id,
        starts_at,
    )
    if new_id is None:
        return None
    booking = await _booking(ctx, new_id)
    booking.replayed = True
    return booking


def _is_booking_state(exc: asyncpg.PostgresError) -> bool:
    return getattr(exc, "sqlstate", None) == "WZ509"


# --- Looking for a slot --------------------------------------------------------


@router.get(
    "/trainers",
    response_model=TrainerList,
    dependencies=COUNSELLING,
    responses=error_responses(401, 403),
    summary="Trainers who take counselling bookings",
)
async def list_counselling_trainers(ctx: CtxDep) -> TrainerList:
    rows = await ctx.db.fetch("select * from app.booking_trainers()")
    return TrainerList(items=[Trainer(**dict(r)) for r in rows])


@router.get(
    "/slots",
    response_model=SlotList,
    dependencies=COUNSELLING,
    responses=error_responses(401, 403, 422),
    summary="Open slots between two India dates",
)
async def list_open_slots(
    ctx: CtxDep,
    from_date: Annotated[
        date | None, Query(alias="from", description="India date, default today")
    ] = None,
    to_date: Annotated[
        date | None, Query(alias="to", description="India date, included; default from + 7 days")
    ] = None,
    trainer_id: Annotated[UUID | None, Query()] = None,
) -> SlotList:
    """Slots that can be booked now: not taken, not clashing with a session the
    caller already has, not too soon and not beyond the booking horizon. At
    most 31 days per request. The meeting link is never part of a slot."""
    start: date = from_date or await ctx.db.fetchval("select app.today()")
    end = to_date or start + timedelta(days=DEFAULT_RANGE_DAYS)
    rows = await ctx.db.fetch("select * from app.open_slots($1, $2, $3)", start, end, trainer_id)
    return SlotList(from_date=start, to_date=end, slots=[Slot(**dict(r)) for r in rows])


@router.get(
    "/limits",
    response_model=BookingLimits,
    dependencies=COUNSELLING,
    responses=error_responses(401, 403),
    summary="The booking rules, and how many sessions I have coming",
)
async def get_booking_limits(ctx: CtxDep) -> BookingLimits:
    row = await ctx.db.fetchrow("select * from app.my_booking_limits()")
    assert row is not None  # the function always returns one row
    return BookingLimits(**dict(row))


# --- Bookings ------------------------------------------------------------------


@router.post(
    "/bookings",
    response_model=Booking,
    status_code=201,
    dependencies=BOOKING,
    responses=error_responses(401, 403, 409, 422, 429),
    summary="Book a slot",
)
async def book_counselling_slot(
    body: BookSlot,
    request: Request,
    response: Response,
    ctx: CtxDep,
    idempotency_key: idempotency.IdempotencyKey,
) -> Booking:
    """One transaction: the booking and its confirmation mails happen together
    or not at all. Sending the same Idempotency-Key again (a double tap, a
    retry after a timeout) returns the first booking instead of asking twice.

    429 `rate_limited`: too many bookings, cancellations and moves in a minute.
    429 `too_many_bookings_today`: the bookings made in the last 24 hours,
    counting cancelled and moved ones, have reached the limit.
    """
    route = "POST /counselling/bookings"
    digest = idempotency.request_hash(body.model_dump(mode="json"))
    # Two requests with the same key at the same moment are taken one after
    # the other, so the second is a replay (200, `replayed: true`) and never
    # a `booking_clash` with the first.
    await _wait_for_same_key(ctx, idempotency_key)
    replay = await idempotency.find_replay(ctx, idempotency_key, route, digest)
    if replay is not None:
        response.status_code = 200
        booking = await _booking(ctx, UUID(replay["id"]))
        booking.replayed = True
        return booking

    limit_booking_changes(request, ctx)
    booking_id: UUID = await ctx.db.fetchval(
        "select app.book_slot($1, $2, $3)", body.trainer_id, body.starts_at, body.topic
    )
    try:
        async with ctx.db.transaction():
            await idempotency.remember(
                ctx, idempotency_key, route, digest, 201, {"id": str(booking_id)}
            )
    except asyncpg.UniqueViolationError as exc:
        # The same key arrived twice at the same moment. This one is undone.
        raise conflict(
            "request_in_progress", "This booking is already being saved. Please wait."
        ) from exc
    return await _booking(ctx, booking_id)


@router.get(
    "/bookings",
    response_model=BookingPage,
    dependencies=MY_SESSIONS,
    responses=error_responses(401, 403, 422),
    summary="My counselling sessions, latest first",
)
async def list_my_bookings(
    ctx: CtxDep, limit: LimitParam = 25, offset: OffsetParam = 0
) -> BookingPage:
    rows = await ctx.db.fetch("select * from app.my_bookings($1, $2)", limit, offset)
    # Row-level security shows a student their own bookings; the filter keeps a
    # trainer's or an admin's count to the sessions they booked as a student.
    total: int = await ctx.db.fetchval(
        "select count(*) from app.bookings where student_id = $1", ctx.principal.user_id
    )
    return BookingPage(
        items=[Booking(**dict(r)) for r in rows],
        page=PageMeta(total=total, limit=limit, offset=offset),
    )


@router.get(
    "/bookings/{booking_id}",
    response_model=Booking,
    dependencies=MY_SESSIONS,
    responses=error_responses(401, 403, 404, 422),
    summary="One of my counselling sessions",
)
async def get_my_booking(booking_id: UUID, ctx: CtxDep) -> Booking:
    return await _booking(ctx, booking_id)


@router.post(
    "/bookings/{booking_id}/cancel",
    response_model=Booking,
    responses=error_responses(401, 403, 404, 409, 422, 429),
    summary="Cancel my session",
)
async def cancel_my_booking(
    booking_id: UUID, body: CancelBooking, request: Request, ctx: CtxDep
) -> Booking:
    """Allowed until the cancellation cutoff. The trainer is told by email.

    Works from any signed-in device, and after the caller's access to
    counselling has ended, so a slot can always be given back; the answer then
    carries no meeting link."""
    # Cancelling a session the caller has already cancelled (a double tap)
    # answers 200 with the cancelled booking and sends nothing again.
    done = await _already_cancelled(ctx, booking_id)
    if done is not None:
        return done
    limit_booking_changes(request, ctx)
    try:
        async with ctx.db.transaction():
            await ctx.db.execute("select app.cancel_booking($1, $2)", booking_id, body.reason)
    except asyncpg.PostgresError as exc:
        # Two taps at the same moment: the second waited for the first.
        done = await _already_cancelled(ctx, booking_id) if _is_booking_state(exc) else None
        if done is None:
            raise
        return done
    return await _booking(ctx, booking_id)


@router.post(
    "/bookings/{booking_id}/reschedule",
    response_model=Booking,
    dependencies=BOOKING,
    responses=error_responses(401, 403, 404, 409, 422, 429),
    summary="Move my session to another open slot of the same trainer",
)
async def reschedule_my_booking(
    booking_id: UUID, body: RescheduleBooking, request: Request, ctx: CtxDep
) -> Booking:
    """The old time is released and the new one taken in one step: if the new
    slot cannot be had, nothing changes. Returns the new booking, whose
    `rescheduled_from` is the old one. A move counts as a booking made today
    (429 `too_many_bookings_today`)."""
    # Asking again for the move that was just made (a double tap: the same
    # booking to the same time) answers with that new booking and
    # `replayed: true` instead of 409 `booking_state`.
    done = await _already_moved(ctx, booking_id, body.starts_at)
    if done is not None:
        return done
    limit_booking_changes(request, ctx)
    try:
        async with ctx.db.transaction():
            new_id: UUID = await ctx.db.fetchval(
                "select app.reschedule_booking($1, $2)", booking_id, body.starts_at
            )
    except asyncpg.PostgresError as exc:
        # Two taps at the same moment: the second waited for the first.
        done = (
            await _already_moved(ctx, booking_id, body.starts_at)
            if _is_booking_state(exc)
            else None
        )
        if done is None:
            raise
        return done
    return await _booking(ctx, new_id)


@router.get(
    "/bookings/{booking_id}/calendar.ics",
    response_class=Response,
    responses={
        200: {"content": {"text/calendar": {}}},
        **error_responses(401, 403, 404, 409, 422),
    },
    dependencies=MY_SESSIONS,
    summary="My booked session as a calendar file",
)
async def download_booking_calendar(booking_id: UUID, ctx: CtxDep) -> Response:
    """The same event as the one in the confirmation email (same id and
    revision), as a plain calendar file with no addresses in it."""
    booking = await _booking(ctx, booking_id)
    if booking.status != "booked":
        raise conflict("booking_state", "Only a booked session has a calendar file.")
    series_id: UUID | None = await ctx.db.fetchval(
        "select series_id from app.bookings where id = $1 and student_id = $2",
        booking_id,
        ctx.principal.user_id,
    )
    if series_id is None:
        raise not_found("Booking not found.")
    payload: dict[str, Any] = {
        "ics_uid": f"booking-{series_id}@wingzhub",
        "sequence": booking.reschedule_count,
        "starts_at": booking.starts_at,
        "ends_at": booking.ends_at,
        "trainer_name": booking.trainer_name,
        "topic": booking.topic,
        "meeting_url": booking.meeting_url,
        "audience": "student",
    }
    return Response(
        content=ics.booking_calendar("booking_confirmed", payload).encode("utf-8"),
        media_type="text/calendar; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="wingz-session.ics"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )
