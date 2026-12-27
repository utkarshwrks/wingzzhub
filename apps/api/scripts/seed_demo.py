"""Clear out test data and load the demo set, for development and staging only.

Usage (from apps/api):
    uv run python -m scripts.seed_demo lint                 # check content/demo, touch nothing
    uv run python -m scripts.seed_demo reset                # dry run: what would be deleted
    uv run python -m scripts.seed_demo reset --apply --yes-delete-test-data \
        --confirm-target <project ref>
    uv run python -m scripts.seed_demo seed                 # dry run: what would be loaded
    uv run python -m scripts.seed_demo seed --apply --confirm-target <project ref>

The demo set is read from content/demo/*.json (people, lessons, quizzes,
library, counselling). See docs/DEMO_DATA.md for what it contains.

reset
    Deletes everything that tests and try-outs left behind, in one
    transaction, and prints a count per table before and after. It keeps what
    the migrations seed (the five courses and their topics, feature access,
    settings, upload rules, extempore topics), the question bank (companies,
    rounds, questions with their review state), service keys, lessons that sit
    under the kept topics, and the two sign-ins named in .dev-accounts.json
    (the admin and the student; their passwords are not touched). All other
    accounts are removed from Supabase Auth as well: their auth.users rows are
    deleted with the same privileged connection, and the profile and every
    row that belongs to it go with them by cascade.
    Without --apply the same statements run and are rolled back, so the
    counts printed are exact and nothing changes.

seed
    Loads the demo set. Running it again refreshes it: every demo row has a
    fixed id, the demo students' fees, quiz attempts, lesson progress and
    sessions are rebuilt, and every date is moved to be relative to today.
    Accounts that do not exist yet are created through Supabase Auth with a
    random password, written only to apps/api/.dev-accounts.json (never
    printed). Existing accounts keep their password.

Safety: the same check as scripts.migrate, and stricter.

- It prints the target's host and project reference, never the password.
- The live project (PRODUCTION_SUPABASE_REF) is refused. There is no
  --production flag: demo data must never reach the live site. A target whose
  project cannot be told is refused for the same reason, and so is a run with
  ENVIRONMENT=production.
- Writing to a database that is not on this machine needs
  --confirm-target <ref>, exactly as printed; reset also needs
  --yes-delete-test-data.
- Accounts are created only in the Supabase project the database belongs to.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import random
import re
import secrets
import sys
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any, Protocol
from uuid import UUID, uuid5
from zoneinfo import ZoneInfo

import asyncpg
import httpx

from scripts.migrate import (
    Target,
    TargetRefusedError,
    check_target,
    is_live,
    load_env_file,
    read_api_target,
    read_target,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
CONTENT = REPO_ROOT / "content" / "demo"
ACCOUNTS_FILE = Path(__file__).resolve().parents[1] / ".dev-accounts.json"

INDIA = ZoneInfo("Asia/Kolkata")
# Every demo row gets its id from this namespace and a name, so that a second
# run finds the same rows instead of adding new ones.
NAMESPACE = UUID("6d3f0a52-7c1e-4b8a-9a55-3f2f0d1c7e10")

DEMO_EMAIL_DOMAIN = "@wingzhub.dev"
DEMO_PHONE = re.compile(r"^\+91 90000 0\d{4}$")
MEETING_URL = re.compile(
    r"^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+"
    r'(:[0-9]{1,5})?([/?#][^\s"<>\\]*)?$'
)

# What the migrations seed. Courses and topics outside this list are test data.
SEEDED_MODULES: dict[str, tuple[str, ...]] = {
    "spoken-english": ("tenses", "prepositions", "pronouns", "conjunctions", "modals"),
    "communication": ("extempore", "gd-topics", "gd-bank", "guidelines", "tips"),
    "verbal-ability": (
        "vocab",
        "para-jumbles",
        "para-summary",
        "reading-comprehension",
        "idioms",
        "spotting-errors",
    ),
    "campus-placement": (
        "questions",
        "preparation",
        "hr",
        "mr",
        "technical",
        "resume",
        "linkedin",
    ),
    "ielts-preparation": (
        "listening",
        "reading",
        "writing-task-1",
        "writing-task-2",
        "speaking",
        "vocabulary",
        "strategies",
    ),
}

# reset: emptied, in this order (rows that point at others go first; uploads
# after the two tables whose delete trigger writes to it).
EMPTIED_TABLES: tuple[str, ...] = (
    "game_round_items",
    "game_rounds",
    "mba_case_studies",
    "mba_presentation_topics",
    "mba_presentations",
    "movies",
    "notice_board_words",
    "notice_board_rc_sets",
    "notice_board_gd_topics",
    "notice_boards",
    "practice_attempts",
    "practice_answer_keys",
    "practice_questions",
    "practice_sets",
    "gd_topic_notes",
    "gd_topics",
    "words",
    "referral_redemptions",
    "referral_codes",
    "payments",
    "enrollments",
    "quiz_attempt_answers",
    "quiz_attempts",
    "quiz_answer_keys",
    "quiz_questions",
    "quizzes",
    "bookings",
    "trainer_availability_exceptions",
    "trainer_availability",
    "trainer_profiles",
    "asset_progress",
    "lesson_progress",
    "lesson_assets",
    "submissions",
    "uploads",
    "library_items",
    "ai_turns",
    "ai_sessions",
    "ai_usage",
    "ai_call_counts",
    "ai_provider_usage",
    "question_progress",
    "user_devices",
    "idempotency_keys",
    "email_outbox",
    "access_log",
    "security_flags",
    "audit_log",
)
# reset: kept whole.
KEPT_TABLES: tuple[str, ...] = (
    "feature_access",
    "feature_access_courses",
    "settings",
    "upload_rules",
    "extempore_topics",
    "companies",
    "company_rounds",
    "questions",
    "service_keys",
)
# reset: kept in part (the seeded courses and topics, lessons under them, the
# two sign-ins).
TRIMMED_TABLES: tuple[str, ...] = ("courses", "course_modules", "lessons", "profiles")

LEVELS = ("basic", "intermediate", "advanced")
PAYMENT_MODES = ("cash", "upi", "bank_transfer", "card", "other")
LIBRARY_KINDS = ("newsletter", "article", "youtube", "novel")
QUIZ_STATES = ("closed", "open", "scheduled", "draft")
BOOKING_STATES = ("upcoming", "completed", "cancelled_by_student", "cancelled_by_trainer")
# Days in a row, ending today, on which the showcase student opened a lesson;
# and the same for the next few students in the file (0: no run, just their
# weekly rhythm).
SHOWCASE_STREAK_DAYS = 12
STREAK_DAYS = (0, 9, 6, 5) + (0,) * 40
FILLER = re.compile(r"lorem ipsum|\btest ?\d|\bfoo\b|\btodo\b|\basdf", re.IGNORECASE)

# No look-alike characters, as in app.modules.admin_students.
_PASSWORD_ALPHABET = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # noqa: S105


class DemoRefusedError(Exception):
    """The run cannot go ahead. The message says why and is safe to print."""


def uid(kind: str, *parts: object) -> UUID:
    return uuid5(NAMESPACE, ":".join([kind, *(str(p) for p in parts)]))


# ---------------------------------------------------------------------------
# Content
# ---------------------------------------------------------------------------


@dataclass
class Content:
    people: dict[str, Any]
    lessons: list[dict[str, Any]]
    quizzes: list[dict[str, Any]]
    library: list[dict[str, Any]]
    counselling: dict[str, Any]

    @property
    def students(self) -> list[dict[str, Any]]:
        return list(self.people["students"])

    @property
    def trainers(self) -> list[dict[str, Any]]:
        return list(self.people["trainers"])

    @property
    def general_users(self) -> list[dict[str, Any]]:
        return list(self.people["general_users"])

    @property
    def showcase(self) -> str:
        return str(self.people["showcase_student_email"])

    def everyone(self) -> list[tuple[str, dict[str, Any]]]:
        return (
            [("trainer", p) for p in self.trainers]
            + [("student", p) for p in self.students]
            + [("user", p) for p in self.general_users]
        )

    def fee(self, enrollment: Mapping[str, Any]) -> Decimal:
        return Decimal(str(enrollment.get("fee", self.people["fees"][enrollment["course"]])))


def load_content(directory: Path = CONTENT) -> Content:
    def read(name: str) -> Any:
        try:
            return json.loads((directory / name).read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise DemoRefusedError(f"content/demo/{name} cannot be read: {exc}") from None

    quiz_files = sorted((directory / "quizzes").glob("*.json"))
    return Content(
        people=read("people.json"),
        lessons=list(read("lessons.json")["lessons"]),
        quizzes=[read(f"quizzes/{path.name}") for path in quiz_files],
        library=list(read("library.json")["items"]),
        counselling=read("counselling.json"),
    )


def _parse_time(text: str) -> time:
    hours, _, minutes = text.partition(":")
    return time(int(hours), int(minutes))


def slot_minutes_for(trainer: Mapping[str, Any], weekday: int, start: str) -> int | None:
    """Length of the slot that begins at `start` in the trainer's weekly hours,
    or None when no slot begins then."""
    begin = _parse_time(start)
    for window in trainer["availability"]:
        if window["weekday"] != weekday:
            continue
        first, last = _parse_time(window["start"]), _parse_time(window["end"])
        minutes = int(window["slot_minutes"])
        offset = (begin.hour - first.hour) * 60 + begin.minute - first.minute
        length = (last.hour - first.hour) * 60 + last.minute - first.minute
        if offset >= 0 and offset % minutes == 0 and offset + minutes <= length:
            return minutes
    return None


def _strings(value: Any) -> list[str]:
    if isinstance(value, str):
        return [value]
    if isinstance(value, Mapping):
        return [s for v in value.values() for s in _strings(v)]
    if isinstance(value, list):
        return [s for v in value for s in _strings(v)]
    return []


def lint_content(content: Content) -> list[str]:  # noqa: PLR0912 - one rule after another
    """Every problem in the demo files, as plain sentences. Empty when they are sound."""
    problems: list[str] = []
    say = problems.append

    # People: invented, and unmistakably so.
    emails: list[str] = []
    joined: dict[str, int] = {}
    for role, person in content.everyone():
        email = str(person.get("email", ""))
        emails.append(email)
        joined[email] = int(person.get("joined_days_ago", 0))
        if email != email.lower() or not email.endswith(DEMO_EMAIL_DOMAIN):
            say(f"{email}: demo emails are lower case and end in {DEMO_EMAIL_DOMAIN}")
        if not DEMO_PHONE.match(str(person.get("phone", ""))):
            say(f"{email}: the phone must be in the unused range +91 90000 0xxxx")
        if not 3 <= len(str(person.get("full_name", "")).strip()) <= 120:
            say(f"{email}: a full name is required")
        if joined[email] < 1:
            say(f"{email}: joined_days_ago must be at least 1")
        if role != "student" and ("enrollments" in person or "blocked" in person):
            say(f"{email}: only students have enrollments or a block")
    if len(set(emails)) != len(emails):
        say("people.json: an email appears twice")
    phones = [p["phone"] for _, p in content.everyone()]
    if len(set(phones)) != len(phones):
        say("people.json: a phone number appears twice")
    if content.showcase not in {s["email"] for s in content.students}:
        say("people.json: showcase_student_email is not one of the students")

    enrolled: dict[str, set[str]] = {}
    for student in content.students:
        email = student["email"]
        courses = [e["course"] for e in student.get("enrollments", [])]
        enrolled[email] = set(courses)
        if not 1 <= len(courses) <= 2 or len(set(courses)) != len(courses):
            say(f"{email}: a student is enrolled in one or two different courses")
        for enrollment in student.get("enrollments", []):
            course = enrollment["course"]
            if course not in SEEDED_MODULES:
                say(f"{email}: unknown course {course}")
                continue
            fee = content.fee(enrollment)
            paid = sum(Decimal(str(p["amount"])) for p in enrollment["payments"])
            if fee <= 0 or paid > fee:
                say(f"{email}, {course}: payments ({paid}) are more than the fee ({fee})")
            if joined[email] + int(enrollment["access_until_in_days"]) < 0:
                say(f"{email}, {course}: access ends before it starts")
            for payment in enrollment["payments"]:
                if payment["mode"] not in PAYMENT_MODES:
                    say(f"{email}, {course}: unknown payment mode {payment['mode']}")
                if not 0 <= int(payment["days_ago"]) <= joined[email]:
                    say(f"{email}, {course}: a payment is dated before joining or in the future")
                if Decimal(str(payment["amount"])) <= 0:
                    say(f"{email}, {course}: a payment must be more than zero")
        blocked = student.get("blocked")
        if blocked and not (
            0 <= int(blocked["days_ago"]) <= joined[email] and str(blocked["reason"]).strip()
        ):
            say(f"{email}: a block needs a reason and a day after joining")

    # Lessons.
    seen_lessons: set[tuple[str, str, str]] = set()
    for lesson in content.lessons:
        where = f"lesson '{lesson.get('title', '?')}'"
        course, module = lesson.get("course"), lesson.get("module")
        if module not in SEEDED_MODULES.get(str(course), ()):
            say(f"{where}: {course}/{module} is not a seeded topic")
        if lesson.get("level") not in LEVELS:
            say(f"{where}: level must be one of {', '.join(LEVELS)}")
        if not 1 <= len(str(lesson.get("title", "")).strip()) <= 200:
            say(f"{where}: the title must be 1 to 200 characters")
        if not 40 <= len(str(lesson.get("summary", "")).strip()) <= 1000:
            say(f"{where}: the summary must be 40 to 1000 characters")
        if len(str(lesson.get("notes", "")).strip()) < 100:
            say(f"{where}: the notes are too short to be useful")
        key = (str(course), str(module), str(lesson.get("title", "")).strip().lower())
        if key in seen_lessons:
            say(f"{where}: the title is used twice in the topic")
        seen_lessons.add(key)

    # Quizzes.
    slugs: list[str] = []
    for quiz in content.quizzes:
        slug = str(quiz.get("slug", "?"))
        slugs.append(slug)
        where = f"quiz {slug}"
        if quiz.get("course") not in SEEDED_MODULES:
            say(f"{where}: unknown course {quiz.get('course')}")
        if quiz.get("level") not in LEVELS:
            say(f"{where}: level must be one of {', '.join(LEVELS)}")
        if not 1 <= int(quiz.get("duration_minutes", 0)) <= 180:
            say(f"{where}: duration_minutes must be 1 to 180")
        state = quiz.get("state")
        opens, closes = int(quiz.get("opens_in_days", 0)), int(quiz.get("closes_in_days", 0))
        if state not in QUIZ_STATES or closes <= opens:
            say(f"{where}: state must be one of {', '.join(QUIZ_STATES)} and close after it opens")
        # A day of margin either side, so the state holds at any hour of the day.
        if (
            (state == "closed" and closes > -1)
            or (state == "open" and (opens > -1 or closes < 1))
            or (state in ("scheduled", "draft") and opens < 1)
        ):
            say(f"{where}: the dates do not match the state '{state}'")
        questions = quiz.get("questions", [])
        if not 8 <= len(questions) <= 10:
            say(f"{where}: a demo quiz has 8 to 10 questions")
        prompts: set[str] = set()
        for number, question in enumerate(questions, start=1):
            at = f"{where}, question {number}"
            prompt = str(question.get("prompt", "")).strip()
            options = question.get("options", [])
            if not 1 <= len(prompt) <= 2000:
                say(f"{at}: the prompt must be 1 to 2000 characters")
            if prompt in prompts:
                say(f"{at}: the same prompt appears twice")
            prompts.add(prompt)
            if not isinstance(options, list) or not 2 <= len(options) <= 6:
                say(f"{at}: 2 to 6 options are required")
                continue
            if any(not isinstance(o, str) or not 1 <= len(o.strip()) <= 500 for o in options):
                say(f"{at}: every option is text of 1 to 500 characters")
                continue
            if len({o.strip().lower() for o in options}) != len(options):
                say(f"{at}: two options are the same")
            if options.count(question.get("answer")) != 1:
                say(f"{at}: 'answer' must be exactly one of the options, word for word")
            if len(str(question.get("explanation") or "").strip()) < 15:
                say(f"{at}: an explanation is required")
        attempts = quiz.get("attempts", [])
        takers = [a["student"] for a in attempts]
        if len(set(takers)) != len(takers):
            say(f"{where}: a student has two attempts")
        if state in ("scheduled", "draft") and attempts:
            say(f"{where}: a quiz that has not opened cannot have attempts")
        if state == "closed" and not 6 <= len(attempts) <= 11:
            say(f"{where}: a closed demo quiz has 6 to 11 attempts")
        for attempt in attempts:
            who = attempt["student"]
            if quiz.get("course") not in enrolled.get(who, set()):
                say(f"{where}: {who} is not enrolled in {quiz.get('course')}")
            elif joined[who] <= -opens:
                say(f"{where}: {who} joined after the quiz opened")
            if not 0 <= int(attempt["correct"]) <= len(questions):
                say(f"{where}: {who} cannot have {attempt['correct']} right answers")
            if not 60 <= int(attempt["seconds"]) <= int(quiz.get("duration_minutes", 0)) * 60:
                say(f"{where}: {who}'s time does not fit the duration")
    if len(set(slugs)) != len(slugs):
        say("quizzes: a slug is used twice")

    # Library: links only.
    urls = [str(item.get("url", "")) for item in content.library]
    for item in content.library:
        where = f"library item '{item.get('title', '?')}'"
        if item.get("kind") not in LIBRARY_KINDS:
            say(f"{where}: kind must be one of {', '.join(LIBRARY_KINDS)}")
        if not MEETING_URL.match(str(item.get("url", ""))):
            say(f"{where}: the url must be a plain https address")
        if not 1 <= len(str(item.get("title", "")).strip()) <= 200:
            say(f"{where}: the title must be 1 to 200 characters")
        if not 20 <= len(str(item.get("description", "")).strip()) <= 1000:
            say(f"{where}: a description of 20 to 1000 characters is required")
    if len(set(urls)) != len(urls):
        say("library.json: a url appears twice")

    # Counselling.
    trainers = {t["email"]: t for t in content.counselling["trainers"]}
    if set(trainers) != {t["email"] for t in content.trainers}:
        say("counselling.json: the trainers must be the trainers of people.json")
    off_days: set[tuple[str, int]] = set()
    for email, trainer in trainers.items():
        url = str(trainer.get("meeting_url", ""))
        if not MEETING_URL.match(url) or len(url) > 500 or "placeholder" not in url:
            say(f"{email}: the meeting link must be an https placeholder address")
        if not 40 <= len(str(trainer.get("bio", "")).strip()) <= 1000:
            say(f"{email}: a bio of 40 to 1000 characters is required")
        windows: set[tuple[int, str]] = set()
        for window in trainer.get("availability", []):
            first, last = _parse_time(window["start"]), _parse_time(window["end"])
            minutes = int(window["slot_minutes"])
            length = (last.hour - first.hour) * 60 + last.minute - first.minute
            if not 1 <= window["weekday"] <= 7 or not 10 <= minutes <= 240 or length < minutes:
                say(f"{email}: an availability window is not valid")
            if (window["weekday"], window["start"]) in windows:
                say(f"{email}: two availability windows start at the same time")
            windows.add((window["weekday"], window["start"]))
        for exception in trainer.get("exceptions", []):
            if exception.get("kind") != "unavailable" or not 1 <= exception["weekday"] <= 7:
                say(f"{email}: a demo exception is a whole day off on a weekday")
            off_days.add((email, exception["weekday"]))
    blocked_students = {s["email"] for s in content.students if s.get("blocked")}
    idle = {s["email"] for s in content.students if s.get("never_signed_in")}
    active = {a["student"] for q in content.quizzes for a in q.get("attempts", [])} | {
        b.get("student") for b in content.counselling["bookings"]
    }
    for email in sorted(idle & active):
        say(f"{email}: marked never_signed_in, but has a quiz attempt or a session")
    taken: set[tuple[str, int, int, str]] = set()
    for number, booking in enumerate(content.counselling["bookings"], start=1):
        where = f"booking {number}"
        state, student, trainer_email = (
            booking.get("state"),
            booking.get("student"),
            booking.get("trainer"),
        )
        if state not in BOOKING_STATES:
            say(f"{where}: state must be one of {', '.join(BOOKING_STATES)}")
            continue
        if student not in enrolled or trainer_email not in trainers:
            say(f"{where}: the student or the trainer is not in people.json")
            continue
        weekday, start = int(booking["weekday"]), str(booking["start"])
        if slot_minutes_for(trainers[trainer_email], weekday, start) is None:
            say(f"{where}: {trainer_email} has no slot at {start} on weekday {weekday}")
        weeks = 0 if state == "upcoming" else int(booking.get("weeks_ago", 0))
        if state == "upcoming":
            if (trainer_email, weekday) in off_days:
                say(f"{where}: {trainer_email} is away on that weekday")
            if student in blocked_students:
                say(f"{where}: a blocked student has no upcoming session")
        elif not 1 <= weeks <= 4 or joined[student] < weeks * 7 + 5:
            say(f"{where}: weeks_ago must be 1 to 4 and after the student joined")
        if state.startswith("cancelled") and not str(booking.get("cancel_reason", "")).strip():
            say(f"{where}: a cancelled session needs a reason")
        if len(str(booking.get("topic", ""))) > 500:
            say(f"{where}: the topic must be 500 characters or fewer")
        if not state.startswith("cancelled"):
            for party in (str(student), str(trainer_email)):
                if (party, weeks, weekday, start) in taken:
                    say(f"{where}: {party} already has a session at that time")
                taken.add((party, weeks, weekday, start))

    # Nothing a real institute would be embarrassed by.
    everything = (content.people, content.lessons, content.quizzes, content.library,
                  content.counselling)  # fmt: skip
    for text in _strings(list(everything)):
        if FILLER.search(text):
            say(f"placeholder text found: {text[:60]!r}")
    return problems


def planned_counts(content: Content) -> list[tuple[str, int]]:
    students = content.students
    return [
        ("students", len(students)),
        ("general users", len(content.general_users)),
        ("trainers", len(content.trainers)),
        ("enrollments", sum(len(s["enrollments"]) for s in students)),
        ("payments", sum(len(e["payments"]) for s in students for e in s["enrollments"])),
        ("lessons", len(content.lessons)),
        ("quizzes", len(content.quizzes)),
        ("quiz questions", sum(len(q["questions"]) for q in content.quizzes)),
        ("quiz attempts", sum(len(q["attempts"]) for q in content.quizzes)),
        ("library items", len(content.library)),
        ("counselling sessions", len(content.counselling["bookings"])),
    ]


# ---------------------------------------------------------------------------
# Target
# ---------------------------------------------------------------------------


def check_demo_target(
    url: str, env: Mapping[str, str], *, write: bool, confirm: str | None = None
) -> Target:
    """Refuse (TargetRefusedError) unless demo data may go to this database.
    Stricter than check_target: nothing lets a run through to the live project
    or to a project that cannot be identified."""
    found = read_target(url, env)
    if env.get("ENVIRONMENT", "").strip().lower() == "production":
        raise TargetRefusedError(
            "Refusing to run: ENVIRONMENT is production. Demo data is for development and "
            "staging only."
        )
    if is_live(found, env):
        raise TargetRefusedError(
            f"Refusing to run: {found.shown} is the live project. Demo data must never reach "
            "it, and this script has no way to allow it."
        )
    if not found.local and found.ref is None and env.get("PRODUCTION_SUPABASE_REF", "").strip():
        raise TargetRefusedError(
            f"Refusing to run: cannot tell which project {found.host} is, so it is treated as "
            "the live project. Demo data must never reach it."
        )
    check_target(found, False, write=write, confirm=confirm, confirm_always=True, env=env)
    return found


# ---------------------------------------------------------------------------
# Accounts
# ---------------------------------------------------------------------------


class DemoAuth(Protocol):
    """The two Supabase Auth admin calls the seed needs. Tests pass a fake."""

    async def create_user(self, email: str, password: str, full_name: str) -> UUID: ...
    async def set_banned(self, user_id: UUID, banned: bool) -> None: ...
    async def aclose(self) -> None: ...


class SupabaseDemoAuth:
    def __init__(self, url: str, key: str) -> None:
        self._client = httpx.AsyncClient(
            base_url=f"{url}/auth/v1/admin",
            headers={"apikey": key, "Authorization": f"Bearer {key}"},
            timeout=httpx.Timeout(15.0),
        )

    async def _call(self, method: str, path: str, body: dict[str, Any]) -> Any:
        try:
            response = await self._client.request(method, path, json=body)
        except httpx.HTTPError:
            raise DemoRefusedError("Supabase Auth could not be reached.") from None
        if not response.is_success:
            code = "auth_error"
            try:
                data = response.json()
                code = str(data.get("error_code") or data.get("code") or code)
            except ValueError:
                pass
            raise DemoRefusedError(f"Supabase Auth refused the request ({code}).")
        return response.json()

    async def create_user(self, email: str, password: str, full_name: str) -> UUID:
        data = await self._call(
            "POST",
            "/users",
            {
                "email": email,
                "password": password,
                # The address receives no mail, so there is nothing to confirm.
                "email_confirm": True,
                "user_metadata": {"full_name": full_name},
            },
        )
        return UUID(str(data["id"]))

    async def set_banned(self, user_id: UUID, banned: bool) -> None:
        await self._call(
            "PUT", f"/users/{user_id}", {"ban_duration": "876000h" if banned else "none"}
        )

    async def aclose(self) -> None:
        await self._client.aclose()


def build_auth(env: Mapping[str, str], database: Target) -> SupabaseDemoAuth:
    """For the Supabase project the database belongs to, and no other."""
    url = env.get("SUPABASE_URL", "").strip().rstrip("/")
    key = env.get("SUPABASE_SECRET_KEY", "").strip()
    if not url or not key:
        raise DemoRefusedError("SUPABASE_URL and SUPABASE_SECRET_KEY are not set.")
    found = read_api_target(url)
    if is_live(found, env):
        raise DemoRefusedError("Refusing to create accounts: SUPABASE_URL is the live project.")
    if found.ref is None or found.ref != database.ref:
        raise DemoRefusedError(
            "Refusing to create accounts: SUPABASE_URL "
            f"({found.shown}) is not the project of the database ({database.shown})."
        )
    return SupabaseDemoAuth(url, key)


def generate_password(length: int = 16) -> str:
    return "".join(secrets.choice(_PASSWORD_ALPHABET) for _ in range(length))


class AccountsFile:
    """apps/api/.dev-accounts.json: untracked, and the only place a demo
    password is ever written."""

    def __init__(self, path: Path = ACCOUNTS_FILE) -> None:
        self.path = path

    def read(self) -> dict[str, Any]:
        if not self.path.exists():
            return {}
        data = json.loads(self.path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}

    def keep_emails(self) -> list[str]:
        """The sign-ins a reset keeps: the admin and the student of the file."""
        data = self.read()
        emails = [
            str(data[key]["email"]).lower()
            for key in ("admin", "student")
            if isinstance(data.get(key), dict) and data[key].get("email")
        ]
        if len(emails) != 2:
            raise DemoRefusedError(
                f"{self.path.name} must name the admin and the student to keep "
                '({"admin": {"email": ...}, "student": {"email": ...}}).'
            )
        return emails

    def remember(self, group: str, email: str, full_name: str, password: str) -> None:
        """Adds one account under `group`. Existing keys are left as they are."""
        data = self.read()
        entries = [e for e in data.get(group, []) if e.get("email") != email]
        entries.append({"email": email, "full_name": full_name, "temporary_password": password})
        data[group] = entries
        self.path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
        self.path.chmod(0o600)


ACCOUNT_GROUPS = {"student": "demo_students", "trainer": "trainers", "user": "demo_general_users"}


# ---------------------------------------------------------------------------
# reset
# ---------------------------------------------------------------------------

Counts = list[tuple[str, int, int]]


async def _count(conn: asyncpg.Connection[Any], table: str) -> int:
    return int(await conn.fetchval(f"select count(*) from {table}"))


async def _app_tables(conn: asyncpg.Connection[Any]) -> list[str]:
    rows = await conn.fetch("select tablename from pg_tables where schemaname = 'app' order by 1")
    return [r["tablename"] for r in rows]


class _RollBackError(Exception):
    """Raised inside a dry run's transaction to undo it."""


