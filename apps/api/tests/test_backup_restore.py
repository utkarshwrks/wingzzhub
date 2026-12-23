"""Backups: encrypted file format, retention, and a restore that is proven.

The database tests build their own throwaway databases on the test server
(never a hosted one), fill one with data across the main tables, back it up
into an in-memory bucket and restore it into a second fresh database.
"""

from __future__ import annotations

import datetime as dt
import os
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import asyncpg
import pytest

from app.core.backup import (
    CHUNK_BYTES,
    PREFIX_BYTES,
    TAG_BYTES,
    BackupAuthenticationError,
    BackupError,
    BackupKeyError,
    BackupWriter,
    RetentionPolicy,
    S3BackupStore,
    apply_retention,
    backup_key,
    generate_key,
    parse_backup_key,
    parse_key,
    plan_retention,
    read_frames,
    verify_file,
)
from scripts import backup_db, migrate, restore_db
from scripts.backup_db import run_backup
from scripts.restore_db import restore_into
from tests.conftest import STUB, derive_dsn

KEY = parse_key("ab" * 32)
OTHER_KEY = parse_key("cd" * 32)
UTC = dt.UTC


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


class MemoryStore:
    """An in-memory bucket implementing BackupStore. It keeps real bytes."""

    def __init__(self) -> None:
        self.objects: dict[str, bytes] = {}
        self.deleted: list[str] = []
        self.corrupt_uploads = False

    def put_file(self, key: str, path: Path, sha256: str) -> None:
        data = path.read_bytes()
        if self.corrupt_uploads:
            data = data[:-1] + bytes([data[-1] ^ 1])
        self.objects[key] = data

    def size(self, key: str) -> int | None:
        return len(self.objects[key]) if key in self.objects else None

    def get_file(self, key: str, path: Path) -> None:
        if key not in self.objects:
            raise BackupError("There is no such backup in the bucket.")
        path.write_bytes(self.objects[key])

    def list_keys(self, prefix: str) -> list[str]:
        return sorted(k for k in self.objects if k.startswith(prefix))

    def delete(self, key: str) -> None:
        self.deleted.append(key)
        del self.objects[key]


@asynccontextmanager
async def scratch_database(admin_url: str, *, migrated: bool = True) -> AsyncIterator[str]:
    """A new database on the throwaway test server; dropped afterwards.

    With `migrated` it holds the Supabase stand-in and every migration, applied
    by scripts.migrate so the versions are recorded as on a real project.
    """
    name = f"wingz_ops_{uuid.uuid4().hex[:10]}"
    root = await asyncpg.connect(admin_url)
    await root.execute(f'create database "{name}"')
    dsn = derive_dsn(
        admin_url,
        user=urlsplit(admin_url).username or "postgres",
        password=urlsplit(admin_url).password or "",
        database=name,
    )
    try:
        if migrated:
            conn = await asyncpg.connect(dsn)
            try:
                await conn.execute(STUB.read_text())
                await migrate.apply(conn)
            finally:
                await conn.close()
        yield dsn
    finally:
        await root.execute(f'drop database if exists "{name}" with (force)')
        await root.close()


TRICKY = 'Line one,\nline "two"; back\\slash, tab\there, नमस्ते — ₹5,000'


