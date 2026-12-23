"""Staff: counselling.

A trainer keeps their own counselling profile (a short bio, their meeting
link, whether they take bookings), their weekly hours and the exceptions to
them, and sees and manages the sessions booked with them. An admin can do the
same for any trainer and sees every booking.

`/staff/...` routes answer for the caller. `/admin/...` routes name a trainer
and are for admins only. Row-level security repeats both rules in the
database: a trainer cannot read or write another trainer's rows even with a
forged id.

Times of day are India wall-clock times written `HH:MM` (`24:00` is allowed
as the end of a window). Dates are India calendar dates. Instants are UTC.

Trainers see a student's name and nothing else about them; only the admin
list carries email and phone.

Changing hours or adding an exception never touches a session that is already
booked: those stay until somebody cancels them.
"""

from __future__ import annotations

import csv
import io
from datetime import date, datetime, timedelta, timezone
from typing import Annotated, Any, Literal
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Query, Response
from pydantic import Field, field_validator

from app.auth.context import AdminDep, Ctx, StaffDep
from app.core import ics
from app.core.errors import AppError, conflict, error_responses, not_found
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel

router = APIRouter(tags=["Staff: counselling"])

IST = timezone(timedelta(hours=5, minutes=30))
MAX_WINDOWS_PER_WEEKDAY = 12
MAX_EXCEPTIONS_PER_DATE = 10
MAX_EXCEPTION_DAYS_AHEAD = 366
EXCEPTION_LIST_LIMIT = 500
# An export is one file, not a page; this bounds what one request can build.
EXPORT_MAX_ROWS = 20_000
EXPORT_PAGE = 100

BookingStatus = Literal["booked", "cancelled", "completed", "no_show"]
CancelledBy = Literal["student", "trainer", "admin"]
ExceptionKind = Literal["unavailable", "extra"]

TimeOfDay = Annotated[
    str, Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$", description="India time, HH:MM")
]
EndTimeOfDay = Annotated[
    str,
    Field(pattern=r"^(([01]\d|2[0-3]):[0-5]\d|24:00)$", description="India time, HH:MM or 24:00"),
]
SlotMinutes = Annotated[int, Field(ge=10, le=240)]


def invalid(code: str, message: str) -> AppError:
    return AppError(422, code, message)


# --- CSV (the same rule as the fees export) --------------------------------------

_FORMULA_STARTS = ("=", "+", "-", "@", "\t", "\r")


def csv_cell(value: Any) -> str:
    """Text for one cell. A cell a spreadsheet would run as a formula is made inert."""
    text = "" if value is None else str(value)
    return "'" + text if text.startswith(_FORMULA_STARTS) else text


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


class TrainerProfile(ResponseModel):
    user_id: UUID
    full_name: str
    bio: str
    meeting_url: str | None
    accepts_bookings: bool
    # Number of weekly windows. With none, no slots are offered.
    weekly_windows: int
    updated_at: datetime | None


class UpdateTrainerProfile(RequestModel):
    bio: str = Field(default="", max_length=1000)
    meeting_url: str | None = Field(default=None, max_length=500)
    accepts_bookings: bool = False

    @field_validator("meeting_url")
    @classmethod
    def _https_link(cls, value: str | None) -> str | None:
        if value is None or value == "":
            return None
        # The same rule the calendar file and the database apply: a plain host
        # name, so the link cannot show one site and open another.
        if ics.safe_meeting_url(value) is None:
            raise ValueError(
                "the meeting link must be a plain https:// address, "
                "like https://meet.google.com/abc-defg-hij"
            )
        return value


class TrainerState(ResponseModel):
    user_id: UUID
    full_name: str
    role: Literal["trainer", "admin"]
    account_status: Literal["active", "blocked"]
    has_profile: bool
    accepts_bookings: bool
    meeting_url: str | None
    weekly_windows: int
    upcoming_bookings: int
    # True when students can see and book this trainer's slots right now.
    bookable: bool


class TrainerStateList(ResponseModel):
    items: list[TrainerState]


class Window(ResponseModel):
    id: UUID
    weekday: int
    start_time: str
    end_time: str
    slot_minutes: int
    # How many slots this window gives on each such day.
    slots: int


class WindowList(ResponseModel):
    items: list[Window]


class WindowIn(RequestModel):
    weekday: int = Field(ge=1, le=7, description="1 = Monday ... 7 = Sunday")
    start_time: TimeOfDay
    end_time: EndTimeOfDay
    slot_minutes: SlotMinutes = 30


class AvailabilityException(ResponseModel):
    id: UUID
    on_date: date
    kind: ExceptionKind
    start_time: str | None
    end_time: str | None
    slot_minutes: int | None
    note: str | None
    # For time off: sessions already booked in it. They are not cancelled by
    # the exception; cancel them one by one if they cannot happen.
    booked_sessions: int