async def reset(
    conn: asyncpg.Connection[Any], keep_emails: Sequence[str], *, apply: bool
) -> Counts:
    """Delete the test data. Returns (table, rows before, rows after). With
    apply=False the same statements run and are rolled back."""
    keep = [e.lower() for e in keep_emails]
    tables = await _app_tables(conn)
    unknown = set(tables) - set(EMPTIED_TABLES) - set(KEPT_TABLES) - set(TRIMMED_TABLES)
    if unknown:
        raise DemoRefusedError(
            "These tables are new to this script; decide whether a reset keeps or empties "
            f"them (scripts/seed_demo.py) first: {', '.join(sorted(unknown))}"
        )
    kept = await conn.fetch(
        "select email, role::text as role, status::text as status from app.profiles "
        "where email = any($1::text[])",
        keep,
    )
    if len(kept) != len(set(keep)):
        raise DemoRefusedError("The sign-ins to keep are not all in this database.")
    if not any(r["role"] == "admin" and r["status"] == "active" for r in kept):
        raise DemoRefusedError("None of the sign-ins to keep is an active admin.")

    counted = ["auth.users", *(f"app.{t}" for t in tables)]
    result: Counts = []
    try:
        async with conn.transaction():
            before = {t: await _count(conn, t) for t in counted}
            for table in EMPTIED_TABLES:
                if table in tables:
                    await conn.execute(f"delete from app.{table}")
            # Courses and topics the migrations did not seed, with their lessons.
            await conn.execute(
                "delete from app.courses where slug <> all($1::text[])", list(SEEDED_MODULES)
            )
            pairs = [(c, m) for c, modules in SEEDED_MODULES.items() for m in modules]
            await conn.execute(
                """
                delete from app.course_modules m using app.courses c
                where c.id = m.course_id and not exists (
                  select 1 from unnest($1::text[], $2::text[]) as s (course, module)
                  where s.course = c.slug and s.module = m.slug)
                """,
                [p[0] for p in pairs],
                [p[1] for p in pairs],
            )
            # Every other account, in Supabase Auth too: the profile and all
            # that belongs to it follow by cascade.
            await conn.execute(
                "delete from auth.users where email is null or lower(email) <> all($1::text[])",
                keep,
            )
            # A profile whose login is already gone (not possible through the
            # foreign key, but cheap to make sure of).
            await conn.execute("delete from app.profiles where email <> all($1::text[])", keep)
            after = {t: await _count(conn, t) for t in counted}
            left = [t for t in EMPTIED_TABLES if after.get(f"app.{t}", 0)]
            if left or after["app.profiles"] != len(set(keep)) or after["auth.users"] != len(
                set(keep)
            ):  # fmt: skip
                raise DemoRefusedError(
                    "The reset did not leave what it should; nothing was changed. "
                    f"Not empty: {', '.join(left) or 'none'}."
                )
            result = [(t, before[t], after[t]) for t in counted]
            if not apply:
                raise _RollBackError
    except _RollBackError:
        pass
    return result


