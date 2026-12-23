"""Moving the old app's data into the new schema: checks and mapping, no database.

`scripts.migrate_old_data` reads the old tables into plain dictionaries, calls
`build_plan`, and writes what the plan holds. Everything that decides whether
an old row can be moved, and what it becomes, is in this file so it can be
tested without a database.

Rules:

- Nothing is invented and nothing is dropped quietly. A row that cannot be
  moved becomes a `Problem` with severity "rejected" and a reason; a row that
  is moved but deserves a look gets a "warning".
- Problems carry the old row's id and a reason code. Never a name, an email,
  a phone number or any other content of the row.
- Old passwords are not read at all.

The old schema is described in docs/OLD_APP_OVERVIEW.md, section 7. Each
`plan_*` function below names the old columns it reads.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import re
import secrets
from collections import Counter
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from typing import Any, Literal, Protocol
from uuid import UUID

Severity = Literal["rejected", "warning"]
Row = Mapping[str, Any]

ENTITIES = (
    "student",
    "enrollment",
    "payment",
    "content",
    "library_item",
    "quiz",
    "quiz_question",
    "quiz_attempt",
    "submission",
)

# Old tables and the columns the migration cannot do without. A table marked
# optional may be missing from the dump.
REQUIRED_COLUMNS: dict[str, tuple[str, ...]] = {
    "students": ("id", "full_name", "email", "status"),
    "enrollments": ("student_id", "course", "fee"),
    "payments": ("id", "student_id", "amount", "mode", "paid_on"),
    "content": ("id", "page_path", "level", "title"),
    "quizzes": ("id", "title", "course", "starts_at", "ends_at", "duration_minutes"),
    "quiz_questions": ("id", "quiz_id", "position", "question", "options", "correct_index"),
    "quiz_attempts": ("id", "quiz_id", "student_id", "started_at"),
    "submissions": ("id", "student_id", "kind", "status"),
}
OPTIONAL_TABLES: dict[str, tuple[str, ...]] = {
    "admins": ("user_id",),
    "library_items": ("id", "kind", "title", "url"),
}

OLD_CONTENT_BUCKET = "content-files"
OLD_RESUME_BUCKET = "resumes"
# Where a migrated resume is expected in the new bucket. The bytes are copied
# by a separate step (docs/MIGRATING_OLD_DATA.md); the key holds no name.
RESUME_KEY_PREFIX = "migrated/resumes"

EARLIEST_DATE = dt.date(2000, 1, 1)
MAX_AMOUNT = Decimal("9999999999.99")

LEVELS = {"basic", "intermediate", "advanced"}
PAYMENT_MODES = {
    "cash": "cash",
    "upi": "upi",
    "bank transfer": "bank_transfer",
    "bank_transfer": "bank_transfer",
    "card": "card",
    "other": "other",
}
LIBRARY_KINDS = {"newsletter", "article", "youtube", "novel"}
STUDENT_STATUSES = {"active", "blocked", "expired"}
SUBMISSION_STATUSES = {"pending", "reviewed"}
RESUME_TYPES = {
    "pdf": "application/pdf",
    "doc": "application/msword",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
}

_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_LINKEDIN = re.compile(r"^https://([a-z0-9-]+\.)*linkedin\.com/", re.IGNORECASE)
_HTTPS = re.compile(r"^https://", re.IGNORECASE)


@dataclass(frozen=True)
class Problem:
    entity: str
    old_id: str
    severity: Severity
    reason: str
    detail: str = ""

    def as_json(self) -> dict[str, str]:
        return {
            "entity": self.entity,
            "old_id": self.old_id,
            "severity": self.severity,
            "reason": self.reason,
            "detail": self.detail,
        }


@dataclass(frozen=True)
class FileCopy:
    """One file in the old Supabase Storage that still has to be copied."""

    bucket: str
    path: str
    file_name: str | None
    entity: str
    old_id: str
    # For a resume: where the new row already points. For a lesson file: None,
    # the file is attached to the lesson through the content manager.
    new_storage_key: str | None

    def as_json(self) -> dict[str, str | None]:
        return {
            "old_bucket": self.bucket,
            "old_path": self.path,
            "file_name": self.file_name,
            "belongs_to": self.entity,
            "old_id": self.old_id,
            "new_storage_key": self.new_storage_key,
        }


class Invalid(Exception):
    """A value of an old row cannot be used. `reason` is a short code."""

    def __init__(self, reason: str, detail: str = "") -> None:
        super().__init__(reason)
        self.reason = reason
        self.detail = detail


# ---------------------------------------------------------------------------
# Reading values
# ---------------------------------------------------------------------------


def key_of(value: Any) -> str:
    """An old id as text. Empty when there is none."""
    return "" if value is None else str(value).strip()


def text_of(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def date_of(value: Any, column: str) -> dt.date | None:
    """A calendar date, from a date or ISO text. Empty is None."""
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    if isinstance(value, dt.datetime):
        return value.date()
    if isinstance(value, dt.date):
        return value
    try:
        return dt.date.fromisoformat(str(value).strip()[:10])
    except ValueError:
        raise Invalid("bad_date", column) from None


def timestamp_of(value: Any, column: str) -> dt.datetime | None:
    """A moment in time. Text without a zone is taken as UTC, as Postgres prints it."""
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    if isinstance(value, dt.datetime):
        moment = value
    else:
        try:
            moment = dt.datetime.fromisoformat(str(value).strip().replace("Z", "+00:00"))
        except ValueError:
            raise Invalid("bad_date", column) from None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=dt.UTC)
    if moment.date() < EARLIEST_DATE:
        raise Invalid("bad_date", column)
    return moment


def amount_of(value: Any, column: str) -> Decimal:
    """Rupees with at most two decimals. Anything else is refused, not rounded."""
    if value is None or isinstance(value, bool):
        raise Invalid("bad_amount", column)
    try:
        amount = Decimal(str(value).strip())
    except (InvalidOperation, ValueError):
        raise Invalid("bad_amount", column) from None
    if not amount.is_finite() or amount != amount.quantize(Decimal("0.01")):
        raise Invalid("bad_amount", column)
    if abs(amount) > MAX_AMOUNT:
        raise Invalid("bad_amount", column)
    return amount.quantize(Decimal("0.01"))


def integer_of(value: Any, column: str, *, reason: str = "bad_number") -> int | None:
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    if isinstance(value, bool):
        raise Invalid(reason, column)
    try:
        number = Decimal(str(value).strip())
    except (InvalidOperation, ValueError):
        raise Invalid(reason, column) from None
    if not number.is_finite() or number != number.to_integral_value():
        raise Invalid(reason, column)
    return int(number)


def flag_of(value: Any, *, default: bool) -> bool:
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in {"true", "t", "1", "yes"}


def bounded(value: Any, column: str, *, low: int, high: int, reason: str) -> str:
    text = text_of(value) or ""
    if not low <= len(text) <= high:
        raise Invalid(reason, column)
    return text


def fingerprint(*values: Any) -> str:
    """A hash of the values a row was migrated with, to notice later changes
    in the source. It is stored instead of the values themselves."""
    return hashlib.sha256(json.dumps(values, default=str, sort_keys=True).encode()).hexdigest()


# ---------------------------------------------------------------------------
# What the destination already has
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class DestinationProfile:
    email: str
    role: str


@dataclass
class Destination:
    courses: dict[str, UUID]  # slug -> id
    course_titles: dict[str, str]  # lower-cased title -> slug
    modules: dict[tuple[str, str], UUID]  # (course slug, module slug) -> id
    profiles: dict[UUID, DestinationProfile]
    # Accounts whose email address Supabase Auth has confirmed. Only these may
    # be matched to an old student by email (see email_matches).
    confirmed: frozenset[UUID] = frozenset()

    def course_slug(self, label: Any) -> str | None:
        """The old app stored the course id (the slug); a title is accepted too."""
        text = text_of(label)
        if text is None:
            return None
        lowered = text.lower()
        if lowered in self.courses:
            return lowered
        return self.course_titles.get(lowered)


@dataclass
class Source:
    students: list[Row] = field(default_factory=list)
    admins: list[Row] = field(default_factory=list)
    enrollments: list[Row] = field(default_factory=list)
    payments: list[Row] = field(default_factory=list)
    content: list[Row] = field(default_factory=list)
    library_items: list[Row] = field(default_factory=list)
    quizzes: list[Row] = field(default_factory=list)
    quiz_questions: list[Row] = field(default_factory=list)
    quiz_attempts: list[Row] = field(default_factory=list)
    submissions: list[Row] = field(default_factory=list)

    def counts(self) -> dict[str, int]:
        return {
            "student": len(self.students),
            "enrollment": len(self.enrollments),
            "payment": len(self.payments),
            "content": len(self.content),
            "library_item": len(self.library_items),
            "quiz": len(self.quizzes),
            "quiz_question": len(self.quiz_questions),
            "quiz_attempt": len(self.quiz_attempts),
            "submission": len(self.submissions),
        }


# ---------------------------------------------------------------------------
# What will be written
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class StudentPlan:
    old_id: str
    new_id: UUID
    full_name: str
    phone: str | None
    blocked: bool
    expired: bool
    access_till: dt.date | None
    next_due_date: dt.date | None
    created_on: dt.date | None
    hash: str


@dataclass(frozen=True)
class EnrollmentPlan:
    old_id: str
    student: str
    course: str
    fee: Decimal
    status: str
    starts_on: dt.date
    access_until: dt.date | None
    next_due_on: dt.date | None
    hash: str


@dataclass(frozen=True)
class PaymentPlan:
    old_id: str
    student: str
    enrollment: str | None  # old key of the enrollment it was recorded for
    amount: Decimal
    mode: str
    paid_on: dt.date
    note: str | None
    hash: str


@dataclass(frozen=True)
class LessonPlan:
    old_id: str
    course: str
    module: str
    level: str
    title: str
    body: str
    sort_order: int
    published: bool
    link: str | None
    hash: str


@dataclass(frozen=True)
class LibraryPlan:
    old_id: str
    kind: str
    title: str
    url: str
    author: str | None
    description: str | None
    published: bool
    created_at: dt.datetime | None
    hash: str


@dataclass(frozen=True)
class QuizPlan:
    old_id: str
    course: str
    level: str | None
    title: str
    starts_at: dt.datetime
    ends_at: dt.datetime
    duration_minutes: int
    published: bool
    hash: str


@dataclass(frozen=True)
class QuestionPlan:
    old_id: str
    quiz: str
    position: int
    prompt: str
    options: tuple[str, ...]
    correct_index: int
    hash: str


@dataclass(frozen=True)
class AttemptPlan:
    old_id: str
    quiz: str
    student: str
    started_at: dt.datetime
    submitted_at: dt.datetime | None
    score: int | None
    total: int | None
    time_seconds: int | None
    hash: str


@dataclass(frozen=True)
class SubmissionPlan:
    old_id: str
    student: str
    kind: str
    storage_key: str | None
    original_name: str | None
    content_type: str | None
    url: str | None
    status: str
    feedback: str | None
    reviewed_at: dt.datetime | None
    created_at: dt.datetime | None
    hash: str


@dataclass
class Plan:
    source_counts: dict[str, int]
    students: list[StudentPlan] = field(default_factory=list)
    enrollments: list[EnrollmentPlan] = field(default_factory=list)
    payments: list[PaymentPlan] = field(default_factory=list)
    lessons: list[LessonPlan] = field(default_factory=list)
    library: list[LibraryPlan] = field(default_factory=list)
    quizzes: list[QuizPlan] = field(default_factory=list)
    questions: list[QuestionPlan] = field(default_factory=list)
    attempts: list[AttemptPlan] = field(default_factory=list)
    submissions: list[SubmissionPlan] = field(default_factory=list)
    files: list[FileCopy] = field(default_factory=list)
    problems: list[Problem] = field(default_factory=list)

    def reject(self, entity: str, old_id: str, reason: str, detail: str = "") -> None:
        self.problems.append(Problem(entity, old_id, "rejected", reason, detail))

    def warn(self, entity: str, old_id: str, reason: str, detail: str = "") -> None:
        self.problems.append(Problem(entity, old_id, "warning", reason, detail))


# ---------------------------------------------------------------------------
# Students (old: students.id, full_name, email, phone, status, access_till,
# next_due_date, created_at; admins.user_id)
# ---------------------------------------------------------------------------


def student_emails(source: Source) -> dict[str, str]:
    """Old student id -> lower-cased email, for students that have a usable,
    unique one and are not admins. Used to match sign-in accounts by email."""
    admins = {key_of(a.get("user_id")) for a in source.admins}
    emails = {key_of(s.get("id")): (text_of(s.get("email")) or "").lower() for s in source.students}
    seen = Counter(e for e in emails.values() if e)
    return {
        old_id: email
        for old_id, email in emails.items()
        if old_id and old_id not in admins and _EMAIL.match(email) and seen[email] == 1
    }


def plan_students(  # noqa: PLR0912 - one check per rule
    plan: Plan, source: Source, destination: Destination, auth_map: Mapping[str, UUID]
) -> None:
    admins = {key_of(a.get("user_id")) for a in source.admins}
    ids = Counter(key_of(s.get("id")) for s in source.students)
    emails = Counter(
        (text_of(s.get("email")) or "").lower() for s in source.students if text_of(s.get("email"))
    )
    phones = Counter(text_of(s.get("phone")) for s in source.students if text_of(s.get("phone")))
    targets = Counter(
        auth_map[key_of(s.get("id"))] for s in source.students if key_of(s.get("id")) in auth_map
    )
    for row in source.students:
        old_id = key_of(row.get("id"))
        try:
            if not old_id:
                raise Invalid("missing_id")
            if ids[old_id] > 1:
                raise Invalid("duplicate_id")
            if old_id in admins:
                # Staff accounts are created in the new app by an admin, on purpose.
                raise Invalid("is_admin_account")
            email = (text_of(row.get("email")) or "").lower()
            if not email:
                raise Invalid("missing_email")
            if not _EMAIL.match(email):
                raise Invalid("invalid_email")
            if emails[email] > 1:
                raise Invalid("duplicate_email")
            status = (text_of(row.get("status")) or "").lower()
            if status not in STUDENT_STATUSES:
                raise Invalid("unknown_status")
            full_name = bounded(
                row.get("full_name"), "full_name", low=0, high=120, reason="name_too_long"
            )
            access_till = date_of(row.get("access_till"), "access_till")
            next_due = date_of(row.get("next_due_date"), "next_due_date")
            for column, value in (("access_till", access_till), ("next_due_date", next_due)):
                if value is not None and value < EARLIEST_DATE:
                    raise Invalid("bad_date", column)
            created = timestamp_of(row.get("created_at"), "created_at")

            new_id = auth_map.get(old_id)
            if new_id is None:
                raise Invalid("no_auth_user")
            profile = destination.profiles.get(new_id)
            if profile is None:
                raise Invalid("auth_user_not_found")
            if profile.email != email:
                raise Invalid("auth_email_mismatch")
            if profile.role in {"admin", "trainer"}:
                raise Invalid("destination_is_staff")
            if targets[new_id] > 1:
                raise Invalid("auth_user_mapped_twice")
        except Invalid as problem:
            plan.reject("student", old_id, problem.reason, problem.detail)
            continue

        phone = text_of(row.get("phone"))
        if phone is not None and not 7 <= len(phone) <= 20:
            plan.warn("student", old_id, "phone_not_migrated", "length outside 7 to 20")
            phone = None
        elif phone is not None and phones[phone] > 1:
            plan.warn("student", old_id, "duplicate_phone")
        plan.students.append(
            StudentPlan(
                old_id=old_id,
                new_id=new_id,
                full_name=full_name,
                phone=phone,
                blocked=status == "blocked",
                expired=status == "expired",
                access_till=access_till,
                next_due_date=next_due,
                created_on=created.date() if created else None,
                hash=fingerprint(full_name, phone, status, access_till, next_due),
            )
        )


# ---------------------------------------------------------------------------
# Enrollments (old: enrollments.student_id, course, fee; dates from students)
# ---------------------------------------------------------------------------


def enrollment_key(student: Any, course: Any) -> str:
    return f"{key_of(student)}:{(text_of(course) or '').lower()}"


def plan_enrollments(plan: Plan, source: Source, destination: Destination, today: dt.date) -> None:
    students = {s.old_id: s for s in plan.students}
    known = {key_of(s.get("id")) for s in source.students}
    keys = Counter(enrollment_key(e.get("student_id"), e.get("course")) for e in source.enrollments)
    for row in source.enrollments:
        student_id = key_of(row.get("student_id"))
        old_id = enrollment_key(student_id, row.get("course"))
        try:
            if student_id not in known:
                raise Invalid("unknown_student")
            if keys[old_id] > 1:
                raise Invalid("duplicate_enrollment")
            course = destination.course_slug(row.get("course"))
            if course is None:
                raise Invalid("unknown_course")
            fee = amount_of(row.get("fee") if row.get("fee") is not None else 0, "fee")
            if fee < 0:
                raise Invalid("negative_fee")
            student = students.get(student_id)
            if student is None:
                raise Invalid("student_not_migrated")
        except Invalid as problem:
            plan.reject("enrollment", old_id, problem.reason, problem.detail)
            continue

        # The old app kept no start date. The day the student was created is
        # used, or the access end date if that is earlier (the new schema
        # requires access_until >= starts_on).
        starts_on = student.created_on or today
        if student.access_till is not None and student.access_till < starts_on:
            starts_on = student.access_till
        status = "active"
        if student.expired and student.access_till is None:
            # "Expired" with no date cannot be said with a date: paused keeps
            # the course closed, as it was, until an admin decides.
            status = "paused"
            plan.warn("enrollment", old_id, "expired_without_end_date", "migrated as paused")
        plan.enrollments.append(
            EnrollmentPlan(
                old_id=old_id,
                student=student_id,
                course=course,
                fee=fee,
                status=status,
                starts_on=starts_on,
                access_until=student.access_till,
                next_due_on=student.next_due_date,
                hash=fingerprint(course, fee, status, student.access_till, student.next_due_date),
            )
        )


# ---------------------------------------------------------------------------
# Payments (old: payments.id, student_id, amount, course, mode, paid_on, note)
# ---------------------------------------------------------------------------


def plan_payments(plan: Plan, source: Source, destination: Destination, today: dt.date) -> None:  # noqa: PLR0912 - one check per rule
    students = {s.old_id for s in plan.students}
    known = {key_of(s.get("id")) for s in source.students}
    enrollments = {e.old_id for e in plan.enrollments}
    ids = Counter(key_of(p.get("id")) for p in source.payments)
    for row in source.payments:
        old_id = key_of(row.get("id"))
        student_id = key_of(row.get("student_id"))
        try:
            if not old_id:
                raise Invalid("missing_id")
            if ids[old_id] > 1:
                raise Invalid("duplicate_id")
            if student_id not in known:
                raise Invalid("unknown_student")
            amount = amount_of(row.get("amount"), "amount")
            if amount <= 0:
                raise Invalid("non_positive_amount")
            paid_on = date_of(row.get("paid_on"), "paid_on")
            if paid_on is None:
                raise Invalid("missing_date", "paid_on")
            if paid_on < EARLIEST_DATE or paid_on > today:
                raise Invalid("bad_date", "paid_on")
            note = text_of(row.get("note"))
            old_mode = text_of(row.get("mode")) or ""
            mode = PAYMENT_MODES.get(old_mode.lower())
            unknown_mode = mode is None
            if mode is None:
                # The money is real whatever the label says. The old label is
                # kept in the note so nothing is lost.
                mode = "other"
                note = f"Mode in the old app: {old_mode or 'none'}." + (f" {note}" if note else "")
            if note is not None and len(note) > 500:
                raise Invalid("note_too_long")
            if student_id not in students:
                raise Invalid("student_not_migrated")
        except Invalid as problem:
            plan.reject("payment", old_id, problem.reason, problem.detail)
            continue

        enrollment: str | None = None
        label = text_of(row.get("course"))
        if label is not None:
            slug = destination.course_slug(label)
            candidate = enrollment_key(student_id, slug) if slug else None
            if candidate in enrollments:
                enrollment = candidate
            else:
                plan.warn(
                    "payment", old_id, "course_without_enrollment", "kept as a general payment"
                )
        if unknown_mode:
            plan.warn("payment", old_id, "mode_mapped_to_other")
        plan.payments.append(
            PaymentPlan(
                old_id=old_id,
                student=student_id,
                enrollment=enrollment,
                amount=amount,
                mode=mode,
                paid_on=paid_on,
                note=note,
                hash=fingerprint(student_id, enrollment, amount, mode, paid_on, note),
            )
        )


# ---------------------------------------------------------------------------
# Content (old: content.id, course, page_path, level, title, body, file_url,
# file_path, file_name, sort_order, published)
# ---------------------------------------------------------------------------


def plan_content(plan: Plan, source: Source, destination: Destination) -> None:
    ids = Counter(key_of(c.get("id")) for c in source.content)
    for row in source.content:
        old_id = key_of(row.get("id"))
        try:
            if not old_id:
                raise Invalid("missing_id")
            if ids[old_id] > 1:
                raise Invalid("duplicate_id")
            parts = [p for p in (text_of(row.get("page_path")) or "").lower().split("/") if p]
            if len(parts) != 2 or (parts[0], parts[1]) not in destination.modules:
                raise Invalid("unknown_topic")
            level = (text_of(row.get("level")) or "").lower()
            if level not in LEVELS:
                raise Invalid("unknown_level")
            title = bounded(row.get("title"), "title", low=1, high=200, reason="bad_title")
            body = "" if row.get("body") is None else str(row.get("body"))
            if len(body) > 100_000:
                raise Invalid("body_too_long")
            sort_order = integer_of(row.get("sort_order"), "sort_order") or 0
        except Invalid as problem:
            plan.reject("content", old_id, problem.reason, problem.detail)
            continue

        link = text_of(row.get("file_url"))
        if link is not None and not _HTTPS.match(link):
            # The new app only links to https pages. The lesson moves; the link is reported.
            plan.warn("content", old_id, "link_not_https", "the lesson was migrated without it")
            link = None
        declared = destination.course_slug(row.get("course"))
        if text_of(row.get("course")) is not None and declared != parts[0]:
            plan.warn("content", old_id, "course_differs_from_page_path", "page_path was used")
        file_path = text_of(row.get("file_path"))
        if file_path is not None:
            plan.files.append(
                FileCopy(
                    OLD_CONTENT_BUCKET,
                    file_path,
                    text_of(row.get("file_name")),
                    "content",
                    old_id,
                    None,
                )
            )
        published = flag_of(row.get("published"), default=False)
        plan.lessons.append(
            LessonPlan(
                old_id=old_id,
                course=parts[0],
                module=parts[1],
                level=level,
                title=title,
                body=body,
                sort_order=sort_order,
                published=published,
                link=link,
                hash=fingerprint(parts, level, title, body, sort_order, published, link),
            )
        )


# ---------------------------------------------------------------------------
# Library (old: library_items.id, kind, title, url, description, author,
# published, created_at)
# ---------------------------------------------------------------------------


def plan_library(plan: Plan, source: Source) -> None:
    ids = Counter(key_of(i.get("id")) for i in source.library_items)
    for row in source.library_items:
        old_id = key_of(row.get("id"))
        try:
            if not old_id:
                raise Invalid("missing_id")
            if ids[old_id] > 1:
                raise Invalid("duplicate_id")
            kind = (text_of(row.get("kind")) or "").lower()
            if kind not in LIBRARY_KINDS:
                raise Invalid("unknown_kind")
            title = bounded(row.get("title"), "title", low=1, high=200, reason="bad_title")
            url = text_of(row.get("url")) or ""
            if not _HTTPS.match(url):
                raise Invalid("link_not_https")
            author = text_of(row.get("author"))
            description = text_of(row.get("description"))
            if (author and len(author) > 120) or (description and len(description) > 1000):
                raise Invalid("text_too_long")
            created = timestamp_of(row.get("created_at"), "created_at")
        except Invalid as problem:
            plan.reject("library_item", old_id, problem.reason, problem.detail)
            continue
        published = flag_of(row.get("published"), default=True)
        plan.library.append(
            LibraryPlan(
                old_id,
                kind,
                title,
                url,
                author,
                description,
                published,
                created,
                fingerprint(kind, title, url, author, description, published),
            )
        )


# ---------------------------------------------------------------------------
# Quizzes (old: quizzes.id, title, course, level, starts_at, ends_at,
# duration_minutes, published; quiz_questions.id, quiz_id, position, question,
# options, correct_index; quiz_attempts.id, quiz_id, student_id, started_at,
# submitted_at, score, total, time_seconds)
# ---------------------------------------------------------------------------


def options_of(value: Any) -> tuple[str, ...]:
    """The answer options as text: 2 to 6 of them, each 1 to 500 characters."""
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            raise Invalid("bad_options") from None
    if not isinstance(value, list | tuple) or not 2 <= len(value) <= 6:
        raise Invalid("bad_options")
    options: list[str] = []
    for item in value:
        if not isinstance(item, str) or not 1 <= len(item.strip()) <= 500:
            raise Invalid("bad_options")
        options.append(item.strip())
    return tuple(options)


def plan_quizzes(plan: Plan, source: Source, destination: Destination) -> None:
    ids = Counter(key_of(q.get("id")) for q in source.quizzes)
    for row in source.quizzes:
        old_id = key_of(row.get("id"))
        try:
            if not old_id:
                raise Invalid("missing_id")
            if ids[old_id] > 1:
                raise Invalid("duplicate_id")
            course = destination.course_slug(row.get("course"))
            if course is None:
                raise Invalid("unknown_course")
            level = (text_of(row.get("level")) or "").lower() or None
            if level is not None and level not in LEVELS:
                raise Invalid("unknown_level")
            title = bounded(row.get("title"), "title", low=1, high=200, reason="bad_title")
            starts_at = timestamp_of(row.get("starts_at"), "starts_at")
            ends_at = timestamp_of(row.get("ends_at"), "ends_at")
            if starts_at is None or ends_at is None or ends_at <= starts_at:
                raise Invalid("bad_date", "ends_at must be after starts_at")
            minutes = integer_of(row.get("duration_minutes"), "duration_minutes")
            if minutes is None or not 1 <= minutes <= 180:
                raise Invalid("bad_duration")
        except Invalid as problem:
            plan.reject("quiz", old_id, problem.reason, problem.detail)
            continue
        published = flag_of(row.get("published"), default=False)
        plan.quizzes.append(
            QuizPlan(
                old_id,
                course,
                level,
                title,
                starts_at,
                ends_at,
                minutes,
                published,
                fingerprint(course, level, title, starts_at, ends_at, minutes, published),
            )
        )


def plan_quiz_questions(plan: Plan, source: Source) -> None:
    quizzes = {q.old_id for q in plan.quizzes}
    known = {key_of(q.get("id")) for q in source.quizzes}
    ids = Counter(key_of(q.get("id")) for q in source.quiz_questions)
    positions: set[tuple[str, int]] = set()
    incomplete: set[str] = set()
    ordered = sorted(
        source.quiz_questions, key=lambda q: (key_of(q.get("quiz_id")), key_of(q.get("id")))
    )
    for row in ordered:
        old_id = key_of(row.get("id"))
        quiz_id = key_of(row.get("quiz_id"))
        try:
            if not old_id:
                raise Invalid("missing_id")
            if ids[old_id] > 1:
                raise Invalid("duplicate_id")
            if quiz_id not in known:
                raise Invalid("unknown_quiz")
            if quiz_id not in quizzes:
                raise Invalid("quiz_not_migrated")
            position = integer_of(row.get("position"), "position")
            if position is None or position < 1:
                raise Invalid("bad_position")
            if (quiz_id, position) in positions:
                raise Invalid("duplicate_position")
            prompt = bounded(
                row.get("question"), "question", low=1, high=2000, reason="bad_question"
            )
            options = options_of(row.get("options"))
            correct = integer_of(row.get("correct_index"), "correct_index", reason="unknown_answer")
            if correct is None or not 0 <= correct < len(options):
                # The marked answer is not one of the options.
                raise Invalid("unknown_answer")
        except Invalid as problem:
            plan.reject("quiz_question", old_id, problem.reason, problem.detail)
            if quiz_id in quizzes:
                incomplete.add(quiz_id)
            continue
        positions.add((quiz_id, position))
        plan.questions.append(
            QuestionPlan(
                old_id,
                quiz_id,
                position,
                prompt,
                options,
                correct,
                fingerprint(quiz_id, position, prompt, options, correct),
            )
        )
    for quiz_id in sorted(incomplete):
        plan.warn("quiz", quiz_id, "has_rejected_questions", "scores were kept as recorded")


def plan_quiz_attempts(plan: Plan, source: Source) -> None:  # noqa: PLR0912 - one check per rule
    quizzes = {q.old_id for q in plan.quizzes}
    known = {key_of(q.get("id")) for q in source.quizzes}
    students = {s.old_id for s in plan.students}
    known_students = {key_of(s.get("id")) for s in source.students}
    ids = Counter(key_of(a.get("id")) for a in source.quiz_attempts)
    taken: set[tuple[str, str]] = set()
    for row in sorted(source.quiz_attempts, key=lambda a: key_of(a.get("id"))):
        old_id = key_of(row.get("id"))
        quiz_id = key_of(row.get("quiz_id"))
        student_id = key_of(row.get("student_id"))
        try:
            if not old_id:
                raise Invalid("missing_id")
            if ids[old_id] > 1:
                raise Invalid("duplicate_id")
            if quiz_id not in known:
                raise Invalid("unknown_quiz")
            if student_id not in known_students:
                raise Invalid("unknown_student")
            started = timestamp_of(row.get("started_at"), "started_at")
            if started is None:
                raise Invalid("bad_date", "started_at")
            submitted = timestamp_of(row.get("submitted_at"), "submitted_at")
            if submitted is not None and submitted < started:
                raise Invalid("bad_date", "submitted before it was started")
            score = integer_of(row.get("score"), "score", reason="bad_score")
            total = integer_of(row.get("total"), "total", reason="bad_score")
            seconds = integer_of(row.get("time_seconds"), "time_seconds", reason="bad_score")
            if submitted is not None and (score is None or total is None):
                raise Invalid("bad_score", "submitted without a score")
            if (score is not None and score < 0) or (total is not None and total < 0):
                raise Invalid("bad_score")
            if score is not None and total is not None and score > total:
                raise Invalid("bad_score", "score above total")
            if seconds is not None and seconds < 0:
                raise Invalid("bad_score", "time_seconds")
            if quiz_id not in quizzes:
                raise Invalid("quiz_not_migrated")
            if student_id not in students:
                raise Invalid("student_not_migrated")
            if (quiz_id, student_id) in taken:
                raise Invalid("duplicate_attempt")
        except Invalid as problem:
            plan.reject("quiz_attempt", old_id, problem.reason, problem.detail)
            continue
        taken.add((quiz_id, student_id))
        if submitted is None:
            plan.warn(
                "quiz_attempt", old_id, "not_submitted", "the new app closes it with no answers"
            )
        plan.attempts.append(
            AttemptPlan(
                old_id,
                quiz_id,
                student_id,
                started,
                submitted,
                score,
                total,
                seconds,
                fingerprint(quiz_id, student_id, started, submitted, score, total, seconds),
            )
        )


# ---------------------------------------------------------------------------
# Submissions (old: submissions.id, student_id, kind, file_path, file_name,
# url, status, feedback, reviewed_at, created_at)
# ---------------------------------------------------------------------------


def resume_key(new_user_id: UUID, old_id: str, file_name: str | None) -> tuple[str, str | None]:
    """The reserved key of a migrated resume, and its type from the file name."""
    extension = (file_name or "").rsplit(".", 1)[-1].lower() if "." in (file_name or "") else ""
    safe_id = re.sub(r"[^A-Za-z0-9-]", "-", old_id)[:80]
    if extension in RESUME_TYPES:
        return f"{RESUME_KEY_PREFIX}/{new_user_id}/{safe_id}.{extension}", RESUME_TYPES[extension]
    return f"{RESUME_KEY_PREFIX}/{new_user_id}/{safe_id}", None


def plan_submissions(plan: Plan, source: Source) -> None:  # noqa: PLR0912 - one check per rule
    students = {s.old_id: s for s in plan.students}
    known = {key_of(s.get("id")) for s in source.students}
    ids = Counter(key_of(s.get("id")) for s in source.submissions)
    for row in source.submissions:
        old_id = key_of(row.get("id"))
        student_id = key_of(row.get("student_id"))
        try:
            if not old_id:
                raise Invalid("missing_id")
            if ids[old_id] > 1:
                raise Invalid("duplicate_id")
            if student_id not in known:
                raise Invalid("unknown_student")
            kind = (text_of(row.get("kind")) or "").lower()
            if kind not in {"resume", "linkedin"}:
                raise Invalid("unknown_kind")
            status = (text_of(row.get("status")) or "").lower()
            if status not in SUBMISSION_STATUSES:
                raise Invalid("unknown_status")
            feedback = text_of(row.get("feedback"))
            if feedback is not None and len(feedback) > 10_000:
                raise Invalid("feedback_too_long")
            reviewed_at = timestamp_of(row.get("reviewed_at"), "reviewed_at")
            created_at = timestamp_of(row.get("created_at"), "created_at")
            file_path = text_of(row.get("file_path"))
            file_name = text_of(row.get("file_name"))
            url = text_of(row.get("url"))
            if kind == "resume":
                if file_path is None:
                    raise Invalid("missing_file")
                if file_name is not None and len(file_name) > 255:
                    raise Invalid("file_name_too_long")
                url = None
            else:
                if url is None or len(url) > 500 or not _LINKEDIN.match(url):
                    raise Invalid("bad_linkedin_url")
                file_path = file_name = None
            student = students.get(student_id)
            if student is None:
                raise Invalid("student_not_migrated")
        except Invalid as problem:
            plan.reject("submission", old_id, problem.reason, problem.detail)
            continue

        storage_key: str | None = None
        content_type: str | None = None
        if kind == "resume" and file_path is not None:
            storage_key, content_type = resume_key(student.new_id, old_id, file_name)
            plan.files.append(
                FileCopy(OLD_RESUME_BUCKET, file_path, file_name, "submission", old_id, storage_key)
            )
        if status != "reviewed":
            reviewed_at = None
        plan.submissions.append(
            SubmissionPlan(
                old_id,
                student_id,
                kind,
                storage_key,
                file_name,
                content_type,
                url,
                status,
                feedback,
                reviewed_at,
                created_at,
                fingerprint(student_id, kind, file_path, url, status, feedback, reviewed_at),
            )
        )


def build_plan(
    source: Source,
    destination: Destination,
    auth_map: Mapping[str, UUID],
    today: dt.date,
) -> Plan:
    """Check every old row and decide what it becomes. Pure: no database."""
    plan = Plan(source_counts=source.counts())
    plan_students(plan, source, destination, auth_map)
    plan_enrollments(plan, source, destination, today)
    plan_payments(plan, source, destination, today)
    plan_content(plan, source, destination)
    plan_library(plan, source)
    plan_quizzes(plan, source, destination)
    plan_quiz_questions(plan, source)
    plan_quiz_attempts(plan, source)
    plan_submissions(plan, source)
    return plan


def payment_totals(payments: Iterable[PaymentPlan]) -> dict[str, Decimal]:
    """Old student id -> sum of the payments that will be migrated."""
    totals: dict[str, Decimal] = {}
    for payment in payments:
        totals[payment.student] = totals.get(payment.student, Decimal("0.00")) + payment.amount
    return totals


# ---------------------------------------------------------------------------
# Sign-in accounts
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class EmailMatch:
    """An old student paired with an account of the new project that has the
    same email and that this script did not create. Somebody else chose that
    account's password, so a person approves each pairing before it is used."""

    old_id: str
    new_id: UUID
    confirmed: bool  # Supabase Auth has confirmed the account's email
    approved: bool  # listed in the --approve-matches file with this new id

    @property
    def usable(self) -> bool:
        return self.confirmed


