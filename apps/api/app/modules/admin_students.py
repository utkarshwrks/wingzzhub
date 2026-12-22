"""Admin: create and manage students."""

from __future__ import annotations

import secrets
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Query, Request, Response
from pydantic import EmailStr, Field, field_validator

from app.auth.context import AdminDep, Ctx
from app.core import idempotency
from app.core.errors import bad_request, conflict, error_responses, not_found, unavailable
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel
from app.integrations.supabase_admin import AuthAdminError

router = APIRouter(prefix="/admin", tags=["admin: students"])

# No look-alike characters, so a password read over the phone is not mistyped.
_PASSWORD_ALPHABET = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # noqa: S105

Money = Annotated[Decimal, Field(ge=0, max_digits=12, decimal_places=2)]


def generate_password(length: int = 14) -> str:
    return "".join(secrets.choice(_PASSWORD_ALPHABET) for _ in range(length))


class EnrollmentIn(RequestModel):
    course_id: UUID
    fee_amount: Money = Decimal("0")
    access_until: date | None = None
    next_due_on: date | None = None


class CreateStudent(RequestModel):
    full_name: str = Field(min_length=1, max_length=120)
    email: EmailStr
    phone: str | None = Field(default=None, min_length=7, max_length=20, pattern=r"^[0-9+ -]+$")
    enrollments: list[EnrollmentIn] = Field(min_length=1, max_length=20)

    @field_validator("email")
    @classmethod
    def _lower(cls, value: str) -> str:
        return value.lower()

    @field_validator("enrollments")
    @classmethod
    def _unique_courses(cls, value: list[EnrollmentIn]) -> list[EnrollmentIn]:
        if len({e.course_id for e in value}) != len(value):
            raise ValueError("each course can be listed only once")
        return value


class EnrollUser(RequestModel):
    enrollments: list[EnrollmentIn] = Field(min_length=1, max_length=20)


class StudentCreated(ResponseModel):
    id: UUID
    email: str
    # Shown once. It is not stored anywhere and cannot be retrieved later.
    temporary_password: str | None
    replayed: bool = False


class StudentEnrollment(ResponseModel):
    id: UUID
    course_id: UUID
    course_title: str
    status: Literal["active", "paused", "cancelled"]
    fee_amount: Decimal
    paid_amount: Decimal
    due_amount: Decimal
    starts_on: date
    access_until: date | None
    next_due_on: date | None


class StudentSummary(ResponseModel):
    id: UUID
    full_name: str
    email: str
    phone: str | None
    status: Literal["active", "blocked"]
    must_change_password: bool
    created_at: datetime
    total_fee: Decimal
    total_paid: Decimal
    total_due: Decimal


class StudentDetail(StudentSummary):
    enrollments: list[StudentEnrollment]


class StudentPage(ResponseModel):
    items: list[StudentSummary]
    page: PageMeta


class BlockStudent(RequestModel):
    reason: str | None = Field(default=None, max_length=500)


class Overview(ResponseModel):
    students: int
    students_blocked: int
    general_users: int
    staff: int
    fees_total: Decimal
    fees_collected: Decimal
    fees_pending: Decimal
    submissions_pending: int
    security_flags_open: int


_SUMMARY_SQL = """
    select p.id, p.full_name, p.email, p.phone, p.status, p.must_change_password, p.created_at,
           f.total_fee, f.total_paid, f.total_due
    from app.profiles p
    join app.student_fee_summary f on f.user_id = p.id
"""


async def _insert_enrollments(ctx: Ctx, user_id: UUID, items: list[EnrollmentIn]) -> None:
    try:
        await ctx.db.executemany(
            """
            insert into app.enrollments
              (user_id, course_id, fee_amount, access_until, next_due_on, created_by)
            values ($1, $2, $3, $4, $5, $6)
            """,
            [
                (
                    user_id,
                    e.course_id,
                    e.fee_amount,
                    e.access_until,
                    e.next_due_on,
                    ctx.principal.user_id,
                )
                for e in items
            ],
        )
    except asyncpg.ForeignKeyViolationError as exc:
        raise bad_request("unknown_course", "One of the selected courses does not exist.") from exc
    except asyncpg.UniqueViolationError as exc:
        raise conflict(
            "already_enrolled", "The student is already enrolled in that course."
        ) from exc
    except asyncpg.CheckViolationError as exc:
        raise bad_request("invalid_dates", "The access date cannot be in the past.") from exc


