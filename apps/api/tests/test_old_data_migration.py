"""The old-data migration, on a copy of old data.

`tests/fixtures/old_schema` rebuilds the old app's database (schema.sql) with
a small invented data set (data.sql) in a throwaway local database. The
destination is a second throwaway database with the real migrations applied.
"""

from __future__ import annotations

import datetime as dt
import json
import os
from collections import Counter
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from decimal import Decimal
from pathlib import Path
from typing import Any
from uuid import UUID

import asyncpg
import pytest

from app.core.old_data import (
    Destination,
    DestinationProfile,
    Source,
    amount_of,
    build_plan,
    create_auth_users,
    date_of,
    options_of,
    timestamp_of,
)
from app.core.old_data import Invalid as InvalidValue
from app.integrations.supabase_admin import AuthAdminError
from scripts import migrate_old_data
from scripts.migrate_old_data import (
    MigrationRefusedError,
    Report,
    migrate,
    open_source,
    read_source,
)
from tests.test_backup_restore import scratch_database

FIXTURES = Path(__file__).parent / "fixtures" / "old_schema"
TODAY = dt.date(2026, 12, 23)


def sid(number: int) -> str:
    return f"00000000-0000-4000-8000-{number:012d}"


# Old student ids, by what must happen to them.
MIGRATED_STUDENTS = {sid(n) for n in (1, 2, 3, 7, 8, 11, 12)}

EXPECTED_COUNTS = {
    # entity: (source, migrated, rejected)
    "student": (12, 7, 5),
    "enrollment": (13, 7, 6),
    "payment": (13, 6, 7),
    "content": (8, 5, 3),
    "library_item": (4, 2, 2),
    "quiz": (5, 2, 3),
    "quiz_question": (9, 4, 5),
    "quiz_attempt": (8, 4, 4),
    "submission": (8, 3, 5),
}

# Every bad row of the fixture and the reason it must be reported with.
EXPECTED_REJECTED = {
    ("student", sid(4)): "missing_email",
    ("student", sid(5)): "duplicate_email",
    ("student", sid(6)): "duplicate_email",
    ("student", sid(9)): "no_auth_user",
    ("student", sid(10)): "is_admin_account",
    ("enrollment", f"{sid(4)}:communication"): "student_not_migrated",
    ("enrollment", f"{sid(5)}:communication"): "student_not_migrated",
    ("enrollment", f"{sid(7)}:verbal-ability"): "negative_fee",
    ("enrollment", f"{sid(9)}:spoken-english"): "student_not_migrated",
    ("enrollment", f"{sid(12)}:german"): "unknown_course",
    ("enrollment", f"{sid(99)}:spoken-english"): "unknown_student",
    ("payment", sid(105)): "unknown_student",
    ("payment", sid(106)): "non_positive_amount",
    ("payment", sid(107)): "non_positive_amount",
    ("payment", sid(108)): "bad_date",
    ("payment", sid(109)): "bad_date",
    ("payment", sid(112)): "student_not_migrated",
    ("payment", sid(113)): "bad_amount",
    ("content", sid(205)): "unknown_topic",
    ("content", sid(206)): "unknown_level",
    ("content", sid(208)): "bad_title",
    ("library_item", sid(403)): "link_not_https",
    ("library_item", sid(404)): "unknown_kind",
    ("quiz", "2"): "unknown_course",
    ("quiz", "3"): "bad_date",
    ("quiz", "5"): "bad_duration",
    ("quiz_question", "21"): "quiz_not_migrated",
    ("quiz_question", "42"): "unknown_answer",
    ("quiz_question", "43"): "bad_options",
    ("quiz_question", "44"): "duplicate_position",
    ("quiz_question", "91"): "unknown_quiz",
    ("quiz_attempt", "104"): "student_not_migrated",
    ("quiz_attempt", "105"): "unknown_student",
    ("quiz_attempt", "106"): "quiz_not_migrated",
    ("quiz_attempt", "107"): "bad_score",
    ("submission", sid(303)): "bad_linkedin_url",
    ("submission", sid(304)): "bad_linkedin_url",
    ("submission", sid(305)): "missing_file",
    ("submission", sid(306)): "unknown_kind",
    ("submission", sid(307)): "unknown_student",
}

EXPECTED_WARNINGS = {
    ("student", sid(7), "duplicate_phone"),
    ("student", sid(8), "duplicate_phone"),
    ("student", sid(11), "phone_not_migrated"),
    ("enrollment", f"{sid(8)}:communication", "expired_without_end_date"),
    ("payment", sid(110), "mode_mapped_to_other"),
    ("payment", sid(111), "course_without_enrollment"),
    ("content", sid(207), "link_not_https"),
    ("quiz", "4", "has_rejected_questions"),
    ("quiz_attempt", "103", "not_submitted"),
}

# Words that must never be printed or written to the report.
PERSONAL = ("example.test", "Student One", "Student Two", "9000000", "old-hash", "Resume.pdf")


class FakeAuth:
    """Stands in for the Supabase Auth admin API of the new project: creating
    a user inserts into the destination's auth.users, whose trigger makes the
    profile, exactly as on Supabase."""

    def __init__(self, dsn: str, refuse: set[str] | None = None) -> None:
        self.dsn = dsn
        self.refuse = refuse or set()
        self.passwords: list[str] = []
        self.banned: set[str] = set()
        self.calls = 0

    async def create_user(
        self, email: str, password: str, full_name: str, *, banned: bool = False
    ) -> UUID:
        self.calls += 1
        if email in self.refuse:
            raise AuthAdminError("over_request_rate_limit")
        conn = await asyncpg.connect(self.dsn)
        try:
            user_id: UUID = await conn.fetchval(
                "insert into auth.users (email, raw_user_meta_data) "
                "values ($1, jsonb_build_object('full_name', $2::text)) returning id",
                email,
                full_name,
            )
        except asyncpg.UniqueViolationError:
            raise AuthAdminError("email_exists") from None
        finally:
            await conn.close()
        self.passwords.append(password)
        if banned:
            self.banned.add(email)
        return user_id


@asynccontextmanager
async def old_database(admin_url: str) -> AsyncIterator[str]:
    """A throwaway database holding the reconstructed old schema and its data."""
    async with scratch_database(admin_url, migrated=False) as dsn:
        conn = await asyncpg.connect(dsn)
        try:
            await conn.execute((FIXTURES / "schema.sql").read_text())
            await conn.execute((FIXTURES / "data.sql").read_text())
        finally:
            await conn.close()
        yield dsn