def email_matches(
    source: Source,
    destination: Destination,
    resolved: Mapping[str, UUID],
    approved: Mapping[str, UUID],
) -> list[EmailMatch]:
    """For every old student not in `resolved`, the destination account with
    the same email, if there is one. Pure: no database.

    An account whose email was never confirmed proves nothing about who owns
    it (anybody can sign up with somebody else's address), so it is reported
    and never used.
    """
    by_email = {profile.email.lower(): new_id for new_id, profile in destination.profiles.items()}
    found = []
    for old_id, email in sorted(student_emails(source).items()):
        new_id = by_email.get(email)
        if old_id in resolved or new_id is None:
            continue
        found.append(
            EmailMatch(
                old_id=old_id,
                new_id=new_id,
                confirmed=new_id in destination.confirmed,
                approved=approved.get(old_id) == new_id,
            )
        )
    return found


class AuthCreator(Protocol):
    """The one Supabase Auth admin call this needs (app.integrations.supabase_admin).

    With `banned` the account must exist only as one that cannot sign in: if
    the ban cannot be applied the call raises and leaves no account behind.
    """

    async def create_user(
        self, email: str, password: str, full_name: str, *, banned: bool = False
    ) -> UUID: ...


@dataclass
class AuthCreation:
    dry_run: bool
    mapping: dict[str, str] = field(default_factory=dict)  # old id -> new auth user id
    created: int = 0
    created_banned: int = 0  # of `created`: blocked in the old app, so unable to sign in
    would_create: int = 0
    already_mapped: int = 0
    already_exists: list[str] = field(default_factory=list)  # old ids; match these by email
    failed: list[tuple[str, str]] = field(default_factory=list)  # (old id, error code)
    skipped: int = 0  # no usable unique email, or an admin: reported by the migration itself