@router.get(
    "/overview",
    response_model=Overview,
    responses=error_responses(401, 403),
    summary="Numbers for the admin dashboard",
)
async def overview(ctx: AdminDep) -> Overview:
    row = await ctx.db.fetchrow(
        """
        select
          (select count(*) from app.profiles where role = 'student') as students,
          (select count(*) from app.profiles where role = 'student' and status = 'blocked')
            as students_blocked,
          (select count(*) from app.profiles where role = 'user') as general_users,
          (select count(*) from app.profiles where role in ('admin', 'trainer')) as staff,
          (select coalesce(sum(total_fee), 0) from app.student_fee_summary) as fees_total,
          (select coalesce(sum(total_paid), 0) from app.student_fee_summary) as fees_collected,
          (select coalesce(sum(total_due), 0) from app.student_fee_summary) as fees_pending,
          (select count(*) from app.submissions where status = 'pending') as submissions_pending,
          (select count(*) from app.security_flags where resolved_at is null) as security_flags_open
        """
    )
    assert row is not None
    return Overview(**dict(row))


@router.post(
    "/students",
    response_model=StudentCreated,
    status_code=201,
    responses=error_responses(400, 401, 403, 409, 422, 503),
    summary="Create a student account",
)
async def create_student(
    body: CreateStudent,
    request: Request,
    response: Response,
    ctx: AdminDep,
    idempotency_key: idempotency.IdempotencyKey,
) -> StudentCreated:
    """Creates the login, the profile and the enrollments.

    The student gets a generated temporary password and must change it at first
    sign-in. Retrying with the same Idempotency-Key returns the first result
    (without the password, which is shown only once).
    """
    route = "POST /admin/students"
    digest = idempotency.request_hash(body.model_dump(mode="json"))
    replay = await idempotency.find_replay(ctx, idempotency_key, route, digest)
    if replay is not None:
        response.status_code = 200
        return StudentCreated(**replay, temporary_password=None, replayed=True)

    if await ctx.db.fetchval("select 1 from app.profiles where email = $1", body.email):
        raise conflict("email_in_use", "An account with this email already exists.")

    auth_admin = request.app.state.auth_admin
    password = generate_password()
    try:
        user_id: UUID = await auth_admin.create_user(body.email, password, body.full_name)
    except AuthAdminError as exc:
        if exc.code in ("email_exists", "user_already_exists"):
            raise conflict("email_in_use", "An account with this email already exists.") from exc
        raise unavailable("auth_unavailable", "Could not create the login. Try again.") from exc

    try:
        # A savepoint: if any step fails, all of them are undone, and the login
        # created above is removed so nothing is left half-made.
        async with ctx.db.transaction():
            updated = await ctx.db.execute(
                """
                update app.profiles
                set role = 'student', full_name = $2, phone = $3,
                    must_change_password = true, created_by = $4
                where id = $1
                """,
                user_id,
                body.full_name,
                body.phone,
                ctx.principal.user_id,
            )
            if updated != "UPDATE 1":
                raise unavailable("profile_missing", "The profile was not created. Try again.")
            await _insert_enrollments(ctx, user_id, body.enrollments)
            await ctx.audit(
                "student.created",
                entity_type="profile",
                entity_id=user_id,
                details={"courses": [str(e.course_id) for e in body.enrollments]},
            )
            await idempotency.remember(
                ctx, idempotency_key, route, digest, 201, {"id": str(user_id), "email": body.email}
            )
    except BaseException:
        try:
            await auth_admin.delete_user(user_id)
        except AuthAdminError:
            request.app.state.logger.error(
                "orphan_auth_user", extra={"event": "orphan_auth_user", "user_id": str(user_id)}
            )
        raise

    return StudentCreated(id=user_id, email=body.email, temporary_password=password)


@router.get(
    "/students",
    response_model=StudentPage,
    responses=error_responses(401, 403, 422),
    summary="List students",
)
async def list_students(
    ctx: AdminDep,
    limit: LimitParam = 25,
    offset: OffsetParam = 0,
    q: Annotated[
        str | None, Query(min_length=1, max_length=80, description="Name, email or phone")
    ] = None,
    status: Annotated[Literal["active", "blocked"] | None, Query()] = None,
) -> StudentPage:
    pattern = None
    if q:
        escaped = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        pattern = f"%{escaped}%"
    rows = await ctx.db.fetch(
        _SUMMARY_SQL
        + """
        where p.role = 'student'
          and ($1::text is null
               or p.full_name ilike $1 or p.email ilike $1 or coalesce(p.phone, '') ilike $1)
          and ($2::app.account_status is null or p.status = $2::app.account_status)
        order by p.created_at desc, p.id
        limit $3 offset $4
        """,
        pattern,
        status,
        limit,
        offset,
    )
    total: int = await ctx.db.fetchval(
        """
        select count(*) from app.profiles p
        where p.role = 'student'
          and ($1::text is null
               or p.full_name ilike $1 or p.email ilike $1 or coalesce(p.phone, '') ilike $1)
          and ($2::app.account_status is null or p.status = $2::app.account_status)
        """,
        pattern,
        status,
    )
    return StudentPage(
        items=[StudentSummary(**dict(r)) for r in rows],
        page=PageMeta(total=total, limit=limit, offset=offset),
    )