class ExceptionList(ResponseModel):
    items: list[AvailabilityException]


class ExceptionIn(RequestModel):
    on_date: date
    kind: ExceptionKind
    start_time: TimeOfDay | None = None
    end_time: EndTimeOfDay | None = None
    slot_minutes: SlotMinutes | None = None
    note: str | None = Field(default=None, max_length=200)


class TrainerBooking(ResponseModel):
    id: UUID
    student_id: UUID
    student_name: str
    starts_at: datetime
    ends_at: datetime
    status: BookingStatus
    topic: str
    cancel_reason: str | None
    cancelled_by: CancelledBy | None
    reschedule_count: int
    created_at: datetime


class TrainerBookingPage(ResponseModel):
    items: list[TrainerBooking]
    page: PageMeta


class AdminBooking(ResponseModel):
    id: UUID
    trainer_id: UUID
    trainer_name: str
    student_id: UUID
    student_name: str
    student_email: str
    student_phone: str | None
    starts_at: datetime
    ends_at: datetime
    status: BookingStatus
    topic: str
    cancel_reason: str | None
    cancelled_by: CancelledBy | None
    cancelled_at: datetime | None
    rescheduled_from: UUID | None
    reschedule_count: int
    created_at: datetime


class AdminBookingPage(ResponseModel):
    items: list[AdminBooking]
    page: PageMeta


class StaffCancelBooking(RequestModel):
    # The student is told the reason by email.
    reason: str = Field(min_length=1, max_length=500)


class SetOutcome(RequestModel):
    status: Literal["completed", "no_show"]


class BookingState(ResponseModel):
    id: UUID
    status: BookingStatus
    cancelled_by: CancelledBy | None
    cancelled_at: datetime | None


# --- Shared helpers ------------------------------------------------------------


def _minutes(value: str) -> int:
    hours, _, minutes = value.partition(":")
    return int(hours) * 60 + int(minutes)


def _check_span(start: str, end: str, slot_minutes: int, code: str = "invalid_window") -> None:
    length = _minutes(end) - _minutes(start)
    if length <= 0:
        raise invalid(code, "The end time must be after the start time.")
    if length < slot_minutes:
        raise invalid(code, "The hours are shorter than one slot.")
    if length % slot_minutes:
        raise invalid(
            code, "The hours must divide into whole slots. Change the end time or the slot length."
        )


async def _require_trainer(ctx: Ctx, user_id: UUID) -> str:
    """The name of a member of staff, or 404. Students never have counselling hours."""
    name: str | None = await ctx.db.fetchval(
        "select full_name from app.profiles where id = $1 and role in ('trainer', 'admin')",
        user_id,
    )
    if name is None:
        raise not_found("Trainer not found.")
    return name


async def _lock_trainer(ctx: Ctx, trainer_id: UUID) -> None:
    """One trainer's hours change one request at a time, so two requests cannot
    both pass the overlap check."""
    await ctx.db.execute(
        "select pg_advisory_xact_lock(hashtextextended($1, 0))",
        f"app.trainer_availability:{trainer_id}",
    )


# --- Profile ---------------------------------------------------------------------


async def _profile(ctx: Ctx, trainer_id: UUID, full_name: str) -> TrainerProfile:
    row = await ctx.db.fetchrow(
        "select bio, meeting_url, accepts_bookings, updated_at "
        "from app.trainer_profiles where user_id = $1",
        trainer_id,
    )
    windows: int = await ctx.db.fetchval(
        "select count(*) from app.trainer_availability where trainer_id = $1", trainer_id
    )
    return TrainerProfile(
        user_id=trainer_id,
        full_name=full_name,
        bio=row["bio"] if row else "",
        meeting_url=row["meeting_url"] if row else None,
        accepts_bookings=row["accepts_bookings"] if row else False,
        weekly_windows=windows,
        updated_at=row["updated_at"] if row else None,
    )