async def load_source(dsn: str) -> Source:
    async with open_source(dsn) as conn:
        return await read_source(conn)


async def snapshot(dsn: str, schemas: tuple[str, ...]) -> dict[str, tuple[int, str]]:
    """Row count and content hash of every table of the schemas, and which tables exist."""
    conn = await asyncpg.connect(dsn)
    try:
        result: dict[str, tuple[int, str]] = {}
        for row in await conn.fetch(
            "select n.nspname as schema, c.relname as name from pg_class c "
            "join pg_namespace n on n.oid = c.relnamespace "
            "where n.nspname = any($1) and c.relkind = 'r' order by 1, 2",
            list(schemas),
        ):
            name = f'"{row["schema"]}"."{row["name"]}"'
            found = await conn.fetchrow(
                f"select count(*) as n, coalesce(md5(string_agg(t::text, E'\\n' "
                f"order by t::text collate \"C\")), '') as h from {name} t"
            )
            assert found is not None
            result[name] = (found["n"], found["h"])
        return result
    finally:
        await conn.close()


async def confirmable_accounts(new: str) -> None:
    """Supabase's auth.users says when an email was confirmed; the stand-in
    schema of the tests has no such column until this adds it."""
    conn = await asyncpg.connect(new)
    try:
        await conn.execute(
            "alter table auth.users add column if not exists email_confirmed_at timestamptz"
        )
    finally:
        await conn.close()


async def existing_account(new: str, email: str, *, confirmed: bool = True) -> UUID:
    """An account somebody made in the new project before the migration."""
    await confirmable_accounts(new)
    conn = await asyncpg.connect(new)
    try:
        user_id: UUID = await conn.fetchval(
            "insert into auth.users (email, email_confirmed_at) "
            "values ($1, case when $2 then now() end) returning id",
            email,
            confirmed,
        )
        return user_id
    finally:
        await conn.close()


async def matched_by_email(new: str) -> dict[str, str]:
    """Old id -> new user id of the two accounts prepare_accounts leaves to be
    found by email: what an operator who has checked them approves."""
    conn = await asyncpg.connect(new)
    try:
        rows = await conn.fetch(
            "select email, id from auth.users where email = any($1)",
            ["student2@example.test", "student12@example.test"],
        )
    finally:
        await conn.close()
    ids = {r["email"]: str(r["id"]) for r in rows}
    return {sid(2): ids["student2@example.test"], sid(12): ids["student12@example.test"]}


async def prepare_accounts(old: str, new: str) -> dict[str, str]:
    """Create the sign-in accounts for the old students in the destination, the
    way the operator does it, leaving two to be found by email and one out."""
    # Student 2 already has an account in the new project (created by hand),
    # and so does student 12: both must be matched by email, not created twice.
    for email in ("student2@example.test", "student12@example.test"):
        await existing_account(new, email)
    source = await load_source(old)
    # Student 9's account cannot be created (the fake refuses): no_auth_user.
    fake = FakeAuth(new, refuse={"student9@example.test"})
    result = await create_auth_users(source, fake, {}, dry_run=False)
    assert result.created == 5
    # Student 3 was blocked in the old app: the account cannot sign in.
    assert fake.banned == {"student3@example.test"} and result.created_banned == 1
    assert sorted(result.already_exists) == [sid(2), sid(12)]
    assert result.failed == [(sid(9), "over_request_rate_limit")]
    assert result.skipped == 4  # no email, the duplicate pair, the admin
    return result.mapping


def by_reason(report: Report, severity: str) -> dict[tuple[str, str], list[str]]:
    found: dict[tuple[str, str], list[str]] = {}
    for p in report.problems:
        if p.severity == severity:
            found.setdefault((p.entity, p.old_id), []).append(p.reason)
    return found


def check_report(report: Report, *, migrated: bool) -> None:
    for entity, (source, moved, rejected) in EXPECTED_COUNTS.items():
        counts = report.counts[entity]
        assert counts["source"] == source, entity
        assert counts["rejected"] == rejected, entity
        assert counts["migrated" if migrated else "unchanged"] == moved, entity
        assert counts["unchanged" if migrated else "migrated"] == 0, entity
        # Every old row is accounted for: moved, already there, or reported.
        assert counts["migrated"] + counts["unchanged"] + counts["rejected"] == source, entity
    rejected_rows = by_reason(report, "rejected")
    assert {key: reasons[0] for key, reasons in rejected_rows.items()} == EXPECTED_REJECTED
    assert all(len(reasons) == 1 for reasons in rejected_rows.values())
    warnings = {(p.entity, p.old_id, p.reason) for p in report.problems if p.severity == "warning"}
    assert warnings == EXPECTED_WARNINGS
    assert report.payments_migrated_total == Decimal("30000.50")
    assert report.payments_source_total == Decimal("30000.50")
    assert len(report.files) == 3


# ---------------------------------------------------------------------------
# Pure checks
# ---------------------------------------------------------------------------


def test_values_are_read_strictly() -> None:
    assert date_of("2026-07-01", "d") == dt.date(2026, 7, 1)
    assert date_of("2026-07-01T10:00:00+05:30", "d") == dt.date(2026, 7, 1)
    assert date_of(None, "d") is None and date_of("  ", "d") is None
    for bad in ("31/12/2026", "2026-13-01", "soon", "2026-02-30"):
        with pytest.raises(InvalidValue) as caught:
            date_of(bad, "paid_on")
        assert caught.value.reason == "bad_date"
    assert timestamp_of("2026-11-01T12:35:00+00:00", "t") == dt.datetime(
        2026, 11, 1, 12, 35, tzinfo=dt.UTC
    )
    with pytest.raises(InvalidValue):
        timestamp_of("yesterday", "t")
    with pytest.raises(InvalidValue):
        timestamp_of("0202-11-01T12:35:00+00:00", "t")

    assert amount_of(Decimal("5000.50"), "a") == Decimal("5000.50")
    assert amount_of("12", "a") == Decimal("12.00")
    assert amount_of(-3, "a") == Decimal("-3.00")  # the sign is judged by the caller
    for bad in (None, "", "abc", "1.005", "NaN", "Infinity", True, "99999999999"):
        with pytest.raises(InvalidValue):
            amount_of(bad, "a")

    assert options_of(["a ", "b"]) == ("a", "b")
    assert options_of('["a", "b", "c", "d"]') == ("a", "b", "c", "d")
    for bad in (None, "x", [], ["one"], ["a", ""], ["a", 2], ["a"] * 7, {"a": "b"}):
        with pytest.raises(InvalidValue):
            options_of(bad)