async def fill(conn: asyncpg.Connection[Any]) -> dict[str, Any]:
    """Rows across the main tables, written the way the app's owner role can.
    Invented people only."""

    async def person(email: str, name: str, role: str) -> uuid.UUID:
        user_id: uuid.UUID = await conn.fetchval(
            "insert into auth.users (email, raw_user_meta_data) "
            "values ($1, jsonb_build_object('full_name', $2::text)) returning id",
            email,
            name,
        )
        await conn.execute(
            "update app.profiles set role = $2::app.user_role, phone = $3 where id = $1",
            user_id,
            role,
            "90000000" + str(len(email) % 90 + 10),
        )
        return user_id

    admin = await person("admin1@example.test", "Asha Admin", "admin")
    trainer = await person("trainer1@example.test", "Tarun Trainer", "trainer")
    one = await person("student1@example.test", "Student One", "user")
    two = await person("student2@example.test", 'Student, "Two"', "user")
    await conn.execute(
        "update app.profiles set must_change_password = true, created_by = $2 where id = $1",
        one,
        admin,
    )
    await conn.execute(
        "update app.profiles set status = 'blocked', blocked_at = now(), blocked_reason = $2 "
        "where id = $1",
        two,
        TRICKY,
    )

    course = await conn.fetchval("select id from app.courses where slug = 'campus-placement'")
    module = await conn.fetchval(
        "select id from app.course_modules where course_id = $1 and slug = 'hr'", course
    )
    enrollments = []
    for student, fee in ((one, "12000.50"), (two, "0")):
        enrollments.append(
            await conn.fetchval(
                "insert into app.enrollments (user_id, course_id, fee_amount, starts_on, "
                "access_until, next_due_on, created_by) "
                "values ($1, $2, $3::numeric, date '2026-06-01', date '2027-06-01', null, $4) "
                "returning id",
                student,
                course,
                fee,
                admin,
            )
        )
    for amount, mode, note in (
        ("5000", "upi", None),
        ("2500.25", "cash", ""),
        ("1", "other", TRICKY),
    ):
        await conn.execute(
            "insert into app.payments (user_id, enrollment_id, amount, mode, paid_on, note, "
            "recorded_by) values ($1, $2, $3::numeric, $4::app.payment_mode, date '2026-07-01', $5, $6)",
            one,
            enrollments[0],
            amount,
            mode,
            note,
            admin,
        )
    await conn.execute(
        "update app.payments set voided_at = now(), voided_by = $1, void_reason = 'Entered twice' "
        "where amount = 1",
        admin,
    )

    lesson = await conn.fetchval(
        "insert into app.lessons (module_id, level, title, summary, body, sort_order, "
        "is_published, created_by) values ($1, 'basic', 'HR round basics', '', $2, 1, true, $3) "
        "returning id",
        module,
        "# Heading\n- point one\n- point two\n\n" + TRICKY,
        admin,
    )
    await conn.execute(
        "insert into app.lesson_assets (lesson_id, kind, title, external_url) "
        "values ($1, 'link', 'Watch this', 'https://example.test/watch?v=1&x=,')",
        lesson,
    )
    await conn.execute(
        "insert into app.lesson_assets (lesson_id, kind, title, storage_key, original_name, "
        "content_type, size_bytes) values ($1, 'pdf', 'Notes', 'lessons/a/b.pdf', 'Notes.pdf', "
        "'application/pdf', 12345)",
        lesson,
    )
    await conn.execute(
        "insert into app.lesson_progress (user_id, lesson_id, status, completed_at) "
        "values ($1, $2, 'completed', now())",
        one,
        lesson,
    )

    quiz = await conn.fetchval(
        "insert into app.quizzes (course_id, level, title, starts_at, ends_at, duration_minutes, "
        "is_published, created_by) values ($1, 'basic', 'Week 1', now() - interval '3 days', "
        "now() - interval '2 days', 20, true, $2) returning id",
        course,
        admin,
    )
    questions = []
    for position in (1, 2):
        question = await conn.fetchval(
            "insert into app.quiz_questions (quiz_id, position, prompt, options) "
            "values ($1, $2, $3, $4::jsonb) returning id",
            quiz,
            position,
            f"Question {position}, with a comma",
            '["one", "two, three", "four \\"quoted\\"", "five"]',
        )
        await conn.execute(
            "insert into app.quiz_answer_keys (question_id, correct_index, explanation) "
            "values ($1, $2, null)",
            question,
            position,
        )
        questions.append(question)
    attempt = await conn.fetchval(
        "insert into app.quiz_attempts (quiz_id, user_id, started_at, submitted_at, score, total, "
        "time_seconds) values ($1, $2, now() - interval '60 hours', now() - interval '59 hours', "
        "1, 2, 431) returning id",
        quiz,
        one,
    )
    for question, selected in zip(questions, (1, 0), strict=True):
        await conn.execute(
            "insert into app.quiz_attempt_answers (attempt_id, question_id, selected_index) "
            "values ($1, $2, $3)",
            attempt,
            question,
            selected,
        )

    await conn.execute(
        "insert into app.submissions (user_id, kind, course_id, url, status, feedback) "
        "values ($1, 'linkedin', $2, 'https://www.linkedin.com/in/student-one', 'pending', null)",
        one,
        course,
    )
    await conn.execute(
        "insert into app.library_items (kind, title, url, author, description) "
        "values ('article', 'An article', 'https://example.test/a', null, '')"
    )

    await conn.execute(
        "insert into app.trainer_profiles (user_id, bio, meeting_url, accepts_bookings) "
        "values ($1, 'Interview coach', 'https://meet.example.test/room', true)",
        trainer,
    )
    await conn.execute(
        "insert into app.trainer_availability (trainer_id, weekday, start_time, end_time, "
        "slot_minutes) values ($1, 1, '10:00', '12:00', 30)",
        trainer,
    )
    first = await conn.fetchval(
        "insert into app.bookings (series_id, trainer_id, student_id, starts_at, ends_at, status, "
        "topic, cancel_reason, cancelled_by, cancelled_by_kind, cancelled_at) "
        "values (gen_random_uuid(), $1, $2, timestamptz '2027-01-04 10:00+05:30', "
        "timestamptz '2027-01-04 10:30+05:30', 'cancelled', 'Mock HR round', 'Moved', $2, "
        "'student', now()) returning id",
        trainer,
        one,
    )
    await conn.execute(
        "insert into app.bookings (series_id, trainer_id, student_id, starts_at, ends_at, topic, "
        "rescheduled_from, reschedule_count) values (gen_random_uuid(), $1, $2, "
        "timestamptz '2027-01-05 10:00+05:30', timestamptz '2027-01-05 10:30+05:30', "
        "'Mock HR round', $3, 1)",
        trainer,
        one,
        first,
    )

    company = await conn.fetchval(
        "insert into app.companies (slug, name, about, source_url, checked_on, status, "
        "reviewed_by, reviewed_at, created_by) values ('example-co', 'Example Co', $1, "
        "'https://example.test/careers', date '2026-12-01', 'approved', $2, now(), $2) "
        "returning id",
        TRICKY,
        admin,
    )
    round_id = await conn.fetchval(
        "insert into app.company_rounds (company_id, position, name, source_url, checked_on) "
        "values ($1, 1, 'Online test', 'https://example.test/careers', date '2026-12-01') "
        "returning id",
        company,
    )
    question_id = await conn.fetchval(
        "insert into app.questions (company_id, round_id, topic, kind, source_url, prompt, "
        "options, correct_index, model_answer, status, reviewed_by, reviewed_at) "
        "values ($1, $2, 'Percentages', 'aptitude', 'https://example.test/q', "
        "'What is 10% of 250?', '[\"20\", \"25\", \"30\", \"35\"]'::jsonb, 1, '25', 'approved', "
        "$3, now()) returning id",
        company,
        round_id,
        admin,
    )
    await conn.execute(
        "insert into app.question_progress (user_id, question_id, known, bookmarked, "
        "revealed_count) values ($1, $2, true, false, 3)",
        one,
        question_id,
    )

    session = await conn.fetchval(
        "insert into app.ai_sessions (user_id, kind, role_title, company_id, company_name, "
        "status, provider, model, turn_count, student_turns, feedback, finished_at) "
        "values ($1, 'mock_interview', 'Analyst', $2, 'Example Co', 'finished', 'fake', "
        '\'fake-model\', 2, 1, \'{"summary": "Good, clear answers", "score": 7}\'::jsonb, now()) '
        "returning id",
        one,
        company,
    )
    for position, speaker, content in (
        (1, "interviewer", "Tell me about yourself."),
        (2, "student", TRICKY),
    ):
        await conn.execute(
            "insert into app.ai_turns (session_id, position, speaker, content, word_count) "
            "values ($1, $2, $3::app.ai_speaker, $4, 9)",
            session,
            position,
            speaker,
            content,
        )
    await conn.execute(
        "insert into app.ai_usage (user_id, day, kind, count) "
        "values ($1, date '2026-12-20', 'mock_interview', 2)",
        one,
    )

    await conn.execute(
        "insert into app.audit_log (actor_id, actor_role, action, entity_type, entity_id, "
        "request_id, ip, details) values ($1, 'admin', 'payment.recorded', 'payment', $2, "
        '\'req-1\', \'203.0.113.9\', \'{"amount": "5000.00", "nested": {"a": [1, 2]}}\'::jsonb)',
        admin,
        enrollments[0],
    )
    await conn.execute(
        "insert into app.email_outbox (to_user_id, kind, payload, created_by) "
        "values ($1, 'booking_confirmed', '{\"booking\": \"x\"}'::jsonb, $2)",
        one,
        trainer,
    )
    await conn.execute(
        "insert into app.user_devices (user_id, device_hash, label, is_current) "
        "values ($1, $2, 'Chrome on Android', true)",
        one,
        "f" * 64,
    )
    await conn.execute(
        "insert into app.security_flags (user_id, kind, details) "
        "values ($1, 'device_limit', '{\"devices\": 3}'::jsonb)",
        two,
    )
    # A setting changed from its seeded value must come back changed.
    await conn.execute("update app.settings set value = min_value, updated_by = $1", admin)
    return {"admin": admin, "one": one, "two": two}


