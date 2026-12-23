"""Copy the old app's data into the new schema. Dry run unless told otherwise.

Usage (from apps/api). The source is a database URL: restore the old dump
into a scratch Postgres and point --source (or OLD_DATABASE_URL) at it. The
destination is MIGRATION_DATABASE_URL, the same connection scripts.migrate uses.

    # 1. Sign-in accounts in the new project (dry run, then for real)
    uv run python -m scripts.migrate_old_data --source <old db url> --create-auth-users \
        --auth-map-out auth-map.json
    uv run python -m scripts.migrate_old_data --source <old db url> --create-auth-users \
        --auth-map-out auth-map.json --i-understand-this-writes

    # 2. Dry run: everything is done inside one transaction, then rolled back
    uv run python -m scripts.migrate_old_data --source <old db url> --auth-map auth-map.json \
        --match-auth-by-email --report report.json --files-manifest files.json

    # 3. The real run: the same command plus --i-understand-this-writes

What is copied: students, enrollments, payments, content, library items,
quizzes (with questions and attempts) and submissions. See
docs/MIGRATING_OLD_DATA.md for what each becomes and what is left out.

Safety:

- The source is only ever read. Its session is set read-only
  (default_transaction_read_only) and all reading happens in one READ ONLY
  transaction; a write would be refused by Postgres itself.
- A dry run is the default. A real run needs --i-understand-this-writes.
- The target hosts are printed. The project named in PRODUCTION_SUPABASE_REF
  is refused as destination unless --production, and as source unless
  --source-is-production.
- Everything is written in ONE destination transaction. A dry run is the same
  code followed by ROLLBACK, so its report is the report of the real run.
- Repeatable: the old id of every migrated row is kept in migration.id_map
  (a schema this script creates; schema app is not altered). A second run
  leaves migrated rows alone and reports them as unchanged.
- The destination is written as the owner of the tables, the role the guard
  triggers already trust. No trigger is disabled and row-level security is
  not switched off for anybody else.
- Output is counts, old ids and reason codes. Never a name, an email or a
  phone number. The files manifest holds file names; keep it private.
"""

from __future__ import annotations

import argparse
import asyncio
import datetime as dt
import json
import os
import sys
from collections import Counter
from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from decimal import Decimal
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit
from uuid import UUID

import asyncpg
import httpx

from app.core.old_data import (
    ENTITIES,
    OPTIONAL_TABLES,
    REQUIRED_COLUMNS,
    AuthCreation,
    AuthCreator,
    Destination,
    DestinationProfile,
    Plan,
    Problem,
    Source,
    build_plan,
    create_auth_users,
    payment_totals,
    student_emails,
)
from app.integrations.supabase_admin import AuthAdminError
from scripts.migrate import load_env_file, target

KOLKATA = dt.timezone(dt.timedelta(hours=5, minutes=30))
BLOCKED_REASON = "Blocked in the old app"

BOOKKEEPING = """
create schema if not exists migration;
revoke all on schema migration from public;
create table if not exists migration.id_map (
  entity text not null,
  old_id text not null,
  new_id uuid not null,
  source_hash text not null,
  migrated_at timestamptz not null default now(),
  primary key (entity, old_id),
  unique (entity, new_id)
);
create table if not exists migration.runs (
  id bigint generated always as identity primary key,
  finished_at timestamptz not null default now(),
  counts jsonb not null
);
"""


class MigrationRefusedError(Exception):
    """The migration cannot run. The message says why and is safe to print."""


@dataclass
class Report:
    dry_run: bool
    source_host: str = ""
    destination_host: str = ""
    counts: dict[str, dict[str, int]] = field(default_factory=dict)
    problems: list[Problem] = field(default_factory=list)
    files: list[dict[str, str | None]] = field(default_factory=list)
    payments_source_total: Decimal = Decimal("0.00")
    payments_migrated_total: Decimal = Decimal("0.00")
    students_reconciled: int = 0

    def count(self, entity: str, outcome: str) -> None:
        self.counts[entity][outcome] += 1

    def as_json(self) -> dict[str, Any]:
        return {
            "mode": "dry-run" if self.dry_run else "write",
            "source_host": self.source_host,
            "destination_host": self.destination_host,
            "entities": self.counts,
            "payments": {
                "source_total_of_migratable": str(self.payments_source_total),
                "destination_total_of_migrated": str(self.payments_migrated_total),
                "students_reconciled": self.students_reconciled,
            },
            "files_to_copy": len(self.files),
            "problems": [p.as_json() for p in self.problems],
        }