async def _save_profile(
    ctx: Ctx, trainer_id: UUID, full_name: str, body: UpdateTrainerProfile
) -> TrainerProfile:
    if body.accepts_bookings and body.meeting_url is None:
        raise invalid("meeting_link_required", "Add a meeting link before accepting bookings.")
    before = await ctx.db.fetchrow(
        "select bio, meeting_url, accepts_bookings from app.trainer_profiles "
        "where user_id = $1 for update",
        trainer_id,
    )
    await ctx.db.execute(
        """
        insert into app.trainer_profiles (user_id, bio, meeting_url, accepts_bookings)
        values ($1, $2, $3, $4)
        on conflict (user_id) do update
        set bio = excluded.bio, meeting_url = excluded.meeting_url,
            accepts_bookings = excluded.accepts_bookings
        """,
        trainer_id,
        body.bio,
        body.meeting_url,
        body.accepts_bookings,
    )
    new = {
        "bio": body.bio,
        "meeting_url": body.meeting_url,
        "accepts_bookings": body.accepts_bookings,
    }
    changed = sorted(k for k, v in new.items() if before is None or before[k] != v)
    # Field names only: the bio and the link stay out of the audit log.
    await ctx.audit(
        "trainer_profile.updated",
        entity_type="trainer_profile",
        entity_id=trainer_id,
        details={
            "fields": changed,
            "created": before is None,
            "accepts_bookings": body.accepts_bookings,
        },
    )
    return await _profile(ctx, trainer_id, full_name)


@router.get(
    "/staff/counselling/profile",
    response_model=TrainerProfile,
    responses=error_responses(401, 403),
    summary="My counselling profile",
)
async def staff_get_counselling_profile(ctx: StaffDep) -> TrainerProfile:
    return await _profile(ctx, ctx.principal.user_id, ctx.principal.full_name)


@router.put(
    "/staff/counselling/profile",
    response_model=TrainerProfile,
    responses=error_responses(401, 403, 422),
    summary="Save my counselling profile",
)
async def staff_save_counselling_profile(
    body: UpdateTrainerProfile, ctx: StaffDep
) -> TrainerProfile:
    """Replaces all three fields. Bookings cannot be accepted without a meeting link."""
    return await _save_profile(ctx, ctx.principal.user_id, ctx.principal.full_name, body)


@router.get(
    "/admin/counselling/trainers",
    response_model=TrainerStateList,
    responses=error_responses(401, 403),
    summary="Every trainer and whether students can book them",
)
async def admin_list_counselling_trainers(ctx: AdminDep) -> TrainerStateList:
    rows = await ctx.db.fetch(
        """
        select p.id as user_id, p.full_name, p.role::text as role,
               p.status::text as account_status,
               tp.user_id is not null as has_profile,
               coalesce(tp.accepts_bookings, false) as accepts_bookings,
               tp.meeting_url,
               (select count(*) from app.trainer_availability a
                where a.trainer_id = p.id)::integer as weekly_windows,
               (select count(*) from app.bookings b
                where b.trainer_id = p.id and b.status = 'booked'
                  and b.ends_at > now())::integer as upcoming_bookings
        from app.profiles p
        left join app.trainer_profiles tp on tp.user_id = p.id
        where p.role in ('trainer', 'admin')
        order by p.full_name, p.id
        """
    )
    return TrainerStateList(
        items=[
            TrainerState(
                **dict(r),
                bookable=bool(
                    r["accepts_bookings"]
                    and r["meeting_url"]
                    and r["account_status"] == "active"
                    and r["weekly_windows"] > 0
                ),
            )
            for r in rows
        ]
    )


@router.get(
    "/admin/counselling/trainers/{user_id}/profile",
    response_model=TrainerProfile,
    responses=error_responses(401, 403, 404, 422),
    summary="A trainer's counselling profile",
)
async def admin_get_counselling_profile(user_id: UUID, ctx: AdminDep) -> TrainerProfile:
    return await _profile(ctx, user_id, await _require_trainer(ctx, user_id))


@router.put(
    "/admin/counselling/trainers/{user_id}/profile",
    response_model=TrainerProfile,
    responses=error_responses(401, 403, 404, 422),
    summary="Save a trainer's counselling profile",
)
async def admin_save_counselling_profile(
    user_id: UUID, body: UpdateTrainerProfile, ctx: AdminDep
) -> TrainerProfile:
    return await _save_profile(ctx, user_id, await _require_trainer(ctx, user_id), body)


# --- Weekly availability -----------------------------------------------------------

_WINDOW_SELECT = """
    select a.id, a.weekday::integer as weekday,
           to_char(a.start_time, 'HH24:MI') as start_time,
           to_char(a.end_time, 'HH24:MI') as end_time,
           a.slot_minutes,
           ((extract(epoch from (a.end_time - a.start_time))::integer / 60)
            / a.slot_minutes)::integer as slots
    from app.trainer_availability a
"""


async def _windows(ctx: Ctx, trainer_id: UUID) -> WindowList:
    rows = await ctx.db.fetch(
        _WINDOW_SELECT + " where a.trainer_id = $1 order by a.weekday, a.start_time", trainer_id
    )
    return WindowList(items=[Window(**dict(r)) for r in rows])