# ---------------------------------------------------------------------------
# seed
# ---------------------------------------------------------------------------


@dataclass
class Clock:
    now: datetime

    @property
    def today(self) -> date:
        return self.now.astimezone(INDIA).date()

    def at(self, days: int, clock: time) -> datetime:
        """That India wall-clock time, `days` from today."""
        return datetime.combine(self.today + timedelta(days=days), clock, tzinfo=INDIA)

    def next_weekday(self, weekday: int, *, from_days: int = 1) -> date:
        """The first date with that ISO weekday at least `from_days` from today."""
        day = self.today + timedelta(days=from_days)
        return day + timedelta(days=(weekday - day.isoweekday()) % 7)

    def last_weekday(self, weekday: int, weeks_ago: int) -> date:
        """The latest date before today with that ISO weekday, then whole weeks back."""
        day = self.today - timedelta(days=1)
        day -= timedelta(days=(day.isoweekday() - weekday) % 7)
        return day - timedelta(weeks=weeks_ago - 1)


@dataclass
class SeedReport:
    created_accounts: list[str] = field(default_factory=list)
    existing_accounts: list[str] = field(default_factory=list)
    counts: Counts = field(default_factory=list)
    notes: list[str] = field(default_factory=list)


SEEDED_TABLES: tuple[str, ...] = (
    "profiles",
    "enrollments",
    "payments",
    "lessons",
    "lesson_progress",
    "quizzes",
    "quiz_questions",
    "quiz_answer_keys",
    "quiz_attempts",
    "quiz_attempt_answers",
    "library_items",
    "trainer_profiles",
    "trainer_availability",
    "trainer_availability_exceptions",
    "bookings",
    "email_outbox",
    "access_log",
    "audit_log",
)


