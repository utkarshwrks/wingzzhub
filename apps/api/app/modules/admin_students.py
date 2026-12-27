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
from app.core.errors import (
    bad_request,
    conflict,
    error_responses,
    not_found,
    rate_limited,
    unavailable,
)
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel
from app.integrations.storage import sweep_stale_uploads
from app.integrations.supabase_admin import AuthAdminError
from app.modules.admin_fees import (
    CourseFee,
    ExpiringAccess,
    PendingDue,
    like_pattern,
)
from app.modules.referrals import ReferralInfo, apply_discount, referral_info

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


class EnrollmentEdit(RequestModel):
    """One course of a student. Only the fields that are sent change."""

    course_id: UUID
    fee_amount: Money | None = None
    access_until: date | None = None
    next_due_on: date | None = None
    # 'cancelled' removes the course. The row and its payments are kept.
    status: Literal["active", "paused", "cancelled"] | None = None


class UpdateStudent(RequestModel):
    full_name: str | None = Field(default=None, min_length=1, max_length=120)
    phone: str | None = Field(default=None, min_length=7, max_length=20, pattern=r"^[0-9+ -]+$")
    enrollments: list[EnrollmentEdit] | None = Field(default=None, max_length=20)

    @field_validator("enrollments")
    @classmethod
    def _unique_courses(cls, value: list[EnrollmentEdit] | None) -> list[EnrollmentEdit] | None:
        if value is not None and len({e.course_id for e in value}) != len(value):
            raise ValueError("each course can be listed only once")
        return value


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
    # Null until the student has signed in for the first time.
    last_sign_in_at: datetime | None
    total_fee: Decimal
    total_paid: Decimal
    total_due: Decimal


class StudentDetail(StudentSummary):
    enrollments: list[StudentEnrollment]
    # The referral code the student signed up with, if any.
    referral: ReferralInfo | None = None


class StudentPage(ResponseModel):
    items: list[StudentSummary]
    page: PageMeta


class BlockStudent(RequestModel):
    reason: str | None = Field(default=None, max_length=500)


class PasswordReset(ResponseModel):
    id: UUID
    # Shown once. It is not stored anywhere and cannot be retrieved later.
    temporary_password: str


class StudentDevice(ResponseModel):
    id: UUID
    label: str
    is_current: bool
    first_seen_at: datetime
    last_seen_at: datetime


class GeneralUser(ResponseModel):
    id: UUID
    full_name: str
    email: str
    phone: str | None
    status: Literal["active", "blocked"]
    created_at: datetime
    # The referral code they signed up with. Its discount comes off the
    # largest course fee when they are enrolled.
    referral: ReferralInfo | None = None


class GeneralUserPage(ResponseModel):
    items: list[GeneralUser]
    page: PageMeta


# The dashboard looks one week ahead and shows short lists; the full lists
# are at /admin/fees/expiring and /admin/fees/top-dues.
OVERVIEW_EXPIRY_DAYS = 7
OVERVIEW_LIST_SIZE = 5


class Overview(ResponseModel):
    students: int
    students_blocked: int
    general_users: int
    staff: int
    fees_total: Decimal
    fees_collected: Decimal
    fees_pending: Decimal
    # Resumes and LinkedIn links waiting for a first look ("pending reviews").
    submissions_pending: int
    submissions_in_review: int
    security_flags_open: int
    access_expiring_days: int
    access_expiring_count: int
    access_expiring: list[ExpiringAccess]
    top_pending_dues: list[PendingDue]
    course_fees: list[CourseFee]


_SUMMARY_SQL = """
    select p.id, p.full_name, p.email, p.phone, p.status, p.must_change_password, p.created_at,
           (select max(a.at) from app.audit_log a
            where a.actor_id = p.id and a.action = 'auth.sign_in') as last_sign_in_at,
           f.total_fee, f.total_paid, f.total_due
    from app.profiles p
    join app.student_fee_summary f on f.user_id = p.id
"""