# ---------------------------------------------------------------------------
# The source: read only
# ---------------------------------------------------------------------------


@asynccontextmanager
async def open_source(url: str) -> AsyncIterator[asyncpg.Connection[Any]]:
    """A connection to the old database that cannot write.

    The session default is read-only, and the one transaction everything is
    read in is READ ONLY and REPEATABLE READ (one consistent view).
    """
    conn = await asyncpg.connect(
        url,
        statement_cache_size=0,
        timeout=20,
        server_settings={"default_transaction_read_only": "on"},
    )
    try:
        await conn.execute("set default_transaction_read_only = on")
        transaction = conn.transaction(isolation="repeatable_read", readonly=True)
        await transaction.start()
        try:
            yield conn
        finally:
            await transaction.rollback()
    finally:
        await conn.close()


def _quote(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


async def read_source(conn: asyncpg.Connection[Any], schema: str = "public") -> Source:
    """Every row of the old tables, as dictionaries keyed by column name."""
    present: dict[str, set[str]] = {}
    for row in await conn.fetch(
        "select table_name::text, column_name::text from information_schema.columns "
        "where table_schema = $1",
        schema,
    ):
        present.setdefault(row["table_name"], set()).add(row["column_name"])

    missing: list[str] = []
    for table, columns in REQUIRED_COLUMNS.items():
        if table not in present:
            missing.append(f"table {table}")
        else:
            missing.extend(f"{table}.{c}" for c in columns if c not in present[table])
    for table, columns in OPTIONAL_TABLES.items():
        if table in present:
            missing.extend(f"{table}.{c}" for c in columns if c not in present[table])
    if missing:
        raise MigrationRefusedError(
            "The source does not look like the old app's database. Missing: "
            + ", ".join(missing)
            + ". See 'When the real dump arrives' in docs/MIGRATING_OLD_DATA.md."
        )

    async def rows(table: str) -> list[Mapping[str, Any]]:
        if table not in present:
            return []
        records = await conn.fetch(
            f"select to_jsonb(t)::text as row from {_quote(schema)}.{_quote(table)} t"
        )
        # Money stays exact: JSON numbers are read as Decimal, never as float.
        return [json.loads(r["row"], parse_float=Decimal) for r in records]

    return Source(
        students=await rows("students"),
        admins=await rows("admins"),
        enrollments=await rows("enrollments"),
        payments=await rows("payments"),
        content=await rows("content"),
        library_items=await rows("library_items"),
        quizzes=await rows("quizzes"),
        quiz_questions=await rows("quiz_questions"),
        quiz_attempts=await rows("quiz_attempts"),
        submissions=await rows("submissions"),
    )


# ---------------------------------------------------------------------------
# The destination
# ---------------------------------------------------------------------------


async def read_destination(conn: asyncpg.Connection[Any]) -> Destination:
    if await conn.fetchval("select to_regclass('app.profiles')") is None:
        raise MigrationRefusedError(
            "The destination has no schema `app`. Apply the migrations first."
        )
    courses = await conn.fetch("select id, slug, title from app.courses")
    modules = await conn.fetch(
        "select m.id, c.slug as course, m.slug from app.course_modules m "
        "join app.courses c on c.id = m.course_id"
    )
    profiles = await conn.fetch("select id, email, role::text as role from app.profiles")
    return Destination(
        courses={r["slug"]: r["id"] for r in courses},
        course_titles={r["title"].lower(): r["slug"] for r in courses},
        modules={(r["course"], r["slug"]): r["id"] for r in modules},
        profiles={r["id"]: DestinationProfile(r["email"], r["role"]) for r in profiles},
    )


class _Writer:
    """Writes a plan into the destination, one savepoint per row, and keeps count."""

    def __init__(
        self, conn: asyncpg.Connection[Any], destination: Destination, report: Report
    ) -> None:
        self.conn = conn
        self.destination = destination
        self.report = report
        self.ids: dict[tuple[str, str], UUID] = {}
        self.hashes: dict[tuple[str, str], str] = {}

    async def load_map(self) -> None:
        for row in await self.conn.fetch(
            "select entity, old_id, new_id, source_hash from migration.id_map"
        ):
            self.ids[row["entity"], row["old_id"]] = row["new_id"]
            self.hashes[row["entity"], row["old_id"]] = row["source_hash"]

    def new_id(self, entity: str, old_id: str) -> UUID | None:
        return self.ids.get((entity, old_id))

    def reject(self, entity: str, old_id: str, reason: str, detail: str = "") -> None:
        self.report.problems.append(Problem(entity, old_id, "rejected", reason, detail))
        self.report.count(entity, "rejected")

    def already(self, entity: str, old_id: str, source_hash: str) -> bool:
        """True when this old row was migrated by an earlier run: it is left alone."""
        if (entity, old_id) not in self.ids:
            return False
        self.report.count(entity, "unchanged")
        if self.hashes[entity, old_id] != source_hash:
            self.report.problems.append(
                Problem(
                    entity,
                    old_id,
                    "warning",
                    "changed_in_source_after_migration",
                    "the destination row was left as it is",
                )
            )
        return True

    async def write(
        self, entity: str, old_id: str, source_hash: str, sql: str, *args: Any
    ) -> UUID | None:
        """Run one insert/update that returns the new row's id, in a savepoint.

        If the destination refuses the row (a constraint, a trigger), only that
        row is undone and it is reported with the name of the rule, not its values.
        """
        try:
            async with self.conn.transaction():
                new_id: UUID | None = await self.conn.fetchval(sql, *args)
                if new_id is None:
                    raise MigrationRefusedError("the destination row was not found")
                await self.conn.execute(
                    "insert into migration.id_map (entity, old_id, new_id, source_hash) "
                    "values ($1, $2, $3, $4)",
                    entity,
                    old_id,
                    new_id,
                    source_hash,
                )
        except asyncpg.PostgresError as exc:
            rule = getattr(exc, "constraint_name", None) or f"SQLSTATE {exc.sqlstate}"
            self.reject(entity, old_id, "refused_by_destination", str(rule))
            return None
        except MigrationRefusedError:
            self.reject(entity, old_id, "refused_by_destination", "row not found")
            return None
        self.ids[entity, old_id] = new_id
        self.hashes[entity, old_id] = source_hash
        self.report.count(entity, "migrated")
        return new_id

    # -- one method per kind of row ------------------------------------------

    async def students(self, plan: Plan) -> None:
        for s in plan.students:
            if self.already("student", s.old_id, s.hash):
                continue
            # The profile exists already: Supabase Auth's sign-up trigger made
            # it. Old passwords are not copied, so the student must choose one.
            await self.write(
                "student",
                s.old_id,
                s.hash,
                """
                update app.profiles
                set full_name = $2, phone = $3, must_change_password = true,
                    status = case when $4 then 'blocked'::app.account_status else status end,
                    blocked_at = case when $4 then now() else blocked_at end,
                    blocked_reason = case when $4 then $5 else blocked_reason end
                where id = $1
                returning id
                """,
                s.new_id,
                s.full_name,
                s.phone,
                s.blocked,
                BLOCKED_REASON,
            )

    async def enrollments(self, plan: Plan) -> None:
        for e in plan.enrollments:
            if self.already("enrollment", e.old_id, e.hash):
                continue
            user = self.new_id("student", e.student)
            if user is None:
                self.reject("enrollment", e.old_id, "student_not_migrated")
                continue
            course = self.destination.courses[e.course]
            if await self.conn.fetchval(
                "select 1 from app.enrollments where user_id = $1 and course_id = $2", user, course
            ):
                # Made in the new app before the migration. It is not overwritten.
                self.reject("enrollment", e.old_id, "already_in_destination")
                continue
            await self.write(
                "enrollment",
                e.old_id,
                e.hash,
                """
                insert into app.enrollments
                  (user_id, course_id, status, fee_amount, starts_on, access_until, next_due_on)
                values ($1, $2, $3::app.enrollment_status, $4, $5, $6, $7)
                returning id
                """,
                user,
                course,
                e.status,
                e.fee,
                e.starts_on,
                e.access_until,
                e.next_due_on,
            )

    async def payments(self, plan: Plan) -> None:
        for p in plan.payments:
            if self.already("payment", p.old_id, p.hash):
                continue
            user = self.new_id("student", p.student)
            if user is None:
                self.reject("payment", p.old_id, "student_not_migrated")
                continue
            enrollment = self.new_id("enrollment", p.enrollment) if p.enrollment else None
            if p.enrollment and enrollment is None:
                self.report.problems.append(
                    Problem("payment", p.old_id, "warning", "course_without_enrollment")
                )
            # Payments are only ever added. paid_on is the day the old app
            # recorded; nothing in the new schema forbids an earlier day.
            await self.write(
                "payment",
                p.old_id,
                p.hash,
                """
                insert into app.payments (user_id, enrollment_id, amount, mode, paid_on, note)
                values ($1, $2, $3, $4::app.payment_mode, $5, $6)
                returning id
                """,
                user,
                enrollment,
                p.amount,
                p.mode,
                p.paid_on,
                p.note,
            )

    async def lessons(self, plan: Plan) -> None:
        for lesson in plan.lessons:
            if self.already("content", lesson.old_id, lesson.hash):
                continue
            new_id = await self.write(
                "content",
                lesson.old_id,
                lesson.hash,
                """
                with made as (
                  insert into app.lessons (module_id, level, title, body, sort_order, is_published)
                  values ($1, $2::app.level, $3, $4, $5, $6)
                  returning id
                ), linked as (
                  insert into app.lesson_assets (lesson_id, kind, title, external_url)
                  select id, 'link', $3, $7::text from made where $7::text is not null
                )
                select id from made
                """,
                self.destination.modules[lesson.course, lesson.module],
                lesson.level,
                lesson.title,
                lesson.body,
                lesson.sort_order,
                lesson.published,
                lesson.link,
            )
            if new_id is None:
                plan.files[:] = [
                    f for f in plan.files if (f.entity, f.old_id) != ("content", lesson.old_id)
                ]

    async def library(self, plan: Plan) -> None:
        for item in plan.library:
            if self.already("library_item", item.old_id, item.hash):
                continue
            await self.write(
                "library_item",
                item.old_id,
                item.hash,
                """
                insert into app.library_items
                  (kind, title, url, author, description, is_published, created_at)
                values ($1::app.library_kind, $2, $3, $4, $5, $6, coalesce($7, now()))
                returning id
                """,
                item.kind,
                item.title,
                item.url,
                item.author,
                item.description,
                item.published,
                item.created_at,
            )

    async def quizzes(self, plan: Plan) -> None:
        for quiz in plan.quizzes:
            if self.already("quiz", quiz.old_id, quiz.hash):
                continue
            await self.write(
                "quiz",
                quiz.old_id,
                quiz.hash,
                """
                insert into app.quizzes
                  (course_id, level, title, starts_at, ends_at, duration_minutes, is_published)
                values ($1, $2::app.level, $3, $4, $5, $6, $7)
                returning id
                """,
                self.destination.courses[quiz.course],
                quiz.level,
                quiz.title,
                quiz.starts_at,
                quiz.ends_at,
                quiz.duration_minutes,
                quiz.published,
            )
        for question in plan.questions:
            if self.already("quiz_question", question.old_id, question.hash):
                continue
            quiz_id = self.new_id("quiz", question.quiz)
            if quiz_id is None:
                self.reject("quiz_question", question.old_id, "quiz_not_migrated")
                continue
            # The answer goes to quiz_answer_keys, the table students cannot read.
            await self.write(
                "quiz_question",
                question.old_id,
                question.hash,
                """
                with made as (
                  insert into app.quiz_questions (quiz_id, position, prompt, options)
                  values ($1, $2, $3, $4::text::jsonb)
                  returning id
                ), keyed as (
                  insert into app.quiz_answer_keys (question_id, correct_index)
                  select id, $5::smallint from made
                )
                select id from made
                """,
                quiz_id,
                question.position,
                question.prompt,
                json.dumps(list(question.options)),
                question.correct_index,
            )
        for attempt in plan.attempts:
            if self.already("quiz_attempt", attempt.old_id, attempt.hash):
                continue
            quiz_id = self.new_id("quiz", attempt.quiz)
            user = self.new_id("student", attempt.student)
            if quiz_id is None or user is None:
                self.reject(
                    "quiz_attempt",
                    attempt.old_id,
                    "quiz_not_migrated" if quiz_id is None else "student_not_migrated",
                )
                continue
            # Score, total and time are the old app's own figures, copied as
            # they are. deadline_at is left to the table's trigger, which for
            # the owner role works it out from the quiz without touching the
            # start time.
            await self.write(
                "quiz_attempt",
                attempt.old_id,
                attempt.hash,
                """
                insert into app.quiz_attempts
                  (quiz_id, user_id, started_at, submitted_at, score, total, time_seconds)
                values ($1, $2, $3, $4, $5, $6, $7)
                returning id
                """,
                quiz_id,
                user,
                attempt.started_at,
                attempt.submitted_at,
                attempt.score,
                attempt.total,
                attempt.time_seconds,
            )

    async def submissions(self, plan: Plan) -> None:
        placement = self.destination.courses.get("campus-placement")
        for s in plan.submissions:
            if self.already("submission", s.old_id, s.hash):
                continue
            user = self.new_id("student", s.student)
            if user is None:
                self.reject("submission", s.old_id, "student_not_migrated")
                new_id = None
            else:
                new_id = await self.write(
                    "submission",
                    s.old_id,
                    s.hash,
                    """
                    insert into app.submissions
                      (user_id, kind, course_id, storage_key, original_name, content_type, url,
                       status, feedback, reviewed_at, created_at)
                    values ($1, $2::app.submission_kind, $3, $4, $5, $6, $7,
                            $8::app.submission_status, $9, $10, coalesce($11, now()))
                    returning id
                    """,
                    user,
                    s.kind,
                    placement,
                    s.storage_key,
                    s.original_name,
                    s.content_type,
                    s.url,
                    s.status,
                    s.feedback,
                    s.reviewed_at,
                    s.created_at,
                )
            if new_id is None:
                plan.files[:] = [
                    f for f in plan.files if (f.entity, f.old_id) != ("submission", s.old_id)
                ]

    async def reconcile_payments(self, plan: Plan) -> None:
        """Per student: the old payments that are migrated add up to exactly
        what the destination holds for them. Otherwise stop, and write nothing.

        A payment that changed in the source after an earlier run is left out
        on both sides: it was reported, and the destination row was not touched.
        """
        compared = [
            p
            for p in plan.payments
            if self.new_id("payment", p.old_id) is not None
            and self.hashes["payment", p.old_id] == p.hash
        ]
        expected = payment_totals(compared)
        rows = await self.conn.fetch(
            """
            select s.old_id as student, sum(p.amount) as total
            from migration.id_map m
            join app.payments p on p.id = m.new_id
            join migration.id_map s on s.entity = 'student' and s.new_id = p.user_id
            where m.entity = 'payment' and m.old_id = any($1::text[])
            group by s.old_id
            """,
            [p.old_id for p in compared],
        )
        actual = {r["student"]: Decimal(r["total"]) for r in rows}
        wrong = [
            student
            for student in set(expected) | set(actual)
            if expected.get(student, Decimal(0)) != actual.get(student, Decimal(0))
        ]
        if wrong:
            raise MigrationRefusedError(
                f"Payments do not add up for {len(wrong)} students (old ids: "
                + ", ".join(sorted(wrong)[:20])
                + "). Nothing was written."
            )
        self.report.payments_source_total = sum(expected.values(), Decimal("0.00"))
        self.report.payments_migrated_total = sum(actual.values(), Decimal("0.00"))
        self.report.students_reconciled = len(actual)


def resolve_auth_map(
    source: Source,
    destination: Destination,
    given: Mapping[str, str],
    known: Mapping[str, UUID],
    *,
    match_by_email: bool,
) -> dict[str, UUID]:
    """Old student id -> sign-in account in the destination.

    In order: what an earlier run already used, the --auth-map file, and with
    --match-auth-by-email an account in the destination with the same email.
    """
    resolved: dict[str, UUID] = dict(known)
    for old_id, new_id in given.items():
        try:
            resolved.setdefault(str(old_id), UUID(str(new_id)))
        except ValueError:
            raise MigrationRefusedError(
                "The auth map must be a JSON object of old id -> new user id (UUIDs)."
            ) from None
    if match_by_email:
        by_email = {profile.email: new_id for new_id, profile in destination.profiles.items()}
        for old_id, email in student_emails(source).items():
            if old_id not in resolved and email in by_email:
                resolved[old_id] = by_email[email]
    return resolved


async def migrate(
    source: Source,
    conn: asyncpg.Connection[Any],
    *,
    auth_map: Mapping[str, str] | None = None,
    match_by_email: bool = False,
    dry_run: bool = True,
    today: dt.date | None = None,
) -> Report:
    """Check the old rows and write them into the destination in one transaction.

    With `dry_run` (the default) the transaction is rolled back at the end:
    the destination is exactly as it was, and the report says what a real run
    would do.
    """
    report = Report(dry_run=dry_run)
    report.counts = {
        entity: {"source": 0, "migrated": 0, "unchanged": 0, "rejected": 0, "warnings": 0}
        for entity in ENTITIES
    }
    transaction = conn.transaction()
    await transaction.start()
    try:
        # Fail instead of silently skipping rows if this role is subject to
        # row-level security. For this transaction only.
        await conn.execute("set local row_security = off")
        await conn.execute(BOOKKEEPING)
        # One migration at a time.
        await conn.execute("lock table migration.id_map in exclusive mode")
        destination = await read_destination(conn)
        writer = _Writer(conn, destination, report)
        await writer.load_map()
        known = {old: new for (entity, old), new in writer.ids.items() if entity == "student"}
        resolved = resolve_auth_map(
            source, destination, auth_map or {}, known, match_by_email=match_by_email
        )
        plan = build_plan(source, destination, resolved, today or dt.datetime.now(KOLKATA).date())
        for entity, count in plan.source_counts.items():
            report.counts[entity]["source"] = count
        for problem in plan.problems:
            report.problems.append(problem)
            if problem.severity == "rejected":
                report.count(problem.entity, "rejected")

        await writer.students(plan)
        await writer.enrollments(plan)
        await writer.payments(plan)
        await writer.lessons(plan)
        await writer.library(plan)
        await writer.quizzes(plan)
        await writer.submissions(plan)
        await writer.reconcile_payments(plan)

        for problem in report.problems:
            if problem.severity == "warning":
                report.count(problem.entity, "warnings")
        report.files = [f.as_json() for f in plan.files]
        summary = {
            e: {k: v for k, v in c.items() if k != "warnings"} for e, c in report.counts.items()
        }
        await conn.execute(
            "insert into migration.runs (counts) values ($1::text::jsonb)", json.dumps(summary)
        )
        if sum(c["migrated"] for c in report.counts.values()):
            await conn.execute(
                "insert into app.audit_log (action, details) "
                "values ('old_data.migrated', $1::text::jsonb)",
                json.dumps({"via": "command line", "counts": summary}),
            )
    except BaseException:
        await transaction.rollback()
        raise
    if dry_run:
        await transaction.rollback()
    else:
        await transaction.commit()
    return report


# ---------------------------------------------------------------------------
# Command line
# ---------------------------------------------------------------------------


def host_of(url: str) -> str:
    return urlsplit(url).hostname or "local socket"


def check_source(url: str, env: Mapping[str, str], *, allow_production: bool) -> str:
    """The source's host. The live project is refused unless explicitly allowed."""
    parts = urlsplit(url)
    live_ref = env.get("PRODUCTION_SUPABASE_REF", "").strip()
    if (
        live_ref
        and (live_ref in (parts.hostname or "") or live_ref in (parts.username or ""))
        and not allow_production
    ):
        raise MigrationRefusedError(
            "Refusing to read from the live project. Restore its dump into a scratch database "
            "and use that as --source. If you have decided to read the live project directly, "
            "pass --source-is-production (it is still only read)."
        )
    return host_of(url)


def print_report(report: Report) -> None:
    print(
        "DRY RUN: nothing was written. A real run would do this:"
        if report.dry_run
        else "Done. Written to the destination:"
    )
    print(
        f"  {'':15} {'source':>7} {'migrated':>9} {'unchanged':>10} {'rejected':>9} {'warnings':>9}"
    )
    for entity, c in report.counts.items():
        print(
            f"  {entity:15} {c['source']:>7} {c['migrated']:>9} {c['unchanged']:>10} "
            f"{c['rejected']:>9} {c['warnings']:>9}"
        )
    print(
        f"Payments: {report.payments_migrated_total} in the destination for "
        f"{report.students_reconciled} students with payments; matches the old payments row by row "
        f"({report.payments_source_total})."
    )
    grouped = Counter((p.severity, p.entity, p.reason) for p in report.problems)
    if grouped:
        print("Not migrated (rejected) and worth a look (warning), by reason:")
        for (severity, entity, reason), count in sorted(grouped.items()):
            print(f"  {severity:8} {entity:15} {reason:36} {count}")
        print("  The old id of every such row is in the --report file.")
    print(f"Files still to copy from the old storage: {len(report.files)}")


def print_auth(result: AuthCreation) -> None:
    print("DRY RUN: no account was created." if result.dry_run else "Sign-in accounts:")
    print(f"  created: {result.created}")
    if result.dry_run:
        print(f"  would be created: {result.would_create}")
    print(f"  already in the map: {result.already_mapped}")
    print(
        f"  email already has an account (use --match-auth-by-email): {len(result.already_exists)}"
    )
    print(f"  skipped, no usable unique email or an admin: {result.skipped}")
    for old_id, code in result.failed:
        print(f"  failed {old_id}: {code}")


def read_json_file(path: Path) -> dict[str, str]:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise MigrationRefusedError(f"{path.name} could not be read as JSON.") from None
    if not isinstance(value, dict):
        raise MigrationRefusedError(f"{path.name} must hold a JSON object.")
    return {str(k): str(v) for k, v in value.items()}


def write_private(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    path.chmod(0o600)


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("--source", help="URL of the database holding the old data")
    parser.add_argument("--source-schema", default="public")
    parser.add_argument("--dry-run", action="store_true", help="the default: write nothing")
    parser.add_argument(
        "--i-understand-this-writes",
        action="store_true",
        help="really write to the destination (or really create accounts)",
    )
    parser.add_argument("--auth-map", type=Path, help="JSON file: old student id -> new user id")
    parser.add_argument(
        "--match-auth-by-email",
        action="store_true",
        help="for students not in the map, use the destination account with the same email",
    )
    parser.add_argument("--report", type=Path, help="write the full report (old ids) here")
    parser.add_argument("--files-manifest", type=Path, help="write the list of files to copy here")
    parser.add_argument(
        "--create-auth-users",
        action="store_true",
        help="instead of migrating: create the sign-in accounts and write --auth-map-out",
    )
    parser.add_argument("--auth-map-out", type=Path)
    parser.add_argument("--production", action="store_true", help="the destination is live")
    parser.add_argument(
        "--source-is-production", action="store_true", help="the source is the live project"
    )
    return parser.parse_args(argv)


class SupabaseAccounts:
    """Creates sign-in accounts through the Supabase Auth admin API of the NEW project."""

    def __init__(self, url: str, secret_key: str) -> None:
        self._client = httpx.AsyncClient(
            base_url=f"{url}/auth/v1/admin",
            headers={"apikey": secret_key, "Authorization": f"Bearer {secret_key}"},
            timeout=httpx.Timeout(10.0),
        )

    async def create_user(self, email: str, password: str, full_name: str) -> UUID:
        try:
            response = await self._client.post(
                "/users",
                json={
                    "email": email,
                    "password": password,
                    # The academy vouches for the address, so no confirmation email.
                    "email_confirm": True,
                    "user_metadata": {"full_name": full_name},
                },
            )
        except httpx.HTTPError as exc:
            raise AuthAdminError("auth_unreachable") from exc
        if not response.is_success:
            code = "auth_error"
            try:
                body = response.json()
                code = str(body.get("error_code") or body.get("code") or code)
            except ValueError:
                pass
            raise AuthAdminError(code)
        return UUID(response.json()["id"])

    async def aclose(self) -> None:
        await self._client.aclose()


def build_auth_client(env: Mapping[str, str], *, allow_production: bool) -> SupabaseAccounts:
    """For the NEW project, from SUPABASE_URL and SUPABASE_SECRET_KEY."""
    url = env.get("SUPABASE_URL", "").strip().rstrip("/")
    key = env.get("SUPABASE_SECRET_KEY", "").strip()
    if not url or not key:
        raise MigrationRefusedError("SUPABASE_URL and SUPABASE_SECRET_KEY are not set.")
    live_ref = env.get("PRODUCTION_SUPABASE_REF", "").strip()
    if live_ref and live_ref in url and not allow_production:
        raise MigrationRefusedError(
            "Refusing to create accounts in the live project. Pass --production if you mean it."
        )
    print(f"Creating accounts at: {urlsplit(url).hostname}")
    return SupabaseAccounts(url, key)


async def run_create_auth_users(
    args: argparse.Namespace,
    env: Mapping[str, str],
    source: Source,
    client: AuthCreator | None,
) -> int:
    if args.auth_map_out is None:
        raise MigrationRefusedError("--create-auth-users needs --auth-map-out <file>.")
    existing = read_json_file(args.auth_map_out) if args.auth_map_out.is_file() else {}
    dry_run = not args.i_understand_this_writes
    owned: SupabaseAccounts | None = None
    if not dry_run and client is None:
        owned = build_auth_client(env, allow_production=args.production)
        client = owned
    try:
        result = await create_auth_users(source, client, existing, dry_run=dry_run)
    finally:
        if owned is not None:
            await owned.aclose()
    if not dry_run:
        write_private(args.auth_map_out, result.mapping)
        print(f"Map written to {args.auth_map_out} (old id -> new user id).")
    print_auth(result)
    return 1 if result.failed else 0


async def main(  # noqa: PLR0911 - one exit code per refusal
    argv: list[str] | None = None,
    env: Mapping[str, str] | None = None,
    auth_client: AuthCreator | None = None,
) -> int:
    args = parse_args(argv)
    if env is None:
        load_env_file()
        env = os.environ
    if args.dry_run and args.i_understand_this_writes:
        print("Choose one of --dry-run and --i-understand-this-writes.", file=sys.stderr)
        return 2
    dry_run = not args.i_understand_this_writes
    source_url = args.source or env.get("OLD_DATABASE_URL")
    if not source_url:
        print("Give --source <old database url> or set OLD_DATABASE_URL.", file=sys.stderr)
        return 2
    try:
        print(
            "Source (read only) host: "
            f"{check_source(source_url, env, allow_production=args.source_is_production)}"
        )
        if args.create_auth_users:
            async with open_source(source_url) as old:
                source = await read_source(old, args.source_schema)
            return await run_create_auth_users(args, env, source, auth_client)

        destination_url = env.get("MIGRATION_DATABASE_URL")
        if not destination_url:
            print("MIGRATION_DATABASE_URL (the destination) is not set.", file=sys.stderr)
            return 2
        # Same check as scripts.migrate: prints the host, refuses the live project.
        print(f"Destination host: {target(destination_url, args.production)}")
        if destination_url == source_url:
            raise MigrationRefusedError("The source and the destination are the same database.")
        given = read_json_file(args.auth_map) if args.auth_map else {}
        async with open_source(source_url) as old:
            source = await read_source(old, args.source_schema)
        conn = await asyncpg.connect(destination_url, statement_cache_size=0, timeout=20)
        try:
            report = await migrate(
                source,
                conn,
                auth_map=given,
                match_by_email=args.match_auth_by_email,
                dry_run=dry_run,
            )
        finally:
            await conn.close()
    except MigrationRefusedError as exc:
        print(f"Refused: {exc}", file=sys.stderr)
        return 1
    except (asyncpg.PostgresError, OSError) as exc:
        # A database message can quote a row; name the kind of error only.
        print(f"Failed, nothing was written: {type(exc).__name__}.", file=sys.stderr)
        return 1
    report.source_host = host_of(source_url)
    report.destination_host = host_of(destination_url)
    print_report(report)
    if args.report:
        write_private(args.report, report.as_json())
        print(f"Report: {args.report}")
    if args.files_manifest:
        write_private(args.files_manifest, report.files)
        print(f"Files to copy: {args.files_manifest} (holds file names: keep it private)")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