async def _student_or_404(ctx: Ctx, student_id: UUID) -> asyncpg.Record:
    row: asyncpg.Record | None = await ctx.db.fetchrow(
        _SUMMARY_SQL + " where p.id = $1 and p.role = 'student'", student_id
    )
    if row is None:
        raise not_found("Student not found.")
    return row


@router.get(
    "/students/{student_id}",
    response_model=StudentDetail,
    responses=error_responses(401, 403, 404, 422),
    summary="One student with enrollments and derived fees",
)
async def get_student(student_id: UUID, ctx: AdminDep) -> StudentDetail:
    row = await _student_or_404(ctx, student_id)
    enrollments = await ctx.db.fetch(
        """
        select e.id, e.course_id, c.title as course_title, e.status, e.fee_amount,
               s.paid_amount, s.due_amount, e.starts_on, e.access_until, e.next_due_on
        from app.enrollments e
        join app.courses c on c.id = e.course_id
        join app.enrollment_fee_summary s on s.enrollment_id = e.id
        where e.user_id = $1
        order by c.sort_order
        """,
        student_id,
    )
    data: dict[str, Any] = dict(row)
    return StudentDetail(**data, enrollments=[StudentEnrollment(**dict(e)) for e in enrollments])


@router.post(
    "/users/{user_id}/enrollments",
    response_model=StudentDetail,
    status_code=201,
    responses=error_responses(400, 401, 403, 404, 409, 422),
    summary="Enroll an existing user, making them a student",
)
async def enroll_user(user_id: UUID, body: EnrollUser, ctx: AdminDep) -> StudentDetail:
    role = await ctx.db.fetchval("select role from app.profiles where id = $1 for update", user_id)
    if role is None:
        raise not_found("User not found.")
    if role in ("admin", "trainer"):
        raise bad_request("staff_cannot_enroll", "Staff accounts cannot be enrolled as students.")
    await _insert_enrollments(ctx, user_id, body.enrollments)
    await ctx.db.execute("update app.profiles set role = 'student' where id = $1", user_id)
    await ctx.audit(
        "student.enrolled",
        entity_type="profile",
        entity_id=user_id,
        details={"courses": [str(e.course_id) for e in body.enrollments]},
    )
    return await get_student(user_id, ctx)


async def _set_blocked(
    request: Request, ctx: Ctx, student_id: UUID, blocked: bool, reason: str | None
) -> StudentDetail:
    await _student_or_404(ctx, student_id)
    await ctx.db.execute(
        """
        update app.profiles
        set status = $2::app.account_status,
            blocked_at = case when $2::app.account_status = 'blocked' then now() end,
            blocked_reason = case when $2::app.account_status = 'blocked' then $3::text end
        where id = $1
        """,
        student_id,
        "blocked" if blocked else "active",
        reason,
    )
    await ctx.audit(
        "student.blocked" if blocked else "student.unblocked",
        entity_type="profile",
        entity_id=student_id,
    )
    # Best effort: also stop sign-ins and token refreshes at Supabase. Access
    # has already ended, because the API checks the status on every request.
    try:
        await request.app.state.auth_admin.set_banned(student_id, blocked)
    except AuthAdminError:
        request.app.state.logger.warning(
            "ban_sync_failed", extra={"event": "ban_sync_failed", "user_id": str(student_id)}
        )
    return await get_student(student_id, ctx)


@router.post(
    "/students/{student_id}/block",
    response_model=StudentDetail,
    responses=error_responses(401, 403, 404, 422),
    summary="Block a student. Takes effect on their very next request.",
)
async def block_student(
    student_id: UUID, body: BlockStudent, request: Request, ctx: AdminDep
) -> StudentDetail:
    return await _set_blocked(request, ctx, student_id, True, body.reason)


@router.post(
    "/students/{student_id}/unblock",
    response_model=StudentDetail,
    responses=error_responses(401, 403, 404, 422),
    summary="Unblock a student",
)
async def unblock_student(student_id: UUID, request: Request, ctx: AdminDep) -> StudentDetail:
    return await _set_blocked(request, ctx, student_id, False, None)


@router.delete(
    "/students/{student_id}/devices",
    status_code=204,
    responses=error_responses(401, 403, 404, 422),
    summary="Forget all of a student's devices so they can register again",
)
async def reset_devices(student_id: UUID, ctx: AdminDep) -> Response:
    await _student_or_404(ctx, student_id)
    await ctx.db.execute("delete from app.user_devices where user_id = $1", student_id)
    await ctx.audit("student.devices_reset", entity_type="profile", entity_id=student_id)
    return Response(status_code=204)