def limit_account_creation(request: Request, ctx: Ctx) -> None:
    """Creating logins is a sensitive action: a few per minute per admin.

    Shared by student and team creation. A stolen admin session cannot mass-
    produce accounts, and a retry of a request that already succeeded (same
    Idempotency-Key) is answered before this and does not count.
    """
    allowed, retry_after = request.app.state.sensitive_limiter.hit(
        f"create_account:{ctx.principal.user_id}"
    )
    if not allowed:
        raise rate_limited(retry_after)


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
async def overview(request: Request, ctx: AdminDep) -> Overview:
    # The dashboard is opened by an admin many times a day, which makes it the
    # clock for housekeeping: abandoned uploads are swept from here, at most
    # once every ten minutes per API process (see sweep_stale_uploads).
    await sweep_stale_uploads(request.app.state.upload_sweeper, ctx.db, request.app.state.storage)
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
          (select count(*) from app.submissions where status = 'in_review')
            as submissions_in_review,
          (select count(*) from app.security_flags where resolved_at is null)
            as security_flags_open,
          -- The three lists come in the same statement: each statement is a
          -- round trip to the database. Money is passed as text so that no
          -- digit is lost on the way.
          (select coalesce(jsonb_agg(jsonb_build_object(
                    'enrollment_id', t.enrollment_id, 'student_id', t.user_id,
                    'full_name', t.full_name, 'email', t.email, 'phone', t.phone,
                    'course_id', t.course_id, 'course_title', t.course_title,
                    'access_until', t.access_until, 'days_left', t.days_left)
                  order by t.ordinality), '[]'::jsonb)
           from app.access_expiring($1) with ordinality t) as access_expiring,
          (select coalesce(jsonb_agg(jsonb_build_object(
                    'student_id', t.user_id, 'full_name', t.full_name, 'email', t.email,
                    'phone', t.phone, 'total_fee', t.total_fee::text,
                    'total_paid', t.total_paid::text, 'total_due', t.total_due::text,
                    'next_due_on', t.next_due_on)
                  order by t.ordinality), '[]'::jsonb)
           from app.top_pending_dues($2) with ordinality t) as top_pending_dues,
          (select coalesce(jsonb_agg(jsonb_build_object(
                    'course_id', t.course_id, 'course_title', t.course_title,
                    'enrollments', t.enrollments, 'fee_total', t.fee_total::text,
                    'paid_total', t.paid_total::text, 'due_total', t.due_total::text)
                  order by t.ordinality), '[]'::jsonb)
           from app.course_fee_report() with ordinality t) as course_fees
        """,
        OVERVIEW_EXPIRY_DAYS,
        OVERVIEW_LIST_SIZE,
    )
    assert row is not None
    numbers = dict(row)
    expiring = [ExpiringAccess(**e) for e in numbers.pop("access_expiring")]
    return Overview(
        **numbers,
        access_expiring_days=OVERVIEW_EXPIRY_DAYS,
        access_expiring_count=len(expiring),
        access_expiring=expiring[:OVERVIEW_LIST_SIZE],
    )


@router.post(
    "/students",
    response_model=StudentCreated,
    status_code=201,
    responses=error_responses(400, 401, 403, 409, 422, 429, 503),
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
    limit_account_creation(request, ctx)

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


_LIST_FILTER = """
    where p.role = 'student'
      and ($1::text is null
           or p.full_name ilike $1 or p.email ilike $1 or coalesce(p.phone, '') ilike $1)
      and ($2::app.account_status is null or p.status = $2::app.account_status)
      and ($3::uuid is null or exists (
            select 1 from app.enrollments e
            where e.user_id = p.id and e.course_id = $3 and e.status <> 'cancelled'))
      and ($4::text is null
           or ($4 = 'due' and f.total_due > 0)
           or ($4 = 'cleared' and f.total_fee > 0 and f.total_due = 0)
           or ($4 = 'no_fee' and f.total_fee = 0))
      and ($5::boolean is null or $5::boolean = exists (
            select 1 from app.audit_log a
            where a.actor_id = p.id and a.action = 'auth.sign_in'))
      and ($6::integer is null or exists (
            select 1 from app.enrollments e
            where e.user_id = p.id and e.status = 'active'
              and e.access_until between app.today() and app.today() + $6::integer))