async def _window(ctx: Ctx, trainer_id: UUID, window_id: UUID) -> Window:
    row = await ctx.db.fetchrow(
        _WINDOW_SELECT + " where a.id = $1 and a.trainer_id = $2", window_id, trainer_id
    )
    if row is None:
        raise not_found("Those hours were not found.")
    return Window(**dict(row))


async def _check_window(
    ctx: Ctx, trainer_id: UUID, body: WindowIn, *, replacing: UUID | None
) -> None:
    """Called with the trainer's lock held."""
    _check_span(body.start_time, body.end_time, body.slot_minutes)
    others = await ctx.db.fetch(
        "select start_time < $3::text::time and end_time > $2::text::time as overlaps "
        "from app.trainer_availability "
        "where trainer_id = $1 and weekday = $4 and id is distinct from $5",
        trainer_id,
        body.start_time,
        body.end_time,
        body.weekday,
        replacing,
    )
    if any(r["overlaps"] for r in others):
        raise conflict(
            "availability_overlap", "These hours overlap other hours you have on that day."
        )
    if len(others) >= MAX_WINDOWS_PER_WEEKDAY:
        raise conflict("too_many_windows", "That day already has the most sets of hours allowed.")


async def _add_window(ctx: Ctx, trainer_id: UUID, body: WindowIn) -> Window:
    await _lock_trainer(ctx, trainer_id)
    await _check_window(ctx, trainer_id, body, replacing=None)
    window_id: UUID = await ctx.db.fetchval(
        "insert into app.trainer_availability "
        "(trainer_id, weekday, start_time, end_time, slot_minutes) "
        "values ($1, $2, $3::text::time, $4::text::time, $5) returning id",
        trainer_id,
        body.weekday,
        body.start_time,
        body.end_time,
        body.slot_minutes,
    )
    await ctx.audit(
        "availability.added",
        entity_type="trainer_availability",
        entity_id=window_id,
        details={"trainer_id": str(trainer_id), **body.model_dump()},
    )
    return await _window(ctx, trainer_id, window_id)


async def _update_window(ctx: Ctx, trainer_id: UUID, window_id: UUID, body: WindowIn) -> Window:
    await _lock_trainer(ctx, trainer_id)
    await _window(ctx, trainer_id, window_id)
    await _check_window(ctx, trainer_id, body, replacing=window_id)
    await ctx.db.execute(
        "update app.trainer_availability "
        "set weekday = $3, start_time = $4::text::time, end_time = $5::text::time, "
        "    slot_minutes = $6 "
        "where id = $1 and trainer_id = $2",
        window_id,
        trainer_id,
        body.weekday,
        body.start_time,
        body.end_time,
        body.slot_minutes,
    )
    await ctx.audit(
        "availability.updated",
        entity_type="trainer_availability",
        entity_id=window_id,
        details={"trainer_id": str(trainer_id), **body.model_dump()},
    )
    return await _window(ctx, trainer_id, window_id)


async def _delete_window(ctx: Ctx, trainer_id: UUID, window_id: UUID) -> Response:
    deleted = await ctx.db.execute(
        "delete from app.trainer_availability where id = $1 and trainer_id = $2",
        window_id,
        trainer_id,
    )
    if deleted != "DELETE 1":
        raise not_found("Those hours were not found.")
    await ctx.audit(
        "availability.deleted",
        entity_type="trainer_availability",
        entity_id=window_id,
        details={"trainer_id": str(trainer_id)},
    )
    return Response(status_code=204)


@router.get(
    "/staff/counselling/availability",
    response_model=WindowList,
    responses=error_responses(401, 403),
    summary="My weekly hours",
)
async def staff_list_availability(ctx: StaffDep) -> WindowList:
    return await _windows(ctx, ctx.principal.user_id)


@router.post(
    "/staff/counselling/availability",
    response_model=Window,
    status_code=201,
    responses=error_responses(401, 403, 409, 422),
    summary="Add weekly hours",
)
async def staff_add_availability(body: WindowIn, ctx: StaffDep) -> Window:
    """The hours are cut into slots of `slot_minutes` and must divide into
    whole slots. Hours on one weekday may not overlap."""
    return await _add_window(ctx, ctx.principal.user_id, body)


@router.put(
    "/staff/counselling/availability/{window_id}",
    response_model=Window,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Change weekly hours",
)
async def staff_update_availability(window_id: UUID, body: WindowIn, ctx: StaffDep) -> Window:
    return await _update_window(ctx, ctx.principal.user_id, window_id, body)


@router.delete(
    "/staff/counselling/availability/{window_id}",
    status_code=204,
    responses=error_responses(401, 403, 404, 422),
    summary="Remove weekly hours",
)
async def staff_delete_availability(window_id: UUID, ctx: StaffDep) -> Response:
    return await _delete_window(ctx, ctx.principal.user_id, window_id)