async def create_auth_users(
    source: Source,
    client: AuthCreator | None,
    existing: Mapping[str, str],
    *,
    dry_run: bool = True,
) -> AuthCreation:
    """Create a sign-in account in the NEW project for every old student.

    Each account gets a long random password that is not kept anywhere: old
    passwords are never copied, and the student cannot sign in until an admin
    resets the password from the admin panel (or the student uses a reset
    link). The migration then marks the profile "must change password".

    A student who was blocked in the old app gets an account that is banned in
    Supabase Auth from the moment it exists, so it cannot sign in or use a
    reset link in the time before the migration marks the profile blocked.
    Unblocking the student in the admin panel lifts that ban as for anyone.

    `existing` is a map from an earlier run; students in it are left alone, so
    the step can be repeated. With `dry_run` (the default) nothing is called.
    """
    result = AuthCreation(dry_run=dry_run, mapping=dict(existing))
    emails = student_emails(source)
    names = {
        key_of(s.get("id")): (text_of(s.get("full_name")) or "")[:120] for s in source.students
    }
    blocked = {
        key_of(s.get("id"))
        for s in source.students
        # Anything that is not plainly allowed in is treated as blocked here;
        # the migration rejects an unknown status anyway.
        if (text_of(s.get("status")) or "").lower() not in STUDENT_STATUSES - {"blocked"}
    }
    result.skipped = len(source.students) - len(emails)
    for old_id, email in sorted(emails.items()):
        if old_id in result.mapping:
            result.already_mapped += 1
            continue
        if dry_run or client is None:
            result.would_create += 1
            continue
        try:
            new_id = await client.create_user(
                email, secrets.token_urlsafe(32), names[old_id], banned=old_id in blocked
            )
        except Exception as exc:
            # Any refusal is reported by its code, and the next student is tried.
            code = str(getattr(exc, "code", "")) or type(exc).__name__
            if code in {"email_exists", "user_already_exists"}:
                result.already_exists.append(old_id)
            else:
                result.failed.append((old_id, code))
            continue
        result.mapping[old_id] = str(new_id)
        result.created += 1
        result.created_banned += old_id in blocked
    return result