def _moment(clock: Clock, days_ago: int, key: str) -> datetime:
    """A working-hours moment on that day, the same every run for the same key."""
    rng = random.Random(key)  # noqa: S311 - not a secret
    return clock.at(-days_ago, time(rng.randint(10, 17), rng.randint(0, 59)))


def _waking(moment: datetime) -> datetime:
    """The moment, moved earlier if it falls in the night in India."""
    hour = moment.astimezone(INDIA).hour
    if hour < 9:
        return moment - timedelta(hours=hour + 4)
    if hour >= 22:
        return moment - timedelta(hours=hour - 20)
    return moment


async def ensure_accounts(
    conn: asyncpg.Connection[Any],
    content: Content,
    auth: DemoAuth,
    accounts: AccountsFile,
    report: SeedReport,
) -> dict[str, UUID]:
    """The id of every demo person, creating the logins that are missing."""
    ids: dict[str, UUID] = {}
    for role, person in content.everyone():
        email = person["email"]
        found = await conn.fetchval("select id from app.profiles where email = $1", email)
        if found is not None:
            ids[email] = found
            report.existing_accounts.append(email)
            continue
        password = generate_password()
        ids[email] = await auth.create_user(email, password, person["full_name"])
        # Written at once: a later failure must not lose the only copy.
        accounts.remember(ACCOUNT_GROUPS[role], email, person["full_name"], password)
        report.created_accounts.append(email)
    return ids