@router.get(
    "/admin/counselling/trainers/{user_id}/availability",
    response_model=WindowList,
    responses=error_responses(401, 403, 404, 422),
    summary="A trainer's weekly hours",
)
async def admin_list_availability(user_id: UUID, ctx: AdminDep) -> WindowList:
    await _require_trainer(ctx, user_id)
    return await _windows(ctx, user_id)


@router.post(
    "/admin/counselling/trainers/{user_id}/availability",
    response_model=Window,
    status_code=201,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Add weekly hours for a trainer",
)
async def admin_add_availability(user_id: UUID, body: WindowIn, ctx: AdminDep) -> Window:
    await _require_trainer(ctx, user_id)
    return await _add_window(ctx, user_id, body)


@router.put(
    "/admin/counselling/trainers/{user_id}/availability/{window_id}",
    response_model=Window,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Change a trainer's weekly hours",
)
async def admin_update_availability(
    user_id: UUID, window_id: UUID, body: WindowIn, ctx: AdminDep
) -> Window:
    await _require_trainer(ctx, user_id)
    return await _update_window(ctx, user_id, window_id, body)


@router.delete(
    "/admin/counselling/trainers/{user_id}/availability/{window_id}",
    status_code=204,
    responses=error_responses(401, 403, 404, 422),
    summary="Remove a trainer's weekly hours",
)
async def admin_delete_availability(user_id: UUID, window_id: UUID, ctx: AdminDep) -> Response:
    await _require_trainer(ctx, user_id)
    return await _delete_window(ctx, user_id, window_id)


# --- Exceptions --------------------------------------------------------------------

_EXCEPTION_SELECT = """
    select e.id, e.on_date, e.kind::text as kind,
           to_char(e.start_time, 'HH24:MI') as start_time,
           to_char(e.end_time, 'HH24:MI') as end_time,
           e.slot_minutes, e.note,
           (select count(*) from app.bookings b
            where e.kind = 'unavailable'
              and b.trainer_id = e.trainer_id and b.status = 'booked'
              and (b.starts_at at time zone 'Asia/Kolkata')::date = e.on_date
              and (e.start_time is null
                   or ((b.starts_at at time zone 'Asia/Kolkata') < e.on_date + e.end_time
                       and (b.ends_at at time zone 'Asia/Kolkata') > e.on_date + e.start_time))
           )::integer as booked_sessions
    from app.trainer_availability_exceptions e
"""


async def _exceptions(
    ctx: Ctx, trainer_id: UUID, from_date: date | None, to_date: date | None
) -> ExceptionList:
    rows = await ctx.db.fetch(
        _EXCEPTION_SELECT
        + """
        where e.trainer_id = $1
          and e.on_date >= coalesce($2::date, app.today())
          and ($3::date is null or e.on_date <= $3::date)
        order by e.on_date, e.start_time nulls first, e.id
        limit $4
        """,
        trainer_id,
        from_date,
        to_date,
        EXCEPTION_LIST_LIMIT,
    )
    return ExceptionList(items=[AvailabilityException(**dict(r)) for r in rows])


async def _exception(ctx: Ctx, trainer_id: UUID, exception_id: UUID) -> AvailabilityException:
    row = await ctx.db.fetchrow(
        _EXCEPTION_SELECT + " where e.id = $1 and e.trainer_id = $2", exception_id, trainer_id
    )
    if row is None:
        raise not_found("That exception was not found.")
    return AvailabilityException(**dict(row))


async def _check_exception(
    ctx: Ctx, trainer_id: UUID, body: ExceptionIn, *, replacing: UUID | None
) -> None:
    today: date = await ctx.db.fetchval("select app.today()")
    if body.on_date < today:
        raise invalid("invalid_exception", "The date is in the past.")
    if body.on_date > today + timedelta(days=MAX_EXCEPTION_DAYS_AHEAD):
        raise invalid("invalid_exception", "The date is more than a year away.")
    if (body.start_time is None) != (body.end_time is None):
        raise invalid("invalid_exception", "Give both a start and an end time, or neither.")
    if body.kind == "extra":
        if body.start_time is None or body.end_time is None or body.slot_minutes is None:
            raise invalid(
                "invalid_exception", "Extra hours need a start time, an end time and a slot length."
            )
        _check_span(body.start_time, body.end_time, body.slot_minutes, "invalid_exception")
    else:
        if body.slot_minutes is not None:
            raise invalid("invalid_exception", "Time off has no slot length.")
        if (
            body.start_time is not None
            and body.end_time is not None
            and _minutes(body.end_time) <= _minutes(body.start_time)
        ):
            raise invalid("invalid_exception", "The end time must be after the start time.")
    count: int = await ctx.db.fetchval(
        "select count(*) from app.trainer_availability_exceptions "
        "where trainer_id = $1 and on_date = $2 and id is distinct from $3",
        trainer_id,
        body.on_date,
        replacing,
    )
    if count >= MAX_EXCEPTIONS_PER_DATE:
        raise conflict("too_many_exceptions", "That date already has the most exceptions allowed.")