async def content_hashes(dsn: str) -> dict[str, tuple[int, str]]:
    """Row count and a content hash of every app table and of auth.users,
    computed by Postgres itself, independently of the backup's own checksums."""
    conn = await asyncpg.connect(dsn)
    try:
        names = [
            f"app.{r['relname']}"
            for r in await conn.fetch(
                "select relname from pg_class where relnamespace = 'app'::regnamespace "
                "and relkind = 'r' order by relname"
            )
        ]
        result: dict[str, tuple[int, str]] = {}
        for name in [*names, "auth.users"]:
            row = await conn.fetchrow(
                f"select count(*) as n, coalesce(md5(string_agg(t::text, E'\\n' "
                f"order by t::text collate \"C\")), '') as h from {name} t"
            )
            assert row is not None
            result[name] = (row["n"], row["h"])
        return result
    finally:
        await conn.close()


def write_file(path: Path, key: bytes, payloads: list[bytes]) -> None:
    writer = BackupWriter(path, key)
    writer.header(
        {"created_at": "2026-12-23T00:00:00+00:00", "migration_version": "20261225000206"}
    )
    writer.begin_table("app", "things", ["a"])
    for payload in payloads:
        writer.data(payload)
    writer.end_table(len(payloads))
    writer.finish()


def real_backup(tmp_path: Path, key: bytes = KEY) -> bytes:
    """The bytes of a small, complete backup made with `key`."""
    path = tmp_path / f"real-{uuid.uuid4().hex}.wzbak"
    write_file(path, key, [b"1\n"])
    try:
        return path.read_bytes()
    finally:
        path.unlink()


def checker(store: MemoryStore, tmp_path: Path) -> Any:
    return backup_db.stored_backup_checker(store, KEY, tmp_path)


# ---------------------------------------------------------------------------
# The key
# ---------------------------------------------------------------------------


def test_a_generated_key_is_accepted_and_random() -> None:
    first, second = generate_key(), generate_key()
    assert first != second
    assert len(parse_key(first)) == 32
    assert parse_key("0f" * 32) == bytes([15]) * 32


@pytest.mark.parametrize("value", [None, "", "  ", "password123", "ab" * 31, "ab" * 33, "zz" * 32])
def test_a_missing_or_weak_key_is_refused(value: str | None) -> None:
    with pytest.raises(BackupKeyError):
        parse_key(value)