async def seed(  # noqa: PLR0912 - one table after another
    conn: asyncpg.Connection[Any],
    content: Content,
    auth: DemoAuth,
    accounts: AccountsFile,
    *,
    now: datetime | None = None,
) -> SeedReport:
    """Load the demo set. One transaction for the database; the logins that are
    missing are created first (Supabase Auth cannot join a transaction)."""
    problems = lint_content(content)
    if problems:
        raise DemoRefusedError("content/demo is not sound:\n  " + "\n  ".join(problems))
    clock = Clock(now or datetime.now(UTC))
    report = SeedReport()

    admin = await conn.fetchval(
        "select id from app.profiles where role = 'admin' and status = 'active' "
        "order by created_at limit 1"
    )
    if admin is None:
        raise DemoRefusedError("There is no active admin to record the demo data under.")
    course_ids: dict[str, UUID] = {
        r["slug"]: r["id"]
        for r in await conn.fetch(
            "select id, slug from app.courses where slug = any($1::text[])", list(SEEDED_MODULES)
        )
    }
    module_rows = await conn.fetch(
        "select m.id, c.slug as course, m.slug as module, m.sort_order "
        "from app.course_modules m join app.courses c on c.id = m.course_id "
        "where c.slug = any($1::text[])",
        list(SEEDED_MODULES),
    )
    module_ids = {(r["course"], r["module"]): r["id"] for r in module_rows}
    module_order = {(r["course"], r["module"]): r["sort_order"] for r in module_rows}
    missing = [
        f"{c}/{m}" for c, ms in SEEDED_MODULES.items() for m in ms if (c, m) not in module_ids
    ]
    if set(course_ids) != set(SEEDED_MODULES) or missing:
        raise DemoRefusedError(
            "The seeded courses and topics are not all here. Apply the migrations first "
            "(uv run python -m scripts.migrate apply)."
        )

    ids = await ensure_accounts(conn, content, auth, accounts, report)
    created = set(report.created_accounts)
    students = content.students
    trainer_ids = [ids[t["email"]] for t in content.trainers]
    people_ids = list(ids.values())
    joined = {p["email"]: int(p["joined_days_ago"]) for _, p in content.everyone()}
    audit: list[tuple[Any, ...]] = []

    def record(
        key: str, at: datetime, actor: UUID, role: str, action: str, entity_type: str | None,
        entity_id: UUID | None, details: dict[str, Any],
    ) -> None:  # fmt: skip
        audit.append(
            (uid("audit", action, key), at, actor, role, action, entity_type, entity_id,
             json.dumps(details))
        )  # fmt: skip

    async with conn.transaction():
        before = {t: await _count(conn, f"app.{t}") for t in SEEDED_TABLES}
        # The functions the app scores quizzes with ask who is calling.
        await conn.execute("select set_config('app.user_id', $1, true)", str(admin))

        # --- What a previous run (or a visitor) left on the demo people -------
        await conn.execute(
            "delete from app.bookings where student_id = any($1::uuid[]) "
            "or trainer_id = any($2::uuid[])",
            people_ids,
            trainer_ids,
        )
        # No mail about a demo session is ever left waiting.
        await conn.execute(
            "delete from app.email_outbox where to_user_id = any($1::uuid[])", people_ids
        )
        await conn.execute("delete from app.payments where user_id = any($1::uuid[])", people_ids)
        await conn.execute(
            "delete from app.enrollments where user_id = any($1::uuid[])", people_ids
        )
        await conn.execute(
            "delete from app.lesson_progress where user_id = any($1::uuid[])", people_ids
        )
        # A demo sign-in is shared by everyone who is shown the site, and a
        # student may use two devices: start each demonstration with none.
        for table in ("user_devices", "security_flags", "access_log"):
            await conn.execute(
                f"delete from app.{table} where user_id = any($1::uuid[])", people_ids
            )
        await conn.execute(
            "delete from app.quizzes where id = any($1::uuid[])",
            [uid("quiz", q["slug"]) for q in content.quizzes],
        )
        for table, column in (
            ("trainer_availability_exceptions", "trainer_id"),
            ("trainer_availability", "trainer_id"),
            ("trainer_profiles", "user_id"),
        ):
            await conn.execute(
                f"delete from app.{table} where {column} = any($1::uuid[])", trainer_ids
            )

        # --- People ----------------------------------------------------------
        for role, person in content.everyone():
            email = person["email"]
            blocked = person.get("blocked")
            at = _moment(clock, joined[email], f"joined:{email}")
            await conn.execute(
                """
                update app.profiles
                set role = $2::app.user_role, full_name = $3, phone = $4, created_by = $5,
                    created_at = $6,
                    must_change_password = case when $7::boolean then false
                                                when $8::boolean then true
                                                else must_change_password end,
                    status = $9::app.account_status, blocked_at = $10, blocked_reason = $11
                where id = $1
                """,
                ids[email],
                role,
                person["full_name"],
                person["phone"],
                # A general user signs up alone: nobody created the account.
                None if role == "user" else admin,
                at,
                # Whoever has used the site has signed in and chosen a password.
                not person.get("never_signed_in"),
                # What the app does for an account an admin creates.
                email in created,
                "blocked" if blocked else "active",
                _moment(clock, int(blocked["days_ago"]), f"blocked:{email}") if blocked else None,
                blocked["reason"] if blocked else None,
            )
            if role == "trainer":
                record(email, at, admin, "admin", "team.member_created", "profile", ids[email],
                       {"role": "trainer"})  # fmt: skip
            if blocked:
                record(email, _moment(clock, int(blocked["days_ago"]), f"blocked:{email}"),
                       admin, "admin", "student.blocked", "profile", ids[email],
                       {"role": "student"})  # fmt: skip

        # --- Enrollments and fees ---------------------------------------------
        enrollment_rows: list[tuple[Any, ...]] = []
        payment_rows: list[tuple[Any, ...]] = []
        for student in students:
            email, user = student["email"], ids[student["email"]]
            at = _moment(clock, joined[email], f"joined:{email}")
            for enrollment in student["enrollments"]:
                course = enrollment["course"]
                enrollment_id = uid("enrollment", email, course)
                due = enrollment.get("next_due_in_days")
                enrollment_rows.append(
                    (
                        enrollment_id,
                        user,
                        course_ids[course],
                        content.fee(enrollment),
                        clock.today - timedelta(days=joined[email]),
                        clock.today + timedelta(days=int(enrollment["access_until_in_days"])),
                        None if due is None else clock.today + timedelta(days=int(due)),
                        admin,
                        at,
                    )
                )
                for number, payment in enumerate(enrollment["payments"], start=1):
                    payment_id = uid("payment", email, course, number)
                    days_ago = int(payment["days_ago"])
                    paid_at = (
                        at + timedelta(minutes=5 * number)
                        if days_ago == joined[email]
                        else _moment(clock, days_ago, f"payment:{payment_id}")
                    )
                    payment_rows.append(
                        (
                            payment_id,
                            user,
                            enrollment_id,
                            Decimal(str(payment["amount"])),
                            payment["mode"],
                            clock.today - timedelta(days=days_ago),
                            payment.get("reference"),
                            payment.get("note"),
                            admin,
                            paid_at,
                        )
                    )
                    record(str(payment_id), paid_at, admin, "admin", "payment.recorded",
                           "payment", payment_id,
                           {"student_id": str(user), "enrollment_id": str(enrollment_id),
                            "amount": f"{Decimal(str(payment['amount'])):.2f}",
                            "mode": payment["mode"]})  # fmt: skip
            record(email, at, admin, "admin", "student.created", "profile", user,
                   {"courses": [str(course_ids[e["course"]]) for e in student["enrollments"]]},
                   )  # fmt: skip
        await conn.executemany(
            """
            insert into app.enrollments
              (id, user_id, course_id, status, fee_amount, starts_on, access_until,
               next_due_on, created_by, created_at, updated_at)
            values ($1, $2, $3, 'active', $4, $5, $6, $7, $8, $9, $9)
            """,
            enrollment_rows,
        )
        await conn.executemany(
            """
            insert into app.payments
              (id, user_id, enrollment_id, amount, mode, paid_on, reference, note,
               recorded_by, created_at)
            values ($1, $2, $3, $4, $5::app.payment_mode, $6, $7, $8, $9, $10)
            """,
            payment_rows,
        )

        # --- Lessons: text only, no files --------------------------------------
        position: dict[tuple[str, str], int] = {}
        lessons_of: dict[str, list[tuple[int, int, UUID]]] = {c: [] for c in SEEDED_MODULES}
        lesson_rows: list[tuple[Any, ...]] = []
        for lesson in content.lessons:
            key = (lesson["course"], lesson["module"])
            position[key] = position.get(key, 0) + 1
            lesson_id = uid("lesson", *key, position[key])
            lessons_of[lesson["course"]].append((module_order[key], position[key], lesson_id))
            lesson_rows.append(
                (
                    lesson_id,
                    module_ids[key],
                    lesson["level"],
                    lesson["title"].strip(),
                    lesson["summary"].strip(),
                    lesson["notes"].strip(),
                    position[key] * 10,
                    admin,
                    # Written before the first student joined.
                    _moment(clock, max(joined.values()) + 5, f"lesson:{lesson_id}"),
                )
            )
        await conn.executemany(
            """
            insert into app.lessons
              (id, module_id, level, title, summary, body, sort_order, is_published,
               created_by, created_at, updated_at)
            values ($1, $2, $3::app.level, $4, $5, $6, $7, true, $8, $9, $9)
            on conflict (id) do update
              set module_id = excluded.module_id, level = excluded.level,
                  title = excluded.title, summary = excluded.summary, body = excluded.body,
                  sort_order = excluded.sort_order, is_published = true,
                  created_at = excluded.created_at
            """,
            lesson_rows,
        )

        # --- Lesson progress ---------------------------------------------------
        progress: list[tuple[Any, ...]] = []
        # (student email, course) -> the lessons they have reached, the first
        # and the last day (as days ago) they could study it.
        studied: dict[tuple[str, str], tuple[list[UUID], int, int]] = {}
        for student in students:
            email, user = student["email"], ids[student["email"]]
            rng = random.Random(f"progress:{email}")  # noqa: S311 - not a secret
            if student.get("never_signed_in"):
                continue
            for enrollment in student["enrollments"]:
                ordered = [
                    lesson_id for _, _, lesson_id in sorted(lessons_of[enrollment["course"]])
                ]
                # How long the student could read: from joining until today, a
                # block or the end of access, whichever came first.
                until = min(
                    0,
                    int(enrollment["access_until_in_days"]),
                    -int(student["blocked"]["days_ago"]) if student.get("blocked") else 0,
                )
                span = joined[email] + until
                share = 0.6 if email == content.showcase else rng.uniform(0.15, 0.7)
                done = min(len(ordered) - 1, int(len(ordered) * share), max(span - 1, 0))
                studied[(email, enrollment["course"])] = (
                    ordered[: done + 1],
                    joined[email] - 1,
                    -until,
                )
                for index, lesson_id in enumerate(ordered[: done + 1]):
                    days_ago = joined[email] - 1 - (index * max(span - 2, 0)) // max(done, 1)
                    at = min(
                        _moment(clock, max(days_ago, -until), f"progress:{email}:{lesson_id}"),
                        clock.now - timedelta(minutes=30),
                    )
                    completed = index < done
                    progress.append(
                        (user, lesson_id, "completed" if completed else "started",
                         at if completed else None, at)
                    )  # fmt: skip
        await conn.executemany(
            "insert into app.lesson_progress "
            "(user_id, lesson_id, status, completed_at, updated_at) "
            "values ($1, $2, $3::app.progress_status, $4, $5)",
            progress,
        )

        # --- Lesson opens: the days each student studied ---------------------------
        # What the app writes to the access log each time a lesson is opened.
        # It gives the dashboard's heatmap a believable shape: a weekly rhythm
        # with rest days, and a run of days in a row for the first few students.
        # Days are counted back from today, never by the calendar, so the same
        # rows come out whichever day the seed runs.
        opens: list[tuple[Any, ...]] = []
        signed_in = [s["email"] for s in students if not s.get("never_signed_in")]
        for email in signed_in:
            rng = random.Random(f"activity:{email}")  # noqa: S311 - not a secret
            rest_days = set(rng.sample(range(7), rng.choice((2, 2, 3))))
            keenness = rng.uniform(0.55, 0.9)
            streak = STREAK_DAYS[signed_in.index(email)] if email != content.showcase else 0
            if email == content.showcase:
                streak = SHOWCASE_STREAK_DAYS
            for (who, _course), (reached, first_day, last_day) in studied.items():
                if who != email or first_day < last_day:
                    continue
                for days_ago in range(first_day, last_day - 1, -1):
                    in_streak = days_ago < streak
                    if streak and days_ago == streak:
                        continue  # the day off before the run began
                    if not in_streak and (days_ago % 7 in rest_days or rng.random() > keenness):
                        continue
                    if not in_streak and len(reached) > 1 and rng.random() < 0.35:
                        continue  # the other course's turn
                    share = (first_day - days_ago) / max(first_day - last_day, 1)
                    here = min(len(reached) - 1, int(share * len(reached)))
                    for lesson_id in {reached[here], reached[max(here - rng.randint(0, 2), 0)]}:
                        at = min(
                            _moment(clock, days_ago, f"open:{email}:{lesson_id}:{days_ago}"),
                            clock.now - timedelta(minutes=30),
                        )
                        opens.append((ids[email], lesson_id, at))
        await conn.executemany(
            "insert into app.access_log (user_id, resource_type, resource_id, at) "
            "values ($1, 'lesson', $2, $3)",
            opens,
        )

        # --- Quizzes -------------------------------------------------------------
        last_seen: dict[str, datetime] = {}
        for quiz in content.quizzes:
            slug = quiz["slug"]
            quiz_id = uid("quiz", slug)
            questions = quiz["questions"]
            starts = clock.at(int(quiz["opens_in_days"]), time(10, 0))
            ends = clock.at(int(quiz["closes_in_days"]), time(22, 0))
            made = _waking(min(starts - timedelta(days=3), clock.now - timedelta(days=2)))
            published = quiz["state"] != "draft"
            await conn.execute(
                """
                insert into app.quizzes
                  (id, course_id, level, title, starts_at, ends_at, duration_minutes,
                   is_published, created_by, created_at, updated_at)
                values ($1, $2, $3::app.level, $4, $5, $6, $7, $8, $9, $10, $10)
                """,
                quiz_id,
                course_ids[quiz["course"]],
                quiz["level"],
                quiz["title"],
                starts,
                ends,
                int(quiz["duration_minutes"]),
                published,
                admin,
                made,
            )
            record(slug, made, admin, "admin", "quiz.created", "quiz", quiz_id,
                   {"course": str(course_ids[quiz["course"]]), "level": quiz["level"]})  # fmt: skip
            record(slug, made + timedelta(minutes=6), admin, "admin", "quiz.questions_pasted",
                   "quiz", quiz_id, {"added": len(questions), "replaced": False})  # fmt: skip
            if published:
                record(slug, made + timedelta(minutes=14), admin, "admin", "quiz.published",
                       "quiz", quiz_id, {"fields": ["is_published"]})  # fmt: skip
            keys = [q["options"].index(q["answer"]) for q in questions]
            await conn.executemany(
                "insert into app.quiz_questions (id, quiz_id, position, prompt, options, "
                "created_at) values ($1, $2, $3, $4, $5::jsonb, $6)",
                [
                    (
                        uid("question", slug, number),
                        quiz_id,
                        number,
                        question["prompt"].strip(),
                        json.dumps([o.strip() for o in question["options"]]),
                        made + timedelta(minutes=6),
                    )
                    for number, question in enumerate(questions, start=1)
                ],
            )
            await conn.executemany(
                "insert into app.quiz_answer_keys (question_id, correct_index, explanation) "
                "values ($1, $2, $3)",
                [
                    (uid("question", slug, number), keys[number - 1], q["explanation"].strip())
                    for number, q in enumerate(questions, start=1)
                ],
            )
            # Attempts end before the quiz does, and before now.
            limit = min(ends, clock.now) - timedelta(minutes=10)
            attempt_rows: list[tuple[Any, ...]] = []
            answers: list[tuple[Any, ...]] = []
            for attempt in quiz["attempts"]:
                who = attempt["student"]
                rng = random.Random(f"attempt:{slug}:{who}")  # noqa: S311 - not a secret
                seconds = int(attempt["seconds"])
                room = (limit - starts).total_seconds() - seconds
                started = starts + timedelta(seconds=int(room * rng.uniform(0.05, 0.95)))
                # Students do not sit quizzes in the middle of the night (IST).
                hour = started.astimezone(INDIA).hour
                if hour < 8:
                    started += timedelta(hours=9 - hour)
                elif hour >= 22:
                    started -= timedelta(hours=hour - 20)
                if started + timedelta(seconds=seconds) > limit:
                    started -= timedelta(hours=12)
                started = max(started, starts + timedelta(minutes=1))
                attempt_id = uid("attempt", slug, who)
                attempt_rows.append(
                    (
                        attempt_id,
                        quiz_id,
                        ids[who],
                        started,
                        int(quiz["duration_minutes"]),
                        ends,
                        started + timedelta(seconds=seconds),
                        seconds,
                    )
                )
                wrong = set(rng.sample(range(len(questions)), len(questions) - attempt["correct"]))
                for number, question in enumerate(questions, start=1):
                    choice = keys[number - 1]
                    if number - 1 in wrong:
                        choice = rng.choice(
                            [i for i in range(len(question["options"])) if i != choice]
                        )
                    answers.append(
                        (attempt_id, uid("question", slug, number), choice,
                         started + timedelta(seconds=seconds * number // (len(questions) + 1)))
                    )  # fmt: skip
                last_seen[who] = max(last_seen.get(who, started), started)
            if quiz["attempts"]:
                await conn.executemany(
                    """
                    insert into app.quiz_attempts
                      (id, quiz_id, user_id, started_at, deadline_at, submitted_at, time_seconds)
                    values ($1, $2, $3, $4::timestamptz,
                            least($4::timestamptz + make_interval(mins => $5::integer),
                                  $6::timestamptz), $7, $8)
                    """,
                    attempt_rows,
                )
                await conn.executemany(
                    "insert into app.quiz_attempt_answers "
                    "(attempt_id, question_id, selected_index, saved_at) values ($1, $2, $3, $4)",
                    answers,
                )
                # Scores are worked out by the app's own function, not here.
                await conn.execute("select app.rescore_quiz($1)", quiz_id)
                scored = {
                    r["user_id"]: (r["score"], r["total"])
                    for r in await conn.fetch(
                        "select user_id, score, total from app.quiz_attempts where quiz_id = $1",
                        quiz_id,
                    )
                }
                for attempt in quiz["attempts"]:
                    if scored[ids[attempt["student"]]] != (attempt["correct"], len(questions)):
                        raise DemoRefusedError(f"quiz {slug}: a score did not come out as written")

        # --- Library: links only -------------------------------------------------
        order: dict[str, int] = {}
        for index, item in enumerate(content.library):
            order[item["kind"]] = order.get(item["kind"], 0) + 10
            item_id = uid("library", item["url"])
            at = _moment(clock, 36 - (index * 30) // max(len(content.library), 1), str(item_id))
            await conn.execute(
                """
                insert into app.library_items
                  (id, kind, title, url, author, description, sort_order, is_published,
                   created_by, created_at, updated_at)
                values ($1, $2::app.library_kind, $3, $4, $5, $6, $7, true, $8, $9, $9)
                on conflict (id) do update
                  set kind = excluded.kind, title = excluded.title, author = excluded.author,
                      description = excluded.description, sort_order = excluded.sort_order,
                      is_published = true, created_at = excluded.created_at
                """,
                item_id,
                item["kind"],
                item["title"],
                item["url"],
                item.get("author"),
                item["description"],
                order[item["kind"]],
                admin,
                at,
            )
            record(str(item_id), at, admin, "admin", "library.created", "library_item", item_id,
                   {"kind": item["kind"]})  # fmt: skip

        # --- Counselling ---------------------------------------------------------
        trainers = {t["email"]: t for t in content.counselling["trainers"]}
        for email, trainer in trainers.items():
            at = _moment(clock, joined[email] - 1, f"trainer:{email}")
            await conn.execute(
                "insert into app.trainer_profiles (user_id, bio, meeting_url, accepts_bookings, "
                "created_at, updated_at) values ($1, $2, $3, true, $4, $4)",
                ids[email],
                trainer["bio"],
                trainer["meeting_url"],
                at,
            )
            for window in trainer["availability"]:
                await conn.execute(
                    "insert into app.trainer_availability (trainer_id, weekday, start_time, "
                    "end_time, slot_minutes, created_at, updated_at) "
                    "values ($1, $2, $3, $4, $5, $6, $6)",
                    ids[email],
                    int(window["weekday"]),
                    _parse_time(window["start"]),
                    _parse_time(window["end"]),
                    int(window["slot_minutes"]),
                    at,
                )
            for exception in trainer["exceptions"]:
                await conn.execute(
                    "insert into app.trainer_availability_exceptions "
                    "(trainer_id, on_date, kind, note, created_at) "
                    "values ($1, $2, 'unavailable', $3, $4)",
                    ids[email],
                    clock.next_weekday(int(exception["weekday"]), from_days=2),
                    exception.get("note"),
                    clock.now - timedelta(days=1, hours=3),
                )
        for booking in content.counselling["bookings"]:
            state, student_email, trainer_email = (
                booking["state"], booking["student"], booking["trainer"]
            )  # fmt: skip
            weekday, start = int(booking["weekday"]), _parse_time(booking["start"])
            minutes = slot_minutes_for(trainers[trainer_email], weekday, booking["start"])
            assert minutes is not None  # the lint has checked it
            day = (
                clock.next_weekday(weekday)
                if state == "upcoming"
                else clock.last_weekday(weekday, int(booking["weeks_ago"]))
            )
            starts = datetime.combine(day, start, tzinfo=INDIA)
            ends = starts + timedelta(minutes=minutes)
            booking_id = uid("booking", student_email, trainer_email, state, weekday,
                             booking["start"], booking.get("weeks_ago", 0))  # fmt: skip
            booked_at = _waking(
                min(starts - timedelta(days=3, hours=2), clock.now - timedelta(hours=20))
            )
            cancelled_by, kind, cancelled_at = None, None, None
            if state == "cancelled_by_student":
                cancelled_by, kind = ids[student_email], "student"
                cancelled_at = starts - timedelta(hours=26)
            elif state == "cancelled_by_trainer":
                cancelled_by, kind = ids[trainer_email], "trainer"
                cancelled_at = starts - timedelta(hours=7)
            completed = state == "completed"
            await conn.execute(
                """
                insert into app.bookings
                  (id, series_id, trainer_id, student_id, starts_at, ends_at, status, topic,
                   cancel_reason, cancelled_by, cancelled_by_kind, cancelled_at,
                   outcome_by, outcome_at, created_at, updated_at)
                values ($1, $1, $2, $3, $4, $5, $6::app.booking_status, $7, $8, $9, $10, $11,
                        $12, $13, $14, $15)
                """,
                booking_id,
                ids[trainer_email],
                ids[student_email],
                starts,
                ends,
                "booked" if state == "upcoming" else "completed" if completed else "cancelled",
                booking.get("topic", ""),
                booking.get("cancel_reason"),
                cancelled_by,
                kind,
                cancelled_at,
                ids[trainer_email] if completed else None,
                ends + timedelta(minutes=8) if completed else None,
                booked_at,
                cancelled_at or (ends + timedelta(minutes=8) if completed else booked_at),
            )
            last_seen[student_email] = max(last_seen.get(student_email, booked_at), booked_at)

        # --- Activity log --------------------------------------------------------
        # One sign-in for each student who has done something, at the last
        # thing they did, so "last signed in" is true of them in the admin list.
        for email, at in last_seen.items():
            record(email, at - timedelta(minutes=4), ids[email], "student", "auth.sign_in",
                   None, None, {"device": "ok"})  # fmt: skip
        await conn.execute(
            "delete from app.audit_log where id = any($1::uuid[])", [row[0] for row in audit]
        )
        await conn.executemany(
            """
            insert into app.audit_log
              (id, at, actor_id, actor_role, action, entity_type, entity_id, details)
            values ($1, $2, $3, $4::app.user_role, $5, $6, $7, $8::jsonb)
            """,
            audit,
        )

        after = {t: await _count(conn, f"app.{t}") for t in SEEDED_TABLES}
        report.counts = [(t, before[t], after[t]) for t in SEEDED_TABLES]
        modes = {
            r["feature_key"]: r["mode"]
            for r in await conn.fetch(
                "select feature_key, mode::text as mode from app.feature_access"
            )
        }

    # Supabase is told about the block as well, as the app does. Best effort:
    # the API refuses a blocked account on every request whatever Supabase says.
    for student in students:
        if student.get("blocked"):
            try:
                await auth.set_banned(ids[student["email"]], True)
            except DemoRefusedError:
                report.notes.append(
                    f"{student['email']} is blocked in the database, but Supabase Auth could "
                    "not be told to refuse the sign-in as well."
                )
    hidden = sorted(k for k, mode in modes.items() if mode == "coming_soon")
    if hidden:
        report.notes.append(
            "These features are set to 'coming soon', so students will not see their demo "
            f"data until an admin opens them (Admin > Features): {', '.join(hidden)}."
        )
    return report


# ---------------------------------------------------------------------------
# Command line
# ---------------------------------------------------------------------------


def print_counts(counts: Counts, *, dry_run: bool) -> None:
    width = max(len(t) for t, _, _ in counts)
    print(f"  {'table'.ljust(width)}  {'before':>7}  {'would be' if dry_run else 'after':>8}")
    for table, before, after in counts:
        mark = "" if before == after else f"  ({after - before:+d})"
        print(f"  {table.ljust(width)}  {before:>7}  {after:>8}{mark}")


def parse_args(argv: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("action", choices=["lint", "reset", "seed"])
    parser.add_argument("--apply", action="store_true", help="write; without it, a dry run")
    parser.add_argument(
        "--confirm-target",
        metavar="REF",
        help="to write to a database off this machine: the project ref printed as the target",
    )
    parser.add_argument(
        "--yes-delete-test-data",
        action="store_true",
        help="with reset --apply: yes, delete everything that is not on the keep-list",
    )
    return parser.parse_args(argv)


async def main(argv: Sequence[str] | None = None) -> int:  # noqa: PLR0911, PLR0912
    args = parse_args(argv)
    try:
        content = load_content()
        problems = lint_content(content)
    except DemoRefusedError as exc:
        print(exc, file=sys.stderr)
        return 2
    if args.action == "lint":
        for problem in problems:
            print(f"  {problem}")
        print("content/demo is sound." if not problems else f"{len(problems)} problem(s).")
        return 1 if problems else 0

    load_env_file()
    url = os.environ.get("MIGRATION_DATABASE_URL")
    if not url:
        print("MIGRATION_DATABASE_URL is not set.", file=sys.stderr)
        return 2
    found = check_demo_target(url, os.environ, write=args.apply, confirm=args.confirm_target)
    print(f"Target database host: {found.shown}")
    if args.action == "reset" and args.apply and not args.yes_delete_test_data:
        print(
            "Refusing to run: reset deletes every account, course, quiz, payment and log "
            "that is not on the keep-list. If that is what you mean, add "
            "--yes-delete-test-data.",
            file=sys.stderr,
        )
        return 2
    if args.action == "seed" and problems:
        print("content/demo is not sound:\n  " + "\n  ".join(problems), file=sys.stderr)
        return 2

    accounts = AccountsFile()
    conn = await asyncpg.connect(url, statement_cache_size=0, timeout=20)
    try:
        if args.action == "reset":
            keep = accounts.keep_emails()
            print(f"Keeping the sign-ins: {', '.join(keep)}")
            counts = await reset(conn, keep, apply=args.apply)
            print_counts(counts, dry_run=not args.apply)
            print(
                "Done: the test data is gone."
                if args.apply
                else "Dry run: nothing was changed. To delete, add --apply "
                f"--yes-delete-test-data --confirm-target {found.label}"
            )
            return 0

        if not args.apply:
            existing = await conn.fetch(
                "select email from app.profiles where email = any($1::text[])",
                [p["email"] for _, p in content.everyone()],
            )
            print("Dry run: nothing was changed. A seed would load:")
            for name, count in planned_counts(content):
                print(f"  {name}: {count}")
            total = len(content.everyone())
            print(f"  accounts to create: {total - len(existing)} of {total}")
            print(f"To load it, add --apply --confirm-target {found.label}")
            return 0

        auth: DemoAuth = build_auth(os.environ, found)
        try:
            report = await seed(conn, content, auth, accounts)
        finally:
            await auth.aclose()
        print(
            f"Accounts created: {len(report.created_accounts)} (passwords are in "
            f"{accounts.path.name}, nowhere else); already there: "
            f"{len(report.existing_accounts)}"
        )
        print_counts(report.counts, dry_run=False)
        for note in report.notes:
            print(f"Note: {note}")
        print("Done: the demo set is loaded.")
        return 0
    except DemoRefusedError as exc:
        print(exc, file=sys.stderr)
        return 2
    finally:
        await conn.close()


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