"""

_LIST_COUNT = (
    "select count(*) from app.profiles p join app.student_fee_summary f on f.user_id = p.id"
)

StudentSort = Literal["newest", "oldest", "name", "due"]

# Fixed fragments chosen by name; nothing from the request is put into SQL text.
_LIST_ORDER: dict[str, str] = {
    "newest": " order by p.created_at desc, p.id",
    "oldest": " order by p.created_at, p.id",
    "name": " order by lower(p.full_name), p.id",
    "due": " order by f.total_due desc, lower(p.full_name), p.id",
}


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
    course_id: Annotated[UUID | None, Query(description="Enrolled in this course")] = None,
    fee_state: Annotated[Literal["due", "cleared", "no_fee"] | None, Query()] = None,
    signed_in: Annotated[
        bool | None, Query(description="false: has not signed in yet; true: has signed in")
    ] = None,
    expiring_within_days: Annotated[
        int | None, Query(ge=0, le=365, description="Course access ends within this many days")
    ] = None,
    sort: Annotated[StudentSort, Query()] = "newest",
) -> StudentPage:
    args = (like_pattern(q), status, course_id, fee_state, signed_in, expiring_within_days)
    rows = await ctx.db.fetch(
        _SUMMARY_SQL + _LIST_FILTER + _LIST_ORDER[sort] + " limit $7 offset $8",
        *args,
        limit,
        offset,
    )
    total: int = await ctx.db.fetchval(
        _LIST_COUNT + _LIST_FILTER,
        *args,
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
    return await _detail(ctx, await _student_or_404(ctx, student_id))


async def _detail(ctx: Ctx, row: asyncpg.Record) -> StudentDetail:
    student_id: UUID = row["id"]
    enrollments = await ctx.db.fetch(
        """
        select e.id, e.course_id, c.title as course_title, e.status, e.fee_amount,
               s.paid_amount, s.due_amount, e.starts_on, e.access_until, e.next_due_on,
               app.referral_of(e.user_id) as referral
        from app.enrollments e
        join app.courses c on c.id = e.course_id
        join app.enrollment_fee_summary s on s.enrollment_id = e.id
        where e.user_id = $1
        order by c.sort_order, c.title
        """,
        student_id,
    )
    data: dict[str, Any] = dict(row)
    # A student always has an enrolment, so the claim rides along with them.
    referral = referral_info(enrollments[0]["referral"]) if enrollments else None
    return StudentDetail(
        **data,
        enrollments=[
            StudentEnrollment(**{k: v for k, v in dict(e).items() if k != "referral"})
            for e in enrollments
        ],
        referral=referral,
    )


@router.get(
    "/users",
    response_model=GeneralUserPage,
    responses=error_responses(401, 403, 422),
    summary="General users (signed up, not enrolled), to upgrade one to a student",
)
async def list_general_users(
    ctx: AdminDep,
    limit: LimitParam = 25,
    offset: OffsetParam = 0,
    q: Annotated[
        str | None, Query(min_length=1, max_length=80, description="Name, email or phone")
    ] = None,
) -> GeneralUserPage:
    where = """
        from app.profiles p
        where p.role = 'user'
          and ($1::text is null
               or p.full_name ilike $1 or p.email ilike $1 or coalesce(p.phone, '') ilike $1)
    """
    pattern = like_pattern(q)
    rows = await ctx.db.fetch(
        "select p.id, p.full_name, p.email, p.phone, p.status, p.created_at,"
        " app.referral_of(p.id) as referral"
        + where
        + " order by p.created_at desc, p.id limit $2 offset $3",
        pattern,
        limit,
        offset,
    )
    total: int = await ctx.db.fetchval("select count(*)" + where, pattern)
    return GeneralUserPage(
        items=[GeneralUser(**{**dict(r), "referral": referral_info(r["referral"])}) for r in rows],
        page=PageMeta(total=total, limit=limit, offset=offset),
    )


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
    # The database promotes a general user to a student when the first
    # enrolment is inserted (trigger enrollments_promote_user).
    await _insert_enrollments(ctx, user_id, body.enrollments)
    await ctx.audit(
        "student.enrolled",
        entity_type="profile",
        entity_id=user_id,
        details={"courses": [str(e.course_id) for e in body.enrollments]},
    )
    # A referral code claimed at sign-up: its discount comes off the largest fee.
    await apply_discount(ctx, user_id)
    return await get_student(user_id, ctx)


async def _set_blocked(
    request: Request, ctx: Ctx, student_id: UUID, blocked: bool, reason: str | None
) -> StudentDetail:
    """Blocks or unblocks any account: a student, a general user, a trainer, an admin.

    The path says "students" because that is where the button is, but a person
    who must lose access is not always a student (a trainer who has left, a
    general user who misbehaves). Two things are refused: acting on your own
    account, and blocking the last active admin (the database enforces that
    one for every path: WZ202).
    """
    if student_id == ctx.principal.user_id:
        raise conflict("cannot_change_self", "You cannot block or unblock your own account.")
    role = await ctx.db.fetchval(
        "select role::text from app.profiles where id = $1 for update", student_id
    )
    if role is None:
        raise not_found("Account not found.")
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
    subject = "student" if role == "student" else "account"
    await ctx.audit(
        f"{subject}.blocked" if blocked else f"{subject}.unblocked",
        entity_type="profile",
        entity_id=student_id,
        details={"role": role},
    )
    # Best effort: also stop sign-ins and token refreshes at Supabase. Access
    # has already ended, because the API checks the status on every request.
    try:
        await request.app.state.auth_admin.set_banned(student_id, blocked)
    except AuthAdminError:
        request.app.state.logger.warning(
            "ban_sync_failed", extra={"event": "ban_sync_failed", "user_id": str(student_id)}
        )
    row = await ctx.db.fetchrow(_SUMMARY_SQL + " where p.id = $1", student_id)
    assert row is not None
    return await _detail(ctx, row)


@router.post(
    "/students/{student_id}/block",
    response_model=StudentDetail,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Block an account (any role but your own). Takes effect on their very next request.",
)
async def block_student(
    student_id: UUID, body: BlockStudent, request: Request, ctx: AdminDep
) -> StudentDetail:
    return await _set_blocked(request, ctx, student_id, True, body.reason)


@router.post(
    "/students/{student_id}/unblock",
    response_model=StudentDetail,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Unblock an account (any role but your own)",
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


@router.patch(
    "/students/{student_id}",
    response_model=StudentDetail,
    responses=error_responses(400, 401, 403, 404, 422),
    summary="Edit a student's details and courses in one step",
)
async def update_student(student_id: UUID, body: UpdateStudent, ctx: AdminDep) -> StudentDetail:
    """Everything in the request is saved together or not at all.

    Each entry of `enrollments` names a course. A course the student does not
    have yet is added; one they have is changed, and only in the fields sent.
    Courses that are not listed are left alone. To remove a course send
    `status: "cancelled"`: the enrolment and its payments are kept.
    """
    await _student_or_404(ctx, student_id)
    sent = body.model_fields_set
    changed: list[str] = []

    if "full_name" in sent and body.full_name is not None:
        changed.append("full_name")
    if "phone" in sent:
        changed.append("phone")
    if changed:
        await ctx.db.execute(
            """
            update app.profiles
            set full_name = case when $2::boolean then $3::text else full_name end,
                phone = case when $4::boolean then $5::text else phone end
            where id = $1
            """,
            student_id,
            "full_name" in changed,
            body.full_name,
            "phone" in changed,
            body.phone,
        )

    courses: dict[str, list[str]] = {}
    for item in body.enrollments or []:
        fields = sorted(item.model_fields_set - {"course_id"})
        courses[str(item.course_id)] = fields
        exists = await ctx.db.fetchval(
            "select 1 from app.enrollments where user_id = $1 and course_id = $2 for update",
            student_id,
            item.course_id,
        )
        if not exists:
            if item.status == "cancelled":
                raise bad_request(
                    "not_enrolled_in_course", "The student is not enrolled in that course."
                )
            await _insert_enrollments(
                ctx,
                student_id,
                [
                    EnrollmentIn(
                        course_id=item.course_id,
                        fee_amount=item.fee_amount if item.fee_amount is not None else Decimal("0"),
                        access_until=item.access_until,
                        next_due_on=item.next_due_on,
                    )
                ],
            )
            if item.status == "paused":
                await ctx.db.execute(
                    "update app.enrollments set status = 'paused' "
                    "where user_id = $1 and course_id = $2",
                    student_id,
                    item.course_id,
                )
            continue
        try:
            await ctx.db.execute(
                """
                update app.enrollments
                set fee_amount = case when $3::boolean then $4::numeric else fee_amount end,
                    access_until = case when $5::boolean then $6::date else access_until end,
                    next_due_on = case when $7::boolean then $8::date else next_due_on end,
                    status = coalesce($9::app.enrollment_status, status)
                where user_id = $1 and course_id = $2
                """,
                student_id,
                item.course_id,
                "fee_amount" in fields and item.fee_amount is not None,
                item.fee_amount,
                "access_until" in fields,
                item.access_until,
                "next_due_on" in fields,
                item.next_due_on,
                item.status,
            )
        except asyncpg.CheckViolationError as exc:
            raise bad_request(
                "invalid_dates", "The access date cannot be before the course start date."
            ) from exc

    if changed or courses:
        # Field names and ids only: the values are personal data.
        await ctx.audit(
            "student.updated",
            entity_type="profile",
            entity_id=student_id,
            details={"fields": changed, "courses": courses},
        )
    if courses:
        # A claimed referral discount that is still unused (every fee was 0
        # until now) comes off as soon as a course has a fee.
        await apply_discount(ctx, student_id)
    return await get_student(student_id, ctx)


@router.post(
    "/students/{student_id}/reset-password",
    response_model=PasswordReset,
    responses=error_responses(401, 403, 404, 422, 429, 503),
    summary="Give a student a new temporary password",
)
async def reset_student_password(
    student_id: UUID, request: Request, ctx: AdminDep
) -> PasswordReset:
    """The new password is returned once and is not stored.

    The student must choose their own password at the next sign-in. Changing a
    password through Supabase Auth's admin API signs the account out everywhere,
    so the sessions that were open stop working.
    """
    allowed, retry_after = request.app.state.sensitive_limiter.hit(
        f"reset-password:{ctx.principal.user_id}"
    )
    if not allowed:
        raise rate_limited(retry_after)
    await _student_or_404(ctx, student_id)
    await ctx.db.execute(
        "update app.profiles set must_change_password = true where id = $1", student_id
    )
    await ctx.audit("student.password_reset", entity_type="profile", entity_id=student_id)
    password = generate_password()
    try:
        # Last, so a failure here undoes the steps above and nothing is half done.
        await request.app.state.auth_admin.set_password(student_id, password)
    except AuthAdminError as exc:
        raise unavailable("auth_unavailable", "Could not reset the password. Try again.") from exc
    return PasswordReset(id=student_id, temporary_password=password)


@router.get(
    "/students/{student_id}/devices",
    response_model=list[StudentDevice],
    responses=error_responses(401, 403, 404, 422),
    summary="A student's registered devices",
)
async def list_student_devices(student_id: UUID, ctx: AdminDep) -> list[StudentDevice]:
    await _student_or_404(ctx, student_id)
    rows = await ctx.db.fetch(
        """
        select id, label, is_current, first_seen_at, last_seen_at
        from app.user_devices
        where user_id = $1
        order by is_current desc, last_seen_at desc
        """,
        student_id,
    )
    return [StudentDevice(**dict(r)) for r in rows]


@router.delete(
    "/students/{student_id}/devices/{device_id}",
    status_code=204,
    responses=error_responses(401, 403, 404, 422),
    summary="Forget one of a student's devices",
)
async def remove_student_device(student_id: UUID, device_id: UUID, ctx: AdminDep) -> Response:
    deleted = await ctx.db.execute(
        "delete from app.user_devices where id = $1 and user_id = $2", device_id, student_id
    )
    if deleted != "DELETE 1":
        raise not_found("Device not found.")
    await ctx.audit(
        "student.device_removed",
        entity_type="profile",
        entity_id=student_id,
        details={"device_id": str(device_id)},
    )
    return Response(status_code=204)