# ---------------------------------------------------------------------------
# The file: round trip, tampering, wrong key, truncation
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("size", [0, 1, CHUNK_BYTES - 1, CHUNK_BYTES, CHUNK_BYTES + 1, 300_000])
def test_a_file_reads_back_exactly(tmp_path: Path, size: int) -> None:
    payload = os.urandom(size)  # random bytes do not compress: several chunks
    path = tmp_path / "a.wzbak"
    write_file(path, KEY, [payload[: size // 2], payload[size // 2 :]])
    data = b"".join(p for kind, p in read_frames(path, KEY) if kind == b"D")
    assert data == payload
    verified = verify_file(path, KEY)
    assert verified.tables[0].bytes == size
    assert verified.migration_version == "20261225000206"


def test_the_file_is_not_readable_without_the_key(tmp_path: Path) -> None:
    path = tmp_path / "a.wzbak"
    secret = b"student1@example.test,9000000011,Student One\n" * 50
    write_file(path, KEY, [secret])
    raw = path.read_bytes()
    assert b"example.test" not in raw and b"Student" not in raw and b"things" not in raw
    with pytest.raises(BackupAuthenticationError):
        verify_file(path, OTHER_KEY)


def test_two_backups_of_the_same_data_differ(tmp_path: Path) -> None:
    write_file(tmp_path / "a", KEY, [b"same"])
    write_file(tmp_path / "b", KEY, [b"same"])
    a, b = (tmp_path / "a").read_bytes(), (tmp_path / "b").read_bytes()
    assert a[PREFIX_BYTES:] != b[PREFIX_BYTES:]  # fresh salt and nonce every time


def test_a_tampered_file_is_refused_wherever_the_change_is(tmp_path: Path) -> None:
    path = tmp_path / "a.wzbak"
    write_file(path, KEY, [os.urandom(200_000)])
    original = path.read_bytes()
    assert len(original) > 2 * (CHUNK_BYTES + TAG_BYTES)
    # In the salt, the nonce prefix, the first chunk, a middle chunk, the last tag.
    for offset in (8, 25, PREFIX_BYTES + 5, PREFIX_BYTES + CHUNK_BYTES + 99, len(original) - 1):
        changed = bytearray(original)
        changed[offset] ^= 0x01
        path.write_bytes(bytes(changed))
        with pytest.raises(BackupAuthenticationError):
            verify_file(path, KEY)
    changed = bytearray(original)
    changed[0] ^= 0x01  # the magic
    path.write_bytes(bytes(changed))
    with pytest.raises(BackupError):
        verify_file(path, KEY)
    path.write_bytes(original)
    verify_file(path, KEY)


def test_a_truncated_file_is_refused(tmp_path: Path) -> None:
    path = tmp_path / "a.wzbak"
    write_file(path, KEY, [os.urandom(200_000)])
    original = path.read_bytes()
    sealed = CHUNK_BYTES + TAG_BYTES
    cuts = [
        0,
        10,
        PREFIX_BYTES,
        PREFIX_BYTES + 100,
        PREFIX_BYTES + sealed,  # exactly at a chunk boundary: whole chunks, but not all
        PREFIX_BYTES + 2 * sealed,
        len(original) - 1,
    ]
    for cut in cuts:
        path.write_bytes(original[:cut])
        with pytest.raises(BackupError):
            verify_file(path, KEY)


def test_chunks_cannot_be_reordered_or_repeated(tmp_path: Path) -> None:
    path = tmp_path / "a.wzbak"
    write_file(path, KEY, [os.urandom(200_000)])
    original = path.read_bytes()
    sealed = CHUNK_BYTES + TAG_BYTES
    head, body = original[:PREFIX_BYTES], original[PREFIX_BYTES:]
    first, second, rest = body[:sealed], body[sealed : 2 * sealed], body[2 * sealed :]
    for forged in (head + second + first + rest, head + first + first + second + rest):
        path.write_bytes(forged)
        with pytest.raises(BackupAuthenticationError):
            verify_file(path, KEY)


def test_a_file_without_its_manifest_is_refused(tmp_path: Path) -> None:
    path = tmp_path / "a.wzbak"
    writer = BackupWriter(path, KEY)
    writer.header({"migration_version": None})
    writer.begin_table("app", "things", ["a"])
    writer.data(b"1\n")
    writer.end_table(1)
    # No manifest: close the layers by hand, as a crash half-way never would.
    writer._sink.write(writer._gzip.flush())
    writer._sink.close()
    writer._file.close()
    with pytest.raises(BackupError, match="no manifest"):
        verify_file(path, KEY)


# ---------------------------------------------------------------------------
# Names and retention
# ---------------------------------------------------------------------------


def key_at(moment: dt.datetime, suffix: str = "0000abcd") -> str:
    return backup_key(moment, "20261225000206", suffix)


def test_backup_names() -> None:
    moment = dt.datetime(2026, 12, 23, 2, 5, 9, tzinfo=UTC)
    key = key_at(moment)
    assert key == "backups/2026/12/23/20261223T020509Z-20261225000206-0000abcd.wzbak"
    assert parse_backup_key(key) == moment
    assert parse_backup_key(backup_key(moment, None)) == moment
    assert backup_key(moment, "20261225000206") != backup_key(moment, "20261225000206")
    for other in (
        "backups/2026/12/23/notes.txt",
        "backups/2026/12/24/20261223T020509Z-20261225000206-0000abcd.wzbak",  # wrong folder
        "backups/2026/12/23/20261223T020509Z-20261225000206-0000abcd.wzbak.tmp",
        "media/backups/2026/12/23/20261223T020509Z-20261225000206-0000abcd.wzbak",
        "backups/2026/12/23/20261223T020509Z-20261225000206-0000ABCD.wzbak",
        "lessons/abc/video.mp4",
    ):
        assert parse_backup_key(other) is None
    with pytest.raises(BackupError):
        backup_key(moment, "../../etc")


def test_retention_keeps_daily_weekly_and_monthly_and_deletes_the_rest() -> None:
    now = dt.datetime(2026, 12, 23, 3, 0, tzinfo=UTC)  # a Wednesday
    # One backup a day at 02:00 for 400 days, and a second one at 14:00 on some days.
    keys: dict[str, dt.datetime] = {}
    for age in range(400):
        day = now.replace(hour=2) - dt.timedelta(days=age)
        keys[key_at(day)] = day
        if age % 5 == 0:
            extra = day.replace(hour=14) - dt.timedelta(days=1)
            keys[key_at(extra, "1111abcd")] = extra
    plan = plan_retention(keys, now, RetentionPolicy())

    today = now.date()
    expected: set[str] = set()
    by_day: dict[dt.date, str] = {}
    for key, taken in sorted(keys.items(), key=lambda item: item[1]):
        by_day[taken.date()] = key  # the newest of each day
    # Daily: the newest of each of the last 14 days.
    for day, key in by_day.items():
        if (today - day).days < 14:
            expected.add(key)
    # Weekly: the newest backup of each of the last 8 Monday-to-Sunday weeks.
    monday = today - dt.timedelta(days=today.weekday())
    for week in range(8):
        start = monday - dt.timedelta(days=7 * week)
        days = [d for d in by_day if start <= d < start + dt.timedelta(days=7)]
        expected.add(by_day[max(days)])
    # Monthly: the newest backup of each of the last 6 months.
    for back in range(6):
        month = (today.year * 12 + today.month - 1) - back
        days = [d for d in by_day if d.year * 12 + d.month - 1 == month]
        expected.add(by_day[max(days)])

    # And the three newest of all, whatever day they are from: here the
    # earlier of yesterday's two is the third.
    expected.update(sorted(keys, key=lambda key: keys[key])[-3:])

    assert set(plan.keep) == expected
    assert set(plan.delete) == set(keys) - expected
    assert plan.ignored == [] and plan.problems == []
    # 14 daily, 6 more weeks beyond those two, the months before October, and
    # the third newest.
    assert len(plan.keep) == 14 + 6 + 4 + 1


def test_retention_small_example_by_hand() -> None:
    now = dt.datetime(2026, 12, 23, 3, 0, tzinfo=UTC)
    policy = RetentionPolicy(daily_days=2, weekly_weeks=2, monthly_months=2, keep_recent=1)

    def at(year: int, month: int, day: int, hour: int = 2) -> str:
        return key_at(dt.datetime(year, month, day, hour, tzinfo=UTC))

    keep = [
        at(2026, 11, 30),  # newest of November (monthly)
        at(2026, 12, 20),  # newest of last week, Mon 14 to Sun 20 (weekly)
        at(2026, 12, 22, 9),  # newest of yesterday (daily)
        at(2026, 12, 23),  # today: daily, weekly, monthly and newest of all
    ]
    delete = [
        at(2026, 10, 31),  # October is outside two months
        at(2026, 11, 29),  # not the newest of November
        at(2026, 12, 13),  # the week before last
        at(2026, 12, 19),  # not the newest of last week
        at(2026, 12, 21),  # this week, but not within two days, not the newest of the week
        at(2026, 12, 22, 2),  # not the newest of yesterday
    ]
    plan = plan_retention([*keep, *delete], now, policy)
    assert plan.keep == sorted(keep)
    assert plan.delete == sorted(delete)


def test_retention_never_deletes_the_newest_or_the_protected() -> None:
    now = dt.datetime(2026, 12, 23, 3, 0, tzinfo=UTC)
    ancient = key_at(dt.datetime(2020, 1, 1, tzinfo=UTC))
    assert plan_retention([ancient], now, RetentionPolicy()).delete == []  # the only one there is
    older = key_at(dt.datetime(2019, 1, 1, tzinfo=UTC))
    recent = [key_at(now - dt.timedelta(days=n)) for n in range(3)]
    plan = plan_retention([ancient, older, *recent], now, RetentionPolicy(), protect=[older])
    assert plan.delete == [ancient]
    assert set(plan.keep) == {older, *recent}
    assert plan.problems == []


def test_retention_always_keeps_the_most_recent_backups() -> None:
    """Backups stopped a long time ago: the calendar keeps only the newest, the
    policy still keeps the three newest (or as many as it is told)."""
    now = dt.datetime(2026, 12, 23, 3, 0, tzinfo=UTC)
    old = [key_at(now - dt.timedelta(days=400 + n)) for n in range(6)]  # newest first
    plan = plan_retention(old, now, RetentionPolicy())
    assert plan.keep == sorted(old[:3]) and plan.delete == sorted(old[3:])
    plan = plan_retention(old, now, RetentionPolicy(keep_recent=5))
    assert plan.keep == sorted(old[:5]) and plan.delete == sorted(old[5:])
    with pytest.raises(BackupError):
        RetentionPolicy(keep_recent=0)


def test_retention_deletes_only_backups_under_the_prefix() -> None:
    now = dt.datetime(2026, 12, 23, 3, 0, tzinfo=UTC)
    store = MemoryStore()
    old = [key_at(now - dt.timedelta(days=400 + n)) for n in range(5)]
    recent = [key_at(now - dt.timedelta(days=n)) for n in range(3)]
    others = [
        "lessons/2020/01/01/video.mp4",
        "resumes/abc/cv.pdf",
        "backups-old/2020/01/01/20200101T020000Z-20261225000206-0000abcd.wzbak",
        "x/backups/2020/01/01/20200101T020000Z-20261225000206-0000abcd.wzbak",
    ]
    for key in [*old, *recent, *others]:
        store.objects[key] = b"x"

    plan = apply_retention(store, now, RetentionPolicy())

    assert sorted(store.deleted) == sorted(old)
    assert set(plan.delete) == set(old)
    assert plan.ignored == [] and plan.problems == []
    for key in [*recent, *others]:
        assert key in store.objects
    assert all(key.startswith("backups/") for key in store.deleted)


@pytest.mark.parametrize(
    "stray",
    [
        "backups/readme.txt",
        "backups/2020/01/01/manual-dump.sql.gz",
        "backups/2020/01/01/20200101T020000Z-20261225000206-0000abcd.wzbak.partial",
        "backups/2026/12/22/20261222T235959Z-20261225000206-DEADBEEF.wzbak",
        "backups/2026/12/21/20261222T235959Z-20261225000206-deadbeef.wzbak",  # wrong folder
    ],
)
def test_retention_deletes_nothing_when_a_name_is_not_a_backup_name(stray: str) -> None:
    now = dt.datetime(2026, 12, 23, 3, 0, tzinfo=UTC)
    store = MemoryStore()
    old = [key_at(now - dt.timedelta(days=400 + n)) for n in range(5)]
    recent = [key_at(now - dt.timedelta(days=n)) for n in range(3)]
    for key in [*old, *recent, stray]:
        store.objects[key] = b"x"

    plan = apply_retention(store, now, RetentionPolicy())

    assert store.deleted == [] and plan.delete == []
    assert plan.ignored == [stray] and plan.suspects == [stray]
    assert len(plan.problems) == 1 and "do not have a backup name" in plan.problems[0]
    assert stray not in " ".join(plan.problems)  # the sentence is safe to print
    assert set(plan.keep) == {*old, *recent}


def test_retention_deletes_nothing_when_a_backup_is_dated_in_the_future() -> None:
    now = dt.datetime(2026, 12, 23, 3, 0, tzinfo=UTC)
    store = MemoryStore()
    old = [key_at(now - dt.timedelta(days=400 + n)) for n in range(5)]
    recent = [key_at(now - dt.timedelta(days=n)) for n in range(3)]
    future = key_at(dt.datetime(2030, 1, 1, tzinfo=UTC), "deadbeef")
    for key in [*old, *recent, future]:
        store.objects[key] = b"x"

    plan = apply_retention(store, now, RetentionPolicy())

    assert store.deleted == [] and plan.delete == []
    assert plan.suspects == [future] and "future" in plan.problems[0]
    # A few minutes of clock difference is not the future, and the backup
    # just made (protected) never is.
    del store.objects[future]
    just_made = key_at(now + dt.timedelta(minutes=2), "1111abcd")
    store.objects[just_made] = b"x"
    plan = apply_retention(store, now, RetentionPolicy(), protect=[just_made])
    assert plan.problems == [] and sorted(store.deleted) == sorted(old)


def test_retention_deletes_nothing_when_a_day_holds_too_many_backups() -> None:
    now = dt.datetime(2026, 12, 23, 3, 0, tzinfo=UTC)
    store = MemoryStore()
    old = [key_at(now - dt.timedelta(days=400 + n)) for n in range(5)]
    recent = [key_at(now - dt.timedelta(days=n)) for n in range(3)]
    crowd = [
        key_at(dt.datetime(2026, 12, 20, hour, tzinfo=UTC), f"{hour:08x}") for hour in range(7)
    ]
    for key in [*old, *recent, *crowd]:
        store.objects[key] = b"x"

    plan = apply_retention(store, now, RetentionPolicy())
    assert store.deleted == [] and plan.delete == []
    assert plan.suspects == sorted(crowd) and "more than 6 backups" in plan.problems[0]

    # Six in a day is what a few runs by hand can produce: pruned as usual.
    del store.objects[crowd[0]]
    plan = apply_retention(store, now, RetentionPolicy())
    assert plan.problems == []
    assert sorted(store.deleted) == sorted([*old, *crowd[1:-1]])


def test_planted_names_cannot_push_real_backups_out(tmp_path: Path) -> None:
    """The reviewer's case: for every real backup an object with a later time
    on the same day. By name alone the decoys are "the newest of the day" and
    every real backup but the protected one would be deleted."""
    now = dt.datetime(2026, 12, 23, 20, 30, tzinfo=UTC)
    store = MemoryStore()
    content = real_backup(tmp_path)
    real = [key_at(now - dt.timedelta(days=n), "aaaaaaaa") for n in range(1, 60)]
    decoys = [k.replace("T203000Z", "T235959Z").replace("aaaaaaaa", "deadbeef") for k in real]
    new = key_at(now, "aaaaaaaa")
    for key in [*real, new]:
        store.objects[key] = content
    for key in decoys:
        store.objects[key] = b"not a backup"

    # What the names alone say: every decoy is kept in place of a real backup.
    by_name = plan_retention(store.list_keys("backups/"), now, RetentionPolicy(), [new])
    # (Yesterday's real one survives only as one of the three newest.)
    assert set(by_name.delete) >= set(real[1:14])

    plan = apply_retention(store, now, RetentionPolicy(), [new], checker(store, tmp_path))

    assert store.deleted == [] and plan.delete == []
    assert all(key in store.objects for key in real)
    assert "could not be read with the backup key" in plan.problems[0]
    assert set(plan.suspects) <= set(decoys) and plan.suspects

    # A decoy that is a real file encrypted with somebody else's key is no better.
    for key in decoys:
        store.objects[key] = real_backup(tmp_path, OTHER_KEY)
    plan = apply_retention(store, now, RetentionPolicy(), [new], checker(store, tmp_path))
    assert store.deleted == [] and plan.problems

    # With the decoys gone, pruning works again and keeps only verified backups.
    for key in decoys:
        del store.objects[key]
    plan = apply_retention(store, now, RetentionPolicy(), [new], checker(store, tmp_path))
    assert plan.problems == [] and store.deleted and set(store.deleted) <= set(real)
    assert set(plan.keep) >= {new, *real[:13]}


def test_backups_need_a_bucket_of_their_own() -> None:
    """R2_BUCKET is where lesson files and uploads go. Backups never fall back to it."""
    token = {"R2_ACCESS_KEY_ID": "id", "R2_SECRET_ACCESS_KEY": "secret", "R2_ACCOUNT_ID": "acc"}
    with pytest.raises(BackupError, match="BACKUP_R2_BUCKET"):
        S3BackupStore.from_env({**token, "R2_BUCKET": "wingz-media"})
    with pytest.raises(BackupError, match="bucket of their own"):
        S3BackupStore.from_env(
            {**token, "R2_BUCKET": "wingz-media", "BACKUP_R2_BUCKET": "wingz-media"}
        )
    store = S3BackupStore.from_env(
        {**token, "R2_BUCKET": "wingz-media", "BACKUP_R2_BUCKET": "wingz-backups"}
    )
    assert store._bucket == "wingz-backups"


def test_retention_settings_come_from_the_environment() -> None:
    policy = RetentionPolicy.from_env(
        {"BACKUP_KEEP_DAILY_DAYS": "3", "BACKUP_KEEP_WEEKLY_WEEKS": "0"}
    )
    assert policy == RetentionPolicy(daily_days=3, weekly_weeks=0, monthly_months=6)
    assert (policy.keep_recent, policy.max_per_day) == (3, 6)
    policy = RetentionPolicy.from_env({"BACKUP_KEEP_RECENT": "5", "BACKUP_MAX_PER_DAY": "2"})
    assert (policy.keep_recent, policy.max_per_day) == (5, 2)
    with pytest.raises(BackupError):
        RetentionPolicy.from_env({"BACKUP_KEEP_RECENT": "0"})
    with pytest.raises(BackupError):
        RetentionPolicy.from_env({"BACKUP_KEEP_DAILY_DAYS": "many"})
    with pytest.raises(BackupError):
        RetentionPolicy.from_env({"BACKUP_KEEP_DAILY_DAYS": "0"})


# ---------------------------------------------------------------------------
# The tested restore
# ---------------------------------------------------------------------------


@pytest.fixture(scope="module")
def now() -> dt.datetime:
    return dt.datetime(2026, 12, 23, 2, 0, tzinfo=UTC)


async def test_backup_and_restore_bring_back_every_table(
    admin_url: str, now: dt.datetime, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    store = MemoryStore()
    store.objects["lessons/keep/me.mp4"] = b"media"
    stale = key_at(now - dt.timedelta(days=500))
    store.objects[stale] = b"an old backup"
    # The three newest are always kept, and what is kept must decrypt.
    earlier = [key_at(now - dt.timedelta(days=n)) for n in (1, 2)]
    for key in earlier:
        store.objects[key] = real_backup(tmp_path)

    async with scratch_database(admin_url) as source, scratch_database(admin_url) as fresh:
        conn = await asyncpg.connect(source)
        try:
            await fill(conn)
        finally:
            await conn.close()
        before = await content_hashes(source)
        assert before["app.payments"][0] == 3 and before["auth.users"][0] == 4

        result = await run_backup(source, KEY, store, now=now)

        # Uploaded under the dated name, verified, and the old one pruned.
        assert result.key is not None and parse_backup_key(result.key) == now
        latest = migrate.migrations()[-1][0]
        assert result.key.startswith(f"backups/2026/12/23/20261223T020000Z-{latest}-")
        assert len(store.objects[result.key]) == result.size
        assert store.deleted == [stale]
        assert store.objects["lessons/keep/me.mp4"] == b"media"
        assert result.manifest["includes_auth"] is True
        counts = {f"{t['schema']}.{t['name']}": t["rows"] for t in result.manifest["tables"]}
        assert counts == {name: n for name, (n, _) in before.items()}
        # The source was only read.
        assert await content_hashes(source) == before
        # Nothing personal in the stored bytes or in what was printed.
        blob = store.objects[result.key]
        for needle in (b"example.test", b"Student", b"9000000", b"profiles"):
            assert needle not in blob
        # Totals only by default: no table's row count, no name of a deleted backup.
        backup_db.print_result(result)
        printed = capsys.readouterr().out
        total = sum(n for n, _ in before.values())
        assert f"{len(before)} tables, {total} rows" in printed
        assert "app.profiles" not in printed and " rows\n" not in printed
        assert stale not in printed and "Retention: 3 backups kept, 1 deleted." in printed
        assert "example.test" not in printed and "Student" not in printed
        backup_db.print_result(result, verbose=True)
        printed = capsys.readouterr().out
        assert "app.profiles: 4 rows" in printed and f"deleted {stale}" in printed
        assert "example.test" not in printed and "Student" not in printed

        # Restore into the second, fresh database.
        path = tmp_path / "restore.wzbak"
        store.get_file(result.key, path)
        target = await asyncpg.connect(fresh)
        try:
            report = await restore_into(target, path, KEY)
        finally:
            await target.close()

        after = await content_hashes(fresh)
        assert after == before  # every table: same row count, same content
        assert report.rows == sum(n for n, _ in before.values())
        assert {t.qualified for t in report.tables} == set(before)
        assert report.foreign_keys_checked > 60
        assert report.accounts_without_profile == 0
        restore_db.print_report(report)
        printed = capsys.readouterr().out
        assert "Row counts and checksums match" in printed and "example.test" not in printed

        # The restored database behaves: triggers and constraints are in force again.
        target = await asyncpg.connect(fresh)
        try:
            assert await target.fetchval("show session_replication_role") == "origin"
            with pytest.raises(asyncpg.ForeignKeyViolationError):
                await target.execute(
                    "insert into app.enrollments (user_id, course_id) "
                    "values (gen_random_uuid(), (select id from app.courses limit 1))"
                )
            stamp = await target.fetchval(
                "update app.courses set title = title || '!' returning updated_at > created_at"
            )
            assert stamp is True
        finally:
            await target.close()

        # A second restore into the now filled database is refused, and changes nothing.
        filled = await content_hashes(fresh)
        target = await asyncpg.connect(fresh)
        try:
            with pytest.raises(BackupError, match="not empty"):
                await restore_into(target, path, KEY)
            with pytest.raises(BackupError, match="not empty"):
                await restore_into(target, path, KEY, force_version=True)
        finally:
            await target.close()
        assert await content_hashes(fresh) == filled


async def test_restore_refuses_bad_files_and_mismatched_targets(
    admin_url: str, now: dt.datetime, tmp_path: Path
) -> None:
    async with scratch_database(admin_url) as source, scratch_database(admin_url) as fresh:
        conn = await asyncpg.connect(source)
        try:
            await fill(conn)
        finally:
            await conn.close()
        path = tmp_path / "good.wzbak"
        await run_backup(source, KEY, None, now=now, out=path)
        empty = await content_hashes(fresh)
        original = path.read_bytes()

        target = await asyncpg.connect(fresh)
        try:
            bad = tmp_path / "bad.wzbak"
            # Tampered, truncated, wrong key: refused before the database is touched.
            changed = bytearray(original)
            changed[len(changed) // 2] ^= 0x40
            bad.write_bytes(bytes(changed))
            with pytest.raises(BackupAuthenticationError):
                await restore_into(target, bad, KEY)
            bad.write_bytes(original[: len(original) - 200])
            with pytest.raises(BackupAuthenticationError):
                await restore_into(target, bad, KEY)
            with pytest.raises(BackupAuthenticationError):
                await restore_into(target, path, OTHER_KEY)
            assert await content_hashes(fresh) == empty

            # A target on a different migration is refused unless forced.
            await target.execute(
                "delete from supabase_migrations.schema_migrations "
                "where version = (select max(version) from supabase_migrations.schema_migrations)"
            )
            with pytest.raises(BackupError, match="migration"):
                await restore_into(target, path, KEY)
            assert await content_hashes(fresh) == empty
            report = await restore_into(target, path, KEY, force_version=True)
            assert report.rows > 0
        finally:
            await target.close()
        assert await content_hashes(fresh) == await content_hashes(source)

    # A database that never had the migrations is refused.
    async with scratch_database(admin_url, migrated=False) as bare:
        target = await asyncpg.connect(bare)
        try:
            with pytest.raises(BackupError, match="Apply the migrations"):
                await restore_into(target, path, KEY)
        finally:
            await target.close()


async def test_backup_without_sign_in_accounts(
    admin_url: str, now: dt.datetime, tmp_path: Path
) -> None:
    """auth.users is optional in a backup. Without it, the restore works only
    where the accounts still exist, and says so otherwise."""
    async with scratch_database(admin_url) as source:
        conn = await asyncpg.connect(source)
        try:
            await fill(conn)
        finally:
            await conn.close()
        path = tmp_path / "noauth.wzbak"
        result = await run_backup(source, KEY, None, now=now, out=path, auth="skip")
        assert result.manifest["includes_auth"] is False
        assert all(t["schema"] == "app" for t in result.manifest["tables"])
        before = await content_hashes(source)

        # A fresh database has no accounts: every profile would be an orphan.
        async with scratch_database(admin_url) as fresh:
            target = await asyncpg.connect(fresh)
            try:
                with pytest.raises(BackupError, match=r"auth\.users"):
                    await restore_into(target, path, KEY)
                # Rolled back completely.
                assert await target.fetchval("select count(*) from app.profiles") == 0
                assert await target.fetchval("select count(*) from app.courses") == 5
            finally:
                await target.close()

        # A project whose accounts survived (profiles made by the sign-up trigger).
        async with scratch_database(admin_url) as survivor:
            conn = await asyncpg.connect(source)
            target = await asyncpg.connect(survivor)
            try:
                for row in await conn.fetch(
                    "select id, email, raw_user_meta_data::text as meta, created_at from auth.users"
                ):
                    await target.execute(
                        "insert into auth.users (id, email, raw_user_meta_data, created_at) "
                        "values ($1, $2, $3::jsonb, $4)",
                        row["id"],
                        row["email"],
                        row["meta"],
                        row["created_at"],
                    )
                await target.execute("insert into auth.users (email) values ('late@example.test')")
                assert await target.fetchval("select count(*) from app.profiles") == 5
                with pytest.raises(BackupError, match="not empty"):
                    await restore_into(target, path, KEY)
                report = await restore_into(target, path, KEY, keep_existing_auth=True)
                assert report.accounts_without_profile == 1
            finally:
                await conn.close()
                await target.close()
            after = await content_hashes(survivor)
            for name, value in before.items():
                if name != "auth.users":
                    assert after[name] == value

        # A backup that has the accounts, restored where they must be kept.
        with_auth = tmp_path / "auth.wzbak"
        await run_backup(source, KEY, None, now=now, out=with_auth, auth="include")
        async with scratch_database(admin_url) as survivor:
            target = await asyncpg.connect(survivor)
            try:
                conn = await asyncpg.connect(source)
                try:
                    for row in await conn.fetch("select id, email from auth.users"):
                        await target.execute(
                            "insert into auth.users (id, email) values ($1, $2)",
                            row["id"],
                            row["email"],
                        )
                finally:
                    await conn.close()
                report = await restore_into(target, with_auth, KEY, keep_existing_auth=True)
                assert report.skipped == ["auth.users"]
                assert "auth.users" not in {t.qualified for t in report.tables}
            finally:
                await target.close()


async def test_a_failed_upload_keeps_the_old_backups(admin_url: str, now: dt.datetime) -> None:
    store = MemoryStore()
    store.corrupt_uploads = True
    stale = key_at(now - dt.timedelta(days=500))
    store.objects[stale] = b"an old backup"
    for n in (1, 2):
        store.objects[key_at(now - dt.timedelta(days=n))] = b"an earlier backup"
    async with scratch_database(admin_url) as source:
        with pytest.raises(BackupError, match="did not verify"):
            await run_backup(source, KEY, store, now=now)
    assert store.deleted == []
    assert stale in store.objects


async def test_backup_needs_a_role_that_sees_every_row(admin_url: str, now: dt.datetime) -> None:
    """The API's own role is subject to row-level security: a backup taken with
    it would silently miss rows, so it fails instead."""
    async with scratch_database(admin_url) as source:
        conn = await asyncpg.connect(source)
        try:
            await fill(conn)
            await conn.execute("set role wingz_api")
            writer = BackupWriter(Path(os.devnull), KEY)
            with pytest.raises(asyncpg.InsufficientPrivilegeError):
                await backup_db.dump_database(conn, writer, now=now, auth="skip")
            writer.abort()
        finally:
            await conn.close()


async def test_command_line(
    admin_url: str,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert await backup_db.main(["--generate-key"], env={}) == 0
    key_text = capsys.readouterr().out.strip()
    assert len(parse_key(key_text)) == 32

    async with scratch_database(admin_url) as source, scratch_database(admin_url) as fresh:
        conn = await asyncpg.connect(source)
        try:
            await fill(conn)
        finally:
            await conn.close()
        out = tmp_path / "cli.wzbak"
        env = {"BACKUP_DATABASE_URL": source, "BACKUP_ENCRYPTION_KEY": key_text}

        # No key, no database, no bucket: clear refusals, nothing written.
        assert await backup_db.main(["--no-upload", "--out", str(out)], env={}) == 2
        assert (
            await backup_db.main(
                ["--no-upload", "--out", str(out)], env={"BACKUP_DATABASE_URL": source}
            )
            == 1
        )
        assert await backup_db.main([], env=env) == 1  # storage is not configured
        assert not out.exists()
        capsys.readouterr()

        assert await backup_db.main(["--no-upload", "--out", str(out)], env=env) == 0
        printed = capsys.readouterr()
        # A public workflow log: totals, but no host and no table's row count.
        assert " tables, " in printed.out and "bytes encrypted" in printed.out
        assert "app.payments" not in printed.out and "host" not in printed.out
        assert "socket" not in printed.out
        if host := urlsplit(source).hostname:
            assert host not in printed.out + printed.err
        assert key_text not in printed.out + printed.err
        assert "example.test" not in printed.out
        out.unlink()
        assert await backup_db.main(["--no-upload", "--out", str(out), "--verbose"], env=env) == 0
        printed = capsys.readouterr()
        assert "app.payments: 3 rows" in printed.out
        assert "Backing up the database at host:" in printed.out
        assert key_text not in printed.out + printed.err

        assert await restore_db.main(["--from", str(out), "--verify-only"], env=env) == 0
        assert "table checksums match" in capsys.readouterr().out
        wrong = {**env, "BACKUP_ENCRYPTION_KEY": generate_key()}
        assert await restore_db.main(["--from", str(out), "--verify-only"], env=wrong) == 1
        assert "Restore refused" in capsys.readouterr().err
        assert await restore_db.main(["--from", str(out)], env=env) == 2

        # The live project is refused before anything else happens.
        monkeypatch.setenv("PRODUCTION_SUPABASE_REF", "liveprojectref")
        live = "postgresql://postgres.liveprojectref:x@aws-0-ap-south-1.pooler.supabase.test:5432/postgres"
        with pytest.raises(SystemExit, match="live project"):
            await restore_db.main(["--from", str(out), "--target", live], env=env)

        assert await restore_db.main(["--from", str(out), "--target", fresh], env=env) == 0
        assert "Row counts and checksums match" in capsys.readouterr().out
        assert await content_hashes(fresh) == await content_hashes(source)
        # And again: refused, exit code 1.
        assert await restore_db.main(["--from", str(out), "--target", fresh], env=env) == 1
        assert "not empty" in capsys.readouterr().err


async def test_a_run_that_cannot_prune_safely_says_so_and_fails(
    admin_url: str,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The backup is made and verified, nothing old is deleted, and the exit
    code is 3 so the workflow run fails and the owner hears about it."""
    store = MemoryStore()
    moment = dt.datetime.now(UTC)
    real = [key_at(moment - dt.timedelta(days=n), "aaaaaaaa") for n in range(1, 40)]
    for key in real:
        store.objects[key] = real_backup(tmp_path)
    # One second after a real backup of five days ago: "the newest of that day".
    decoy = key_at(moment - dt.timedelta(days=5, seconds=-1), "deadbeef")
    store.objects[decoy] = b"not a backup"
    monkeypatch.setattr(backup_db.S3BackupStore, "from_env", classmethod(lambda cls, env: store))

    async with scratch_database(admin_url) as source:
        env = {"BACKUP_DATABASE_URL": source, "BACKUP_ENCRYPTION_KEY": "ab" * 32}
        assert await backup_db.main([], env=env) == backup_db.EXIT_NOT_PRUNED
        printed = capsys.readouterr()
        assert "Uploaded and verified" in printed.out
        assert "NOTHING was deleted" in printed.out and "not pruned" in printed.err
        assert decoy not in printed.out + printed.err  # names only with --verbose
        assert store.deleted == [] and all(key in store.objects for key in real)

        del store.objects[decoy]
        assert await backup_db.main([], env=env) == 0
        assert store.deleted and decoy not in store.deleted
        assert "NOTHING was deleted" not in capsys.readouterr().out


# ---------------------------------------------------------------------------
# The scheduled workflow
# ---------------------------------------------------------------------------

WORKFLOW = Path(__file__).resolve().parents[3] / ".github" / "workflows" / "backup.yml"


def workflow_steps() -> tuple[str, list[str]]:
    """The text before the first step, and each step's text. Read as plain
    text: no YAML parser is a declared dependency."""
    text = "\n".join(
        line for line in WORKFLOW.read_text().splitlines() if not line.lstrip().startswith("#")
    )
    head, _, body = text.partition("\n    steps:\n")
    assert body, "the workflow has no steps"
    return head, [part for part in ("\n" + body).split("\n      - ") if part.strip()]


def test_the_workflow_gives_secrets_to_one_step_only() -> None:
    head, steps = workflow_steps()
    assert "secrets." not in head  # no workflow-level or job-level env
    assert "environment: backups" in head
    assert "permissions:\n  contents: read" in head

    # A line like `HAS_X: ${{ secrets.X != '' }}` passes true or false, not the value.
    def values_in(step: str) -> list[str]:
        return [ln for ln in step.splitlines() if "secrets." in ln and "!= '' }}" not in ln]

    holding = [step for step in steps if values_in(step)]
    values = [line for step in steps for line in values_in(step)]
    assert len(holding) == 1 and "scripts.backup_db" in holding[0]
    assert len(values) == 6 and all(line in holding[0] for line in values)
    assert "uses:" not in holding[0] and "--verbose" not in holding[0]
    # The check is told only whether a secret is set, and never echoes a value.
    check = steps[0]
    assert "Backup skipped" in check and check.count("!= '' }}") == 6
    assert "${{ secrets." not in check.split("run: |")[1]


def test_the_workflow_pins_actions_and_uses_no_cache() -> None:
    _, steps = workflow_steps()
    uses = [
        line.split("uses:")[1].strip()
        for line in WORKFLOW.read_text().splitlines()
        if "uses:" in line and not line.lstrip().startswith("#")
    ]
    assert len(uses) == 2
    for action in uses:
        reference, _, comment = action.partition(" # ")
        name, _, commit = reference.partition("@")
        assert name in ("actions/checkout", "astral-sh/setup-uv")
        assert len(commit) == 40 and set(commit) <= set("0123456789abcdef"), action
        assert comment.startswith("v"), "say which release the commit is"
    checkout = next(step for step in steps if "actions/checkout@" in step)
    assert "persist-credentials: false" in checkout
    # setup-uv caches by default on GitHub's runners, so it is switched off by name.
    setup = next(step for step in steps if "astral-sh/setup-uv@" in step)
    assert "enable-cache: false" in setup
    text = WORKFLOW.read_text()
    assert "enable-cache: true" not in text and "cache-dependency-glob" not in text
    assert "actions/cache" not in text