def _destination(profiles: dict[UUID, DestinationProfile]) -> Destination:
    course = UUID(int=1)
    return Destination(
        courses={"spoken-english": course},
        course_titles={"spoken english": "spoken-english"},
        modules={("spoken-english", "tenses"): UUID(int=2)},
        profiles=profiles,
    )


def test_plan_reports_each_kind_of_bad_row_without_a_database() -> None:
    new = {n: UUID(int=100 + n) for n in range(1, 8)}
    profiles = {new[n]: DestinationProfile(f"s{n}@example.test", "user") for n in range(1, 8)}
    profiles[new[5]] = DestinationProfile("s5@example.test", "admin")
    profiles[new[6]] = DestinationProfile("other@example.test", "user")

    def student(n: int, **extra: Any) -> dict[str, Any]:
        return {
            "id": f"s{n}",
            "full_name": f"Person {n}",
            "email": f"s{n}@example.test",
            "status": "active",
            **extra,
        }

    source = Source(
        students=[
            student(1, access_till="2026-01-31", created_at="2026-06-01T00:00:00+00:00"),
            student(2, status="graduated"),
            student(3, access_till="31-01-2026"),
            student(4, full_name="x" * 121),
            student(5),  # the destination account is an admin
            student(6),  # the destination account has another email
            student(7),  # mapped to an account that does not exist
            student(8),  # mapped to the same account as student 1
            student(9, email="not-an-email"),
        ],
        enrollments=[
            {"student_id": "s1", "course": "Spoken English", "fee": "1500.00"},
            {"student_id": "s1", "course": "spoken-english", "fee": 10},
        ],
        payments=[
            {"id": "p1", "student_id": "s1", "amount": 10, "mode": "upi", "paid_on": "2026-06-01"},
            {"id": "p1", "student_id": "s1", "amount": 10, "mode": "upi", "paid_on": "2026-06-01"},
            {"id": "p2", "student_id": "s1", "amount": 10, "mode": "upi", "paid_on": None},
            {
                "id": "p3",
                "student_id": "s1",
                "amount": 10,
                "mode": "upi",
                "paid_on": "2026-06-01",
                "note": "n" * 501,
            },
            {
                "id": "p4",
                "student_id": "s1",
                "amount": "ten",
                "mode": "upi",
                "paid_on": "2026-06-01",
            },
        ],
        quizzes=[
            {
                "id": 1,
                "title": "Q",
                "course": "spoken-english",
                "level": "Basic",
                "starts_at": "2026-11-01T10:00:00+00:00",
                "ends_at": "2026-11-01T11:00:00+00:00",
                "duration_minutes": 10,
            },
        ],
        quiz_attempts=[
            {
                "id": 1,
                "quiz_id": 1,
                "student_id": "s1",
                "started_at": "2026-11-01T10:00:00+00:00",
                "submitted_at": "2026-11-01T10:05:00+00:00",
                "score": 1,
                "total": 2,
            },
            {
                "id": 2,
                "quiz_id": 1,
                "student_id": "s1",
                "started_at": "2026-11-01T10:00:00+00:00",
                "submitted_at": "2026-11-01T10:05:00+00:00",
                "score": 1,
                "total": 2,
            },
            {
                "id": 3,
                "quiz_id": 1,
                "student_id": "s1",
                "started_at": "2026-11-01T10:00:00+00:00",
                "submitted_at": "2026-11-01T09:00:00+00:00",
                "score": 1,
                "total": 2,
            },
            {
                "id": 4,
                "quiz_id": 1,
                "student_id": "s1",
                "started_at": "2026-11-01T10:00:00+00:00",
                "submitted_at": "2026-11-01T10:05:00+00:00",
                "score": None,
                "total": None,
            },
        ],
    )
    auth_map = {f"s{n}": new[n] for n in range(1, 7)}
    auth_map["s7"] = UUID(int=999)
    auth_map["s8"] = new[1]
    plan = build_plan(source, _destination(profiles), auth_map, TODAY)

    reasons = {(p.entity, p.old_id): p.reason for p in plan.problems if p.severity == "rejected"}
    assert reasons == {
        ("student", "s1"): "auth_user_mapped_twice",
        ("student", "s2"): "unknown_status",
        ("student", "s3"): "bad_date",
        ("student", "s4"): "name_too_long",
        ("student", "s5"): "destination_is_staff",
        ("student", "s6"): "auth_email_mismatch",
        ("student", "s7"): "auth_user_not_found",
        ("student", "s8"): "auth_email_mismatch",
        ("student", "s9"): "invalid_email",
        ("enrollment", "s1:spoken english"): "student_not_migrated",
        ("enrollment", "s1:spoken-english"): "student_not_migrated",
        ("payment", "p1"): "duplicate_id",
        ("payment", "p2"): "missing_date",
        ("payment", "p3"): "note_too_long",
        ("payment", "p4"): "bad_amount",
        ("quiz_attempt", "1"): "student_not_migrated",
        ("quiz_attempt", "2"): "student_not_migrated",
        ("quiz_attempt", "3"): "bad_date",
        ("quiz_attempt", "4"): "bad_score",
    }
    assert plan.students == []
    # No problem ever carries the content of a row.
    for problem in plan.problems:
        text = json.dumps(problem.as_json())
        assert "example.test" not in text and "Person" not in text

    # With student 1 mapped alone, the rest of the chain is planned.
    plan = build_plan(source, _destination(profiles), {"s1": new[1]}, TODAY)
    assert [s.old_id for s in plan.students] == ["s1"]
    assert [e.old_id for e in plan.enrollments] == ["s1:spoken english", "s1:spoken-english"]
    # No start date in the old data: the creation day, or the end date if earlier.
    assert plan.enrollments[0].starts_on == dt.date(2026, 1, 31)
    assert plan.enrollments[0].access_until == dt.date(2026, 1, 31)
    assert [a.old_id for a in plan.attempts] == ["1"]
    reasons = {(p.entity, p.old_id): p.reason for p in plan.problems if p.severity == "rejected"}
    assert reasons["quiz_attempt", "2"] == "duplicate_attempt"