def _exception_audit(trainer_id: UUID, body: ExceptionIn) -> dict[str, Any]:
    # The note is free text and stays out of the audit log.
    return {
        "trainer_id": str(trainer_id),
        "on_date": body.on_date.isoformat(),
        "kind": body.kind,
        "whole_day": body.start_time is None,
    }


async def _add_exception(ctx: Ctx, trainer_id: UUID, body: ExceptionIn) -> AvailabilityException:
    await _lock_trainer(ctx, trainer_id)
    await _check_exception(ctx, trainer_id, body, replacing=None)
    exception_id: UUID = await ctx.db.fetchval(
        "insert into app.trainer_availability_exceptions "
        "(trainer_id, on_date, kind, start_time, end_time, slot_minutes, note) "
        "values ($1, $2, $3::app.availability_exception_kind, $4::text::time, $5::text::time, "
        "        $6, $7) returning id",
        trainer_id,
        body.on_date,
        body.kind,
        body.start_time,
        body.end_time,
        body.slot_minutes,
        body.note or None,
    )
    await ctx.audit(
        "availability_exception.added",
        entity_type="trainer_availability_exception",
        entity_id=exception_id,
        details=_exception_audit(trainer_id, body),
    )
    return await _exception(ctx, trainer_id, exception_id)


async def _update_exception(
    ctx: Ctx, trainer_id: UUID, exception_id: UUID, body: ExceptionIn
) -> AvailabilityException:
    await _lock_trainer(ctx, trainer_id)
    await _exception(ctx, trainer_id, exception_id)
    await _check_exception(ctx, trainer_id, body, replacing=exception_id)
    await ctx.db.execute(
        "update app.trainer_availability_exceptions "
        "set on_date = $3, kind = $4::app.availability_exception_kind, "
        "    start_time = $5::text::time, end_time = $6::text::time, slot_minutes = $7, note = $8 "
        "where id = $1 and trainer_id = $2",
        exception_id,
        trainer_id,
        body.on_date,
        body.kind,
        body.start_time,
        body.end_time,
        body.slot_minutes,
        body.note or None,
    )
    await ctx.audit(
        "availability_exception.updated",
        entity_type="trainer_availability_exception",
        entity_id=exception_id,
        details=_exception_audit(trainer_id, body),
    )
    return await _exception(ctx, trainer_id, exception_id)


async def _delete_exception(ctx: Ctx, trainer_id: UUID, exception_id: UUID) -> Response:
    deleted = await ctx.db.execute(
        "delete from app.trainer_availability_exceptions where id = $1 and trainer_id = $2",
        exception_id,
        trainer_id,
    )
    if deleted != "DELETE 1":
        raise not_found("That exception was not found.")
    await ctx.audit(
        "availability_exception.deleted",
        entity_type="trainer_availability_exception",
        entity_id=exception_id,
        details={"trainer_id": str(trainer_id)},
    )
    return Response(status_code=204)


@router.get(
    "/staff/counselling/exceptions",
    response_model=ExceptionList,
    responses=error_responses(401, 403, 422),
    summary="My time off and extra hours, from today",
)
async def staff_list_exceptions(
    ctx: StaffDep,
    from_date: Annotated[date | None, Query(alias="from", description="India date")] = None,
    to_date: Annotated[date | None, Query(alias="to", description="India date")] = None,
) -> ExceptionList:
    return await _exceptions(ctx, ctx.principal.user_id, from_date, to_date)


@router.post(
    "/staff/counselling/exceptions",
    response_model=AvailabilityException,
    status_code=201,
    responses=error_responses(401, 403, 409, 422),
    summary="Add time off or extra hours on one date",
)
async def staff_add_exception(body: ExceptionIn, ctx: StaffDep) -> AvailabilityException:
    """`unavailable` with no times is the whole day off; with times, that part
    of the day. `extra` adds hours that day, cut into slots like weekly hours."""
    return await _add_exception(ctx, ctx.principal.user_id, body)


@router.put(
    "/staff/counselling/exceptions/{exception_id}",
    response_model=AvailabilityException,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Change an exception",
)
async def staff_update_exception(
    exception_id: UUID, body: ExceptionIn, ctx: StaffDep
) -> AvailabilityException:
    return await _update_exception(ctx, ctx.principal.user_id, exception_id, body)