async def test_creating_accounts_is_a_dry_run_by_default(admin_url: str) -> None:
    async with old_database(admin_url) as old, scratch_database(admin_url) as new:
        source = await load_source(old)
        fake = FakeAuth(new)
        result = await create_auth_users(source, fake, {})
        assert result.dry_run and fake.calls == 0
        assert result.would_create == 8 and result.created == 0 and result.mapping == {}

        result = await create_auth_users(source, fake, {sid(1): str(UUID(int=7))}, dry_run=False)
        assert result.already_mapped == 1 and result.created == 7 and fake.calls == 7
        # Random passwords, all different, and never an old hash.
        assert len(set(fake.passwords)) == 7
        assert all(len(p) >= 32 and "old-hash" not in p for p in fake.passwords)
        # Repeating the step creates nobody twice.
        again = await create_auth_users(source, fake, result.mapping, dry_run=False)
        assert again.created == 0 and again.already_mapped == 8 and fake.calls == 7


# ---------------------------------------------------------------------------
# The migration on a copy of old data
# ---------------------------------------------------------------------------


async def test_dry_run_passes_on_a_copy_of_old_data_and_writes_nothing(admin_url: str) -> None:
    async with old_database(admin_url) as old, scratch_database(admin_url) as new:
        auth_map = await prepare_accounts(old, new)
        source = await load_source(old)
        before_new = await snapshot(new, ("app", "auth", "migration", "supabase_migrations"))
        before_old = await snapshot(old, ("public", "auth"))

        conn = await asyncpg.connect(new)
        try:
            report = await migrate(
                source, conn, auth_map=auth_map, match_by_email=True, today=TODAY
            )
            assert await conn.fetchval("select to_regnamespace('migration')") is None
            # The two accounts found by email are listed for approval ...
            assert report.as_json()["auth_matches"] == {
                "to_approve": await matched_by_email(new),
                "approved": {},
                "not_used_email_unconfirmed": [],
            }
            # ... and without it a real run stops before writing anything.
            with pytest.raises(MigrationRefusedError, match="did not create"):
                await migrate(
                    source, conn, auth_map=auth_map, match_by_email=True, dry_run=False,
                    today=TODAY,
                )  # fmt: skip
            assert await conn.fetchval("select to_regnamespace('migration')") is None
        finally:
            await conn.close()

        assert report.dry_run
        check_report(report, migrated=True)
        # Nothing was written: every table of the destination is identical, and
        # the bookkeeping schema does not exist. The source is untouched too.
        assert (
            await snapshot(new, ("app", "auth", "migration", "supabase_migrations")) == before_new
        )
        assert await snapshot(old, ("public", "auth")) == before_old