@router.delete(
    "/staff/counselling/exceptions/{exception_id}",
    status_code=204,
    responses=error_responses(401, 403, 404, 422),
    summary="Remove an exception",
)
async def staff_delete_exception(exception_id: UUID, ctx: StaffDep) -> Response:
    return await _delete_exception(ctx, ctx.principal.user_id, exception_id)


@router.get(
    "/admin/counselling/trainers/{user_id}/exceptions",
    response_model=ExceptionList,
    responses=error_responses(401, 403, 404, 422),
    summary="A trainer's time off and extra hours, from today",
)
async def admin_list_exceptions(
    user_id: UUID,
    ctx: AdminDep,
    from_date: Annotated[date | None, Query(alias="from", description="India date")] = None,
    to_date: Annotated[date | None, Query(alias="to", description="India date")] = None,
) -> ExceptionList:
    await _require_trainer(ctx, user_id)
    return await _exceptions(ctx, user_id, from_date, to_date)


@router.post(
    "/admin/counselling/trainers/{user_id}/exceptions",
    response_model=AvailabilityException,
    status_code=201,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Add time off or extra hours for a trainer",
)
async def admin_add_exception(
    user_id: UUID, body: ExceptionIn, ctx: AdminDep
) -> AvailabilityException:
    await _require_trainer(ctx, user_id)
    return await _add_exception(ctx, user_id, body)


@router.put(
    "/admin/counselling/trainers/{user_id}/exceptions/{exception_id}",
    response_model=AvailabilityException,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Change a trainer's exception",
)
async def admin_update_exception(
    user_id: UUID, exception_id: UUID, body: ExceptionIn, ctx: AdminDep
) -> AvailabilityException:
    await _require_trainer(ctx, user_id)
    return await _update_exception(ctx, user_id, exception_id, body)


@router.delete(
    "/admin/counselling/trainers/{user_id}/exceptions/{exception_id}",
    status_code=204,
    responses=error_responses(401, 403, 404, 422),
    summary="Remove a trainer's exception",
)
async def admin_delete_exception(user_id: UUID, exception_id: UUID, ctx: AdminDep) -> Response:
    await _require_trainer(ctx, user_id)
    return await _delete_exception(ctx, user_id, exception_id)


# --- Bookings ------------------------------------------------------------------

# India dates to the instants the database functions filter on: `from` is the
# start of that day, `to` the end of that day (so both dates are included).
_FROM = "($1::date)::timestamp at time zone 'Asia/Kolkata'"
_TO = "($2::date + 1)::timestamp at time zone 'Asia/Kolkata'"


def _total(rows: list[asyncpg.Record]) -> int | None:
    return int(rows[0]["total_count"]) if rows else None


@router.get(
    "/staff/counselling/bookings",
    response_model=TrainerBookingPage,
    responses=error_responses(401, 403, 422),
    summary="Sessions booked with me, latest first",
)
async def staff_list_bookings(
    ctx: StaffDep,
    limit: LimitParam = 25,
    offset: OffsetParam = 0,
    from_date: Annotated[date | None, Query(alias="from", description="India date")] = None,
    to_date: Annotated[date | None, Query(alias="to", description="India date, included")] = None,
    status: Annotated[BookingStatus | None, Query()] = None,
) -> TrainerBookingPage:
    """The student's name only: no email and no phone."""
    query = f"select * from app.trainer_bookings({_FROM}, {_TO}, $3::app.booking_status, $4, $5)"  # noqa: S608
    rows = await ctx.db.fetch(query, from_date, to_date, status, limit, offset)
    total = _total(rows)
    if total is None:
        total = _total(await ctx.db.fetch(query, from_date, to_date, status, 1, 0)) or 0
    return TrainerBookingPage(
        items=[
            TrainerBooking(**{k: v for k, v in dict(r).items() if k != "total_count"}) for r in rows
        ],
        page=PageMeta(total=total, limit=limit, offset=offset),
    )


async def _booking_state(ctx: Ctx, booking_id: UUID) -> BookingState:
    # Row-level security: a trainer reads only bookings made with them.
    row = await ctx.db.fetchrow(
        "select id, status::text as status, cancelled_by_kind as cancelled_by, cancelled_at "
        "from app.bookings where id = $1",
        booking_id,
    )
    if row is None:
        raise not_found("Booking not found.")
    return BookingState(**dict(row))