async def test_real_run_then_second_run_changes_nothing(
    admin_url: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    async with old_database(admin_url) as old, scratch_database(admin_url) as new:
        auth_map = await prepare_accounts(old, new)
        map_file = tmp_path / "auth-map.json"
        map_file.write_text(json.dumps(auth_map))
        report_file = tmp_path / "report.json"
        files_file = tmp_path / "files.json"
        env = {"MIGRATION_DATABASE_URL": new, "OLD_DATABASE_URL": old}
        arguments = [
            "--auth-map", str(map_file), "--match-auth-by-email",
            "--report", str(report_file), "--files-manifest", str(files_file),
        ]  # fmt: skip
        before_old = await snapshot(old, ("public", "auth"))
        before_new = await snapshot(new, ("app",))
        capsys.readouterr()

        # The command's default is a dry run. It lists the two accounts it
        # found by email and did not create ...
        assert await migrate_old_data.main(arguments, env=env) == 0
        printed = capsys.readouterr().out
        assert "DRY RUN" in printed and "2 still to approve" in printed
        assert await snapshot(new, ("app",)) == before_new
        to_approve = json.loads(report_file.read_text())["auth_matches"]["to_approve"]
        assert to_approve == await matched_by_email(new)
        # ... and a real run refuses until somebody has approved them: all of
        # them, each with the account it was shown with.
        approved_file = tmp_path / "approved.json"
        approved_file.write_text(json.dumps({sid(2): to_approve[sid(2)], sid(12): sid(999)}))
        for extra in ([], ["--approve-matches", str(approved_file)]):
            code = await migrate_old_data.main(
                [*arguments, *extra, "--i-understand-this-writes"], env=env
            )
            captured = capsys.readouterr()
            assert code == 1 and "did not create" in captured.err
            assert sid(12) in captured.err and "example.test" not in captured.err
            assert await snapshot(new, ("app",)) == before_new
        approved_file.write_text(json.dumps(to_approve))
        arguments += ["--approve-matches", str(approved_file)]
        assert await migrate_old_data.main(arguments, env=env) == 0
        assert "0 still to approve" in capsys.readouterr().out
        dry = json.loads(report_file.read_text())
        assert dry["auth_matches"]["approved"] == to_approve

        # The real run.
        assert await migrate_old_data.main([*arguments, "--i-understand-this-writes"], env=env) == 0
        printed = capsys.readouterr().out
        assert "Done." in printed
        real = json.loads(report_file.read_text())
        # The dry run said exactly what the real run then did.
        assert {**dry, "mode": "write"} == real
        assert real["entities"]["payment"] == {
            "source": 13, "migrated": 6, "unchanged": 0, "rejected": 7, "warnings": 2,
        }  # fmt: skip

        # Nothing personal on the screen or in the report.
        for needle in PERSONAL:
            assert needle not in printed
            assert needle not in report_file.read_text()
        assert report_file.stat().st_mode & 0o777 == 0o600

        conn = await asyncpg.connect(new)
        old_conn = await asyncpg.connect(old)
        try:
            await check_destination(conn, old_conn)
        finally:
            await conn.close()
            await old_conn.close()

        # The files manifest: what still has to be copied, and to where.
        files = json.loads(files_file.read_text())
        assert {(f["old_bucket"], f["belongs_to"], f["old_id"]) for f in files} == {
            ("content-files", "content", sid(203)),
            ("resumes", "submission", sid(301)),
            ("resumes", "submission", sid(308)),
        }
        resume = next(f for f in files if f["old_id"] == sid(301))
        assert resume["old_path"] == f"{sid(1)}/1766000000001-Student_One_Resume.pdf"
        assert resume["new_storage_key"].startswith("migrated/resumes/")
        assert resume["new_storage_key"].endswith(f"/{sid(301)}.pdf")
        assert "Student" not in resume["new_storage_key"]
        assert next(f for f in files if f["old_id"] == sid(203))["new_storage_key"] is None

        # A second run: nothing changes, everything is reported as unchanged.
        after_first = await snapshot(new, ("app", "auth"))
        id_map = (await snapshot(new, ("migration",)))['"migration"."id_map"']
        assert id_map[0] == sum(moved for _, moved, _ in EXPECTED_COUNTS.values())
        assert await migrate_old_data.main([*arguments, "--i-understand-this-writes"], env=env) == 0
        second = json.loads(report_file.read_text())
        for entity, (source, moved, rejected) in EXPECTED_COUNTS.items():
            assert second["entities"][entity]["migrated"] == 0
            assert second["entities"][entity]["unchanged"] == moved
            assert second["entities"][entity]["rejected"] == rejected
            assert second["entities"][entity]["source"] == source
        assert await snapshot(new, ("app", "auth")) == after_first
        assert (await snapshot(new, ("migration",)))['"migration"."id_map"'] == id_map
        # It needs no auth map the second time: the mapping is remembered.
        assert await migrate_old_data.main(["--i-understand-this-writes"], env=env) == 0
        assert await snapshot(new, ("app", "auth")) == after_first

        # A source row that changes after it was migrated is flagged, not re-applied;
        # a row fixed in the source is picked up.
        old_conn = await asyncpg.connect(old)
        try:
            await old_conn.execute(
                "update public.payments set amount = 9999 where id = $1", UUID(sid(101))
            )
            await old_conn.execute(
                "update public.submissions set url = 'https://www.linkedin.com/in/student-three' "
                "where id = $1",
                UUID(sid(303)),
            )
        finally:
            await old_conn.close()
        assert await migrate_old_data.main([*arguments, "--i-understand-this-writes"], env=env) == 0
        third = json.loads(report_file.read_text())
        assert third["entities"]["submission"]["migrated"] == 1
        assert third["entities"]["payment"]["migrated"] == 0
        changed = [
            p for p in third["problems"] if p["reason"] == "changed_in_source_after_migration"
        ]
        assert [(p["entity"], p["old_id"]) for p in changed] == [("payment", sid(101))]
        conn = await asyncpg.connect(new)
        try:
            assert await conn.fetchval("select sum(amount) from app.payments") == Decimal(
                "30000.50"
            )
            assert await conn.fetchval("select count(*) from migration.runs") == 4
            assert (
                await conn.fetchval(
                    "select count(*) from app.audit_log where action = 'old_data.migrated'"
                )
                == 2
            )
        finally:
            await conn.close()
        assert before_old != await snapshot(
            old, ("public", "auth")
        )  # only by this test's own edits


async def check_destination(conn: asyncpg.Connection[Any], old: asyncpg.Connection[Any]) -> None:
    """What the real run must have left in the new schema."""
    mapping = {
        (r["entity"], r["old_id"]): r["new_id"]
        for r in await conn.fetch("select entity, old_id, new_id from migration.id_map")
    }
    assert Counter(entity for entity, _ in mapping) == {
        entity: moved for entity, (_, moved, _) in EXPECTED_COUNTS.items()
    }
    assert {old_id for entity, old_id in mapping if entity == "student"} == MIGRATED_STUDENTS

    # Students: flagged to choose a new password; the old hash is nowhere.
    profiles = {
        r["email"]: r
        for r in await conn.fetch(
            "select p.* from app.profiles p join migration.id_map m on m.new_id = p.id "
            "where m.entity = 'student'"
        )
    }
    assert len(profiles) == 7
    assert all(p["must_change_password"] for p in profiles.values())
    one = profiles["student1@example.test"]
    assert (one["full_name"], one["phone"], one["role"], one["status"]) == (
        "Student One", "9000000001", "student", "active",
    )  # fmt: skip
    assert profiles["student2@example.test"]["phone"] == "90000 00002"  # matched by email
    three = profiles["student3@example.test"]
    assert three["status"] == "blocked" and three["blocked_at"] is not None
    assert three["blocked_reason"] == "Blocked in the old app"
    assert profiles["student11@example.test"]["phone"] is None
    assert profiles["student12@example.test"]["role"] == "user"  # no course was migrated
    # Accounts that were not migrated are untouched.
    untouched = await conn.fetch(
        "select must_change_password, full_name from app.profiles "
        "where id not in (select new_id from migration.id_map where entity = 'student')"
    )
    assert untouched == []  # only migrated students have accounts in this destination
    everything = await conn.fetchval(
        "select string_agg(t::text, ' ') from (select * from auth.users) t"
    )
    assert "old-hash" not in everything

    # Enrollments.
    rows = await conn.fetch(
        "select p.email, c.slug, e.fee_amount, e.status::text, e.starts_on, e.access_until, "
        "e.next_due_on from app.enrollments e join app.profiles p on p.id = e.user_id "
        "join app.courses c on c.id = e.course_id order by 1, 2"
    )
    assert [tuple(r.values()) for r in rows] == [
        ("student11@example.test", "verbal-ability", Decimal("4000.00"), "active", dt.date(2026, 8, 5), None, None),
        ("student1@example.test", "campus-placement", Decimal("12000.00"), "active", dt.date(2026, 6, 1), dt.date(2027, 6, 30), dt.date(2027, 1, 15)),
        ("student1@example.test", "spoken-english", Decimal("8000.00"), "active", dt.date(2026, 6, 1), dt.date(2027, 6, 30), dt.date(2027, 1, 15)),
        ("student2@example.test", "verbal-ability", Decimal("0.00"), "active", dt.date(2026, 3, 1), dt.date(2026, 9, 30), None),
        ("student3@example.test", "ielts-preparation", Decimal("15000.00"), "active", dt.date(2026, 7, 10), dt.date(2027, 3, 31), None),
        ("student7@example.test", "communication", Decimal("6000.00"), "active", dt.date(2026, 8, 1), dt.date(2027, 2, 28), None),
        ("student8@example.test", "communication", Decimal("6000.00"), "paused", dt.date(2026, 8, 2), None, None),
    ]  # fmt: skip

    # Payments: per student, the old valid payments and the new ones add up the same.
    # Computed here independently of the script, straight from both databases.
    bad = [UUID(sid(n)) for n in (105, 106, 107, 108, 109, 112, 113)]
    old_totals = {
        str(r["student_id"]): r["total"]
        for r in await old.fetch(
            "select student_id, sum(amount) as total from public.payments "
            "where id <> all($1::uuid[]) group by 1",
            bad,
        )
    }
    new_totals = {
        r["old_id"]: r["total"]
        for r in await conn.fetch(
            "select m.old_id, sum(p.amount) as total from app.payments p "
            "join migration.id_map m on m.entity = 'student' and m.new_id = p.user_id group by 1"
        )
    }
    assert new_totals == old_totals
    assert new_totals == {
        sid(1): Decimal("12000.50"), sid(3): Decimal("15000.00"), sid(7): Decimal("3000.00"),
    }  # fmt: skip
    payments = {
        r["old_id"]: r
        for r in await conn.fetch(
            "select m.old_id, p.amount, p.mode::text, p.paid_on, p.note, p.voided_at, p.recorded_by, "
            "c.slug from app.payments p join migration.id_map m on m.new_id = p.id "
            "left join app.enrollments e on e.id = p.enrollment_id "
            "left join app.courses c on c.id = e.course_id where m.entity = 'payment'"
        )
    }
    assert set(payments) == {sid(n) for n in (101, 102, 103, 104, 110, 111)}
    first = payments[sid(101)]
    assert (first["amount"], first["mode"], first["paid_on"], first["note"], first["slug"]) == (
        Decimal("3000.00"), "upi", dt.date(2026, 6, 2), "First instalment", "spoken-english",
    )  # fmt: skip
    assert (payments[sid(102)]["mode"], payments[sid(102)]["slug"]) == ("cash", None)
    assert payments[sid(103)]["mode"] == "bank_transfer"
    assert payments[sid(110)]["mode"] == "other"
    assert payments[sid(110)]["note"] == "Mode in the old app: Cheque. no. 4411"
    assert payments[sid(111)]["slug"] is None  # paid "for" a course the student never had
    assert all(p["voided_at"] is None and p["recorded_by"] is None for p in payments.values())
    # The fee views of the new app agree.
    assert (
        await conn.fetchval(
            "select count(*) from app.payments where amount <= 0 or paid_on > app.today()"
        )
        == 0
    )

    # Content: lessons under the right module and level; links as link assets.
    lessons = await conn.fetch(
        "select m.old_id, c.slug as course, cm.slug as module, l.level::text, l.title, l.body, "
        "l.sort_order, l.is_published, "
        "(select a.external_url from app.lesson_assets a where a.lesson_id = l.id) as link "
        "from app.lessons l join migration.id_map m on m.new_id = l.id and m.entity = 'content' "
        "join app.course_modules cm on cm.id = l.module_id join app.courses c on c.id = cm.course_id "
        "order by 1"
    )
    assert [(r["old_id"], r["course"], r["module"], r["level"], r["is_published"], r["link"]) for r in lessons] == [
        (sid(201), "spoken-english", "tenses", "basic", True, None),
        (sid(202), "spoken-english", "tenses", "basic", True, "https://www.youtube.com/watch?v=example"),
        (sid(203), "spoken-english", "tenses", "intermediate", True, None),
        (sid(204), "campus-placement", "hr", "advanced", False, None),
        (sid(207), "communication", "tips", "basic", True, None),
    ]  # fmt: skip
    assert lessons[0]["body"] == "# Simple present\n- I walk\n- She walks"
    assert lessons[1]["body"] == ""
    assert await conn.fetchval("select count(*) from app.lessons") == 5
    assert await conn.fetchval("select count(*) from app.library_items") == 2

    # Quizzes: answers live only in the answer-key table; scores as recorded.
    quiz = mapping["quiz", "1"]
    questions = await conn.fetch(
        "select q.position, q.prompt, q.options::text, k.correct_index from app.quiz_questions q "
        "join app.quiz_answer_keys k on k.question_id = q.id where q.quiz_id = $1 order by 1",
        quiz,
    )
    assert [(r["position"], r["correct_index"]) for r in questions] == [(1, 1), (2, 2), (3, 1)]
    assert json.loads(questions[0]["options"]) == ["go", "goes", "going", "gone"]
    assert (
        await conn.fetchval(
            "select count(*) from app.quiz_questions where quiz_id = $1", mapping["quiz", "4"]
        )
        == 1
    )
    attempts = {
        r["old_id"]: r
        for r in await conn.fetch(
            "select m.old_id, a.* from app.quiz_attempts a "
            "join migration.id_map m on m.new_id = a.id where m.entity = 'quiz_attempt'"
        )
    }
    assert set(attempts) == {"101", "102", "103", "108"}
    first = attempts["101"]
    assert (first["score"], first["total"], first["time_seconds"]) == (2, 3, 720)
    assert first["started_at"] == dt.datetime(2026, 11, 1, 12, 35, tzinfo=dt.UTC)
    assert first["submitted_at"] == dt.datetime(2026, 11, 1, 12, 47, tzinfo=dt.UTC)
    # The deadline the new schema needs: start plus the quiz's 20 minutes.
    assert first["deadline_at"] == dt.datetime(2026, 11, 1, 12, 55, tzinfo=dt.UTC)
    assert attempts["103"]["submitted_at"] is None and attempts["103"]["score"] is None
    assert (attempts["108"]["score"], attempts["108"]["total"]) == (2, 3)
    assert await conn.fetchval("select count(*) from app.quiz_attempt_answers") == 0

    # Submissions.
    submissions = {
        r["old_id"]: r
        for r in await conn.fetch(
            "select m.old_id, s.*, s.kind::text as kind_text, s.status::text as status_text "
            "from app.submissions s join migration.id_map m on m.new_id = s.id "
            "where m.entity = 'submission'"
        )
    }
    assert set(submissions) == {sid(301), sid(302), sid(308)}
    resume = submissions[sid(301)]
    assert (resume["kind_text"], resume["status_text"]) == ("resume", "reviewed")
    assert resume["feedback"] == "Add your projects above your education."
    assert resume["reviewed_at"] == dt.datetime(2026, 10, 3, 6, 30, tzinfo=dt.UTC)
    assert resume["created_at"] == dt.datetime(2026, 10, 1, 6, 30, tzinfo=dt.UTC)
    assert resume["storage_key"] == f"migrated/resumes/{mapping['student', sid(1)]}/{sid(301)}.pdf"
    assert resume["content_type"] == "application/pdf" and resume["reviewed_by"] is None
    linkedin = submissions[sid(302)]
    assert linkedin["url"] == "https://www.linkedin.com/in/student-one-example"
    assert linkedin["storage_key"] is None and linkedin["status_text"] == "pending"

    # The app's own rules still hold for its own role: nothing was switched off.
    assert (
        await conn.fetchval(
            "select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid "
            "where c.relnamespace = 'app'::regnamespace and not t.tgisinternal and t.tgenabled <> 'O'"
        )
        == 0
    )
    assert (
        await conn.fetchval(
            "select count(*) from pg_class where relnamespace = 'app'::regnamespace "
            "and relkind = 'r' and not relrowsecurity"
        )
        == 0
    )
    # The API's role cannot see the bookkeeping schema.
    assert not await conn.fetchval("select has_schema_privilege('wingz_api', 'migration', 'usage')")


async def test_the_source_is_never_written(admin_url: str) -> None:
    async with old_database(admin_url) as old:
        async with open_source(old) as conn:
            assert await conn.fetchval("show transaction_read_only") == "on"
            assert await conn.fetchval("show default_transaction_read_only") == "on"
            for statement in (
                "update public.students set full_name = 'x'",
                "delete from public.payments",
                "insert into public.admins (user_id) values (gen_random_uuid())",
                "create table public.t (a int)",
                "truncate public.payments",
            ):
                with pytest.raises(asyncpg.ReadOnlySQLTransactionError):
                    async with conn.transaction():
                        await conn.execute(statement)
            # The password column is never selected by read_source's consumers:
            # the old auth schema is not read at all.
            source = await read_source(conn)
            assert "old-hash" not in json.dumps([dict(r) for r in source.students], default=str)
        # Even outside that transaction, the session refuses writes.
        conn = await asyncpg.connect(old, server_settings={"default_transaction_read_only": "on"})
        try:
            with pytest.raises(asyncpg.ReadOnlySQLTransactionError):
                await conn.execute("delete from public.payments")
        finally:
            await conn.close()

        # A source role with no write privilege at all works just as well.
        root = await asyncpg.connect(old)
        try:
            await root.execute(
                "do $$ begin if not exists (select 1 from pg_roles where rolname = 'old_reader') "
                "then create role old_reader nologin; end if; end $$"
            )
            await root.execute("grant usage on schema public to old_reader")
            await root.execute("grant select on all tables in schema public to old_reader")
            await root.execute("set role old_reader")
            await root.execute("set default_transaction_read_only = on")
            async with root.transaction(isolation="repeatable_read", readonly=True):
                source = await read_source(root)
            assert len(source.students) == 12 and len(source.payments) == 13
            with pytest.raises(asyncpg.InsufficientPrivilegeError):
                await root.execute("select 1 from auth.users")
        finally:
            await root.close()


async def test_refusals(
    admin_url: str,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    live_db = (
        "postgresql://postgres.liveprojectref:x@aws-0-ap-south-1.pooler.supabase.test:5432/postgres"
    )
    async with old_database(admin_url) as old, scratch_database(admin_url) as new:
        env = {"MIGRATION_DATABASE_URL": new, "PRODUCTION_SUPABASE_REF": "liveprojectref"}
        monkeypatch.setenv("PRODUCTION_SUPABASE_REF", "liveprojectref")

        # No source, contradictory flags.
        assert await migrate_old_data.main([], env=env) == 2
        assert (
            await migrate_old_data.main(
                ["--source", old, "--dry-run", "--i-understand-this-writes"], env=env
            )
            == 2
        )
        capsys.readouterr()

        # The live project is refused as the destination, even for a dry run...
        with pytest.raises(SystemExit, match="live project"):
            await migrate_old_data.main(
                ["--source", old], env={**env, "MIGRATION_DATABASE_URL": live_db}
            )
        # ...and as the source.
        assert await migrate_old_data.main(["--source", live_db], env=env) == 1
        assert "Refusing to read from the live project" in capsys.readouterr().err

        # Source and destination must differ.
        assert await migrate_old_data.main(["--source", new], env=env) == 1
        assert "same database" in capsys.readouterr().err

        # A source that is not the old app's database is refused with what is missing.
        async with scratch_database(admin_url, migrated=False) as empty:
            assert await migrate_old_data.main(["--source", empty], env=env) == 1
            assert "table students" in capsys.readouterr().err
        conn = await asyncpg.connect(old)
        try:
            await conn.execute("alter table public.payments rename column paid_on to paid_date")
        finally:
            await conn.close()
        assert await migrate_old_data.main(["--source", old], env=env) == 1
        assert "payments.paid_on" in capsys.readouterr().err
        conn = await asyncpg.connect(old)
        try:
            await conn.execute("alter table public.payments rename column paid_date to paid_on")
        finally:
            await conn.close()

        # A destination without the new schema.
        async with scratch_database(admin_url, migrated=False) as bare:
            assert (
                await migrate_old_data.main(
                    ["--source", old], env={**env, "MIGRATION_DATABASE_URL": bare}
                )
                == 1
            )
            assert "Apply the migrations" in capsys.readouterr().err

        # A bad auth map.
        bad_map = tmp_path / "bad.json"
        bad_map.write_text('{"a": "not-a-uuid"}')
        assert (
            await migrate_old_data.main(["--source", old, "--auth-map", str(bad_map)], env=env) == 1
        )
        assert "auth map" in capsys.readouterr().err

        # Creating accounts: a dry run by default, the live project refused.
        out = tmp_path / "map.json"
        fake = FakeAuth(new)
        code = await migrate_old_data.main(
            ["--source", old, "--create-auth-users", "--auth-map-out", str(out)],
            env=env,
            auth_client=fake,
        )
        assert code == 0 and fake.calls == 0 and not out.exists()
        assert "would be created: 8" in capsys.readouterr().out
        code = await migrate_old_data.main(
            ["--source", old, "--create-auth-users", "--auth-map-out", str(out),
             "--i-understand-this-writes"],
            env={**env, "SUPABASE_URL": "https://liveprojectref.supabase.test",
                 "SUPABASE_SECRET_KEY": "x"},
        )  # fmt: skip
        assert code == 1 and "live project" in capsys.readouterr().err
        code = await migrate_old_data.main(
            ["--source", old, "--create-auth-users", "--auth-map-out", str(out),
             "--i-understand-this-writes"],
            env=env,
            auth_client=fake,
        )  # fmt: skip
        assert code == 0 and fake.calls == 8
        assert len(json.loads(out.read_text())) == 8
        printed = capsys.readouterr().out
        assert "example.test" not in printed


async def test_rows_already_in_the_destination_are_not_overwritten(admin_url: str) -> None:
    async with old_database(admin_url) as old, scratch_database(admin_url) as new:
        auth_map = await prepare_accounts(old, new)
        source = await load_source(old)
        conn = await asyncpg.connect(new)
        try:
            # An admin already enrolled student 1 in the new app, with another fee.
            await conn.execute(
                "insert into app.enrollments (user_id, course_id, fee_amount) "
                "select $1, id, 111 from app.courses where slug = 'spoken-english'",
                UUID(auth_map[sid(1)]),
            )
            report = await migrate(
                source,
                conn,
                auth_map=auth_map,
                match_by_email=True,
                approved_matches=await matched_by_email(new),
                dry_run=False,
                today=TODAY,
            )
            rejected = by_reason(report, "rejected")
            assert rejected["enrollment", f"{sid(1)}:spoken-english"] == ["already_in_destination"]
            assert await conn.fetchval(
                "select fee_amount from app.enrollments e join app.courses c on c.id = e.course_id "
                "where c.slug = 'spoken-english' and e.user_id = $1",
                UUID(auth_map[sid(1)]),
            ) == Decimal("111.00")
            # Its payment is kept, as a general payment, and says so.
            warned = {(p.old_id, p.reason) for p in report.problems if p.severity == "warning"}
            assert (sid(101), "course_without_enrollment") in warned
            assert report.payments_migrated_total == Decimal("30000.50")
        finally:
            await conn.close()


# ---------------------------------------------------------------------------
# Accounts found by email, and blocked old students
# ---------------------------------------------------------------------------


async def test_an_unconfirmed_account_is_never_matched_by_email(admin_url: str) -> None:
    """Somebody who signed up in the new project with an old student's address,
    and never proved it is theirs, must not receive that student's records."""
    async with old_database(admin_url) as old, scratch_database(admin_url) as new:
        squatter = await existing_account(new, "student1@example.test", confirmed=False)
        genuine = await existing_account(new, "student2@example.test")
        source = await load_source(old)
        conn = await asyncpg.connect(new)
        try:
            report = await migrate(source, conn, match_by_email=True, today=TODAY)
            assert report.as_json()["auth_matches"] == {
                "to_approve": {sid(2): str(genuine)},
                "approved": {},
                "not_used_email_unconfirmed": [sid(1)],
            }
            rejected = by_reason(report, "rejected")
            assert rejected["student", sid(1)] == ["no_auth_user"]
            assert ("student", sid(2)) not in rejected

            # Approving it changes nothing for the unconfirmed one: it is still not used.
            approved = {sid(1): str(squatter), sid(2): str(genuine)}
            report = await migrate(
                source, conn, match_by_email=True, approved_matches=approved, dry_run=False,
                today=TODAY,
            )  # fmt: skip
            assert by_reason(report, "rejected")["student", sid(1)] == ["no_auth_user"]
            assert not await conn.fetchval(
                "select must_change_password from app.profiles where id = $1", squatter
            )
            assert (
                await conn.fetchval(
                    "select count(*) from migration.id_map where entity = 'student'"
                )
                == 1
            )
            assert (
                await conn.fetchval(
                    "select count(*) from app.payments where user_id = $1", squatter
                )
                == 0
            )
        finally:
            await conn.close()


async def test_confirmation_that_cannot_be_read_matches_nobody(admin_url: str) -> None:
    async with old_database(admin_url) as old, scratch_database(admin_url) as new:
        conn = await asyncpg.connect(new)
        try:
            # No email_confirmed_at column at all: nothing can be shown to be confirmed.
            await conn.execute("insert into auth.users (email) values ('student2@example.test')")
            report = await migrate(await load_source(old), conn, match_by_email=True, today=TODAY)
            assert report.as_json()["auth_matches"]["to_approve"] == {}
            assert report.as_json()["auth_matches"]["not_used_email_unconfirmed"] == [sid(2)]
        finally:
            await conn.close()


async def test_a_bad_approval_file_is_refused(
    admin_url: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    async with old_database(admin_url) as old, scratch_database(admin_url) as new:
        bad = tmp_path / "approved.json"
        bad.write_text('{"a": "not-a-uuid"}')
        env = {"MIGRATION_DATABASE_URL": new, "OLD_DATABASE_URL": old}
        code = await migrate_old_data.main(
            ["--match-auth-by-email", "--approve-matches", str(bad)], env=env
        )
        assert code == 1 and "--approve-matches file" in capsys.readouterr().err


async def test_blocked_old_students_get_an_account_that_cannot_sign_in(admin_url: str) -> None:
    async with old_database(admin_url) as old, scratch_database(admin_url) as new:
        source = await load_source(old)
        blocked = {
            str(s["email"]).lower()
            for s in source.students
            if s["status"] == "blocked" and s["email"]
        }
        assert "student3@example.test" in blocked
        fake = FakeAuth(new)
        result = await create_auth_users(source, fake, {}, dry_run=False)
        assert fake.banned == {"student3@example.test"}
        assert result.created_banned == 1 and result.created == 8


def test_private_files_are_never_readable_by_others(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The report is created private; it is not created open and closed afterwards."""
    opened: list[int] = []
    real_open = os.open

    def recording_open(path: Any, flags: int, mode: int = 0o777, **kwargs: Any) -> int:
        if str(path).startswith(str(tmp_path)) and flags & os.O_CREAT:
            assert flags & os.O_EXCL, "the file must be created new, never opened in place"
            opened.append(mode)
        return real_open(path, flags, mode, **kwargs)

    # If the mode were fixed after the fact, this would leave it wide open.
    monkeypatch.setattr(Path, "chmod", lambda self, mode: None)
    monkeypatch.setattr(os, "open", recording_open)
    old_mask = os.umask(0)
    try:
        target = tmp_path / "deep" / "report.json"
        migrate_old_data.write_private(target, {"a": 1})
        assert target.stat().st_mode & 0o777 == 0o600
        # Writing again replaces the file on purpose, and it stays private.
        os.chmod(target, 0o644)
        migrate_old_data.write_private(target, {"a": 2})
        assert json.loads(target.read_text()) == {"a": 2}
        assert target.stat().st_mode & 0o777 == 0o600
        # A link planted at the path is replaced, not written through.
        victim = tmp_path / "victim.txt"
        victim.write_text("untouched")
        link = tmp_path / "linked.json"
        link.symlink_to(victim)
        migrate_old_data.write_private(link, {"a": 3})
        assert victim.read_text() == "untouched" and not link.is_symlink()
    finally:
        os.umask(old_mask)
    assert opened and all(mode == 0o600 for mode in opened)
    assert [p.name for p in (tmp_path / "deep").iterdir()] == ["report.json"]