@router.post(
    "/staff/counselling/bookings/{booking_id}/cancel",
    response_model=BookingState,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Cancel a session booked with me (an admin: any session)",
)
async def staff_cancel_booking(
    booking_id: UUID, body: StaffCancelBooking, ctx: StaffDep
) -> BookingState:
    """No cutoff for staff. The reason is required: the student is told by email."""
    await ctx.db.execute("select app.staff_cancel_booking($1, $2)", booking_id, body.reason)
    # The reason is free text and stays out of the audit log.
    await ctx.audit("booking.cancelled_by_staff", entity_type="booking", entity_id=booking_id)
    return await _booking_state(ctx, booking_id)


@router.post(
    "/staff/counselling/bookings/{booking_id}/outcome",
    response_model=BookingState,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Record that a session happened, or that the student did not come",
)
async def staff_set_booking_outcome(
    booking_id: UUID, body: SetOutcome, ctx: StaffDep
) -> BookingState:
    """Possible once the session has started. May be corrected afterwards."""
    await ctx.db.execute(
        "select app.set_booking_outcome($1, $2::app.booking_status)", booking_id, body.status
    )
    await ctx.audit(
        "booking.outcome_set",
        entity_type="booking",
        entity_id=booking_id,
        details={"status": body.status},
    )
    return await _booking_state(ctx, booking_id)


_ADMIN_BOOKINGS = (
    "select * from app.admin_bookings("  # noqa: S608
    f"$3, $4, $5::app.booking_status, {_FROM}, {_TO}, $6, $7)"
)


def _admin_booking(row: asyncpg.Record) -> AdminBooking:
    return AdminBooking(**{k: v for k, v in dict(row).items() if k != "total_count"})


@router.get(
    "/admin/counselling/bookings",
    response_model=AdminBookingPage,
    responses=error_responses(401, 403, 422),
    summary="Every counselling booking, latest first",
)
async def admin_list_bookings(
    ctx: AdminDep,
    limit: LimitParam = 25,
    offset: OffsetParam = 0,
    trainer_id: Annotated[UUID | None, Query()] = None,
    student_id: Annotated[UUID | None, Query()] = None,
    status: Annotated[BookingStatus | None, Query()] = None,
    from_date: Annotated[date | None, Query(alias="from", description="India date")] = None,
    to_date: Annotated[date | None, Query(alias="to", description="India date, included")] = None,
) -> AdminBookingPage:
    args = (from_date, to_date, trainer_id, student_id, status)
    rows = await ctx.db.fetch(_ADMIN_BOOKINGS, *args, limit, offset)
    total = _total(rows)
    if total is None:
        total = _total(await ctx.db.fetch(_ADMIN_BOOKINGS, *args, 1, 0)) or 0
    return AdminBookingPage(
        items=[_admin_booking(r) for r in rows],
        page=PageMeta(total=total, limit=limit, offset=offset),
    )


def _ist(moment: datetime | None) -> str:
    return moment.astimezone(IST).strftime("%Y-%m-%d %H:%M") if moment else ""


@router.get(
    "/admin/counselling/bookings/export.csv",
    response_class=Response,
    responses={200: {"content": {"text/csv": {}}}, **error_responses(401, 403, 422)},
    summary="The bookings list as a CSV file (times in India time)",
)
async def admin_export_bookings(
    ctx: AdminDep,
    trainer_id: Annotated[UUID | None, Query()] = None,
    student_id: Annotated[UUID | None, Query()] = None,
    status: Annotated[BookingStatus | None, Query()] = None,
    from_date: Annotated[date | None, Query(alias="from", description="India date")] = None,
    to_date: Annotated[date | None, Query(alias="to", description="India date, included")] = None,
) -> Response:
    args = (from_date, to_date, trainer_id, student_id, status)
    items: list[AdminBooking] = []
    while len(items) < EXPORT_MAX_ROWS:
        rows = await ctx.db.fetch(_ADMIN_BOOKINGS, *args, EXPORT_PAGE, len(items))
        items += [_admin_booking(r) for r in rows]
        if len(rows) < EXPORT_PAGE:
            break
    await ctx.audit("bookings.exported", details={"rows": len(items)})
    return csv_response(
        "wingz-counselling-bookings.csv",
        [
            "Date and time (IST)",
            "Ends (IST)",
            "Status",
            "Trainer",
            "Student",
            "Email",
            "Phone",
            "Topic",
            "Cancelled by",
            "Cancelled at (IST)",
            "Reason",
            "Times moved",
            "Booked at (IST)",
        ],
        [
            [
                _ist(i.starts_at),
                _ist(i.ends_at),
                i.status,
                i.trainer_name,
                i.student_name,
                i.student_email,
                i.student_phone,
                i.topic,
                i.cancelled_by,
                _ist(i.cancelled_at),
                i.cancel_reason,
                i.reschedule_count,
                _ist(i.created_at),
            ]
            for i in items
        ],
    )
