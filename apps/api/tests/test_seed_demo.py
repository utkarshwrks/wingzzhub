"""scripts.seed_demo: the demo files, the guard, reset and seed.

Reset deletes almost everything, so these tests do not share the suite's
database: they create their own on the same throwaway server. Supabase Auth
is a fake that writes to the stub auth.users table.
"""

from __future__ import annotations

import copy
import dataclasses
import json
import re
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlsplit
from uuid import UUID

import asyncpg
import pytest
import pytest_asyncio

from scripts import seed_demo
from scripts.migrate import TargetRefusedError
from scripts.seed_demo import (
    EMPTIED_TABLES,
    INDIA,
    KEPT_TABLES,
    SEEDED_MODULES,
    TRIMMED_TABLES,
    AccountsFile,
    Content,
    DemoRefusedError,
    check_demo_target,
    lint_content,
    load_content,
    reset,
    seed,
)
from tests.conftest import MIGRATIONS, STUB, derive_dsn

LIVE = "liveprojectrefabcdef"
DEV = "devprojectrefabcdefg"
SECRET = "s3cr3t-Passw0rd"
POOLER = "aws-0-ap-south-1.pooler.supabase.com"
LIVE_URL = f"postgresql://postgres.{LIVE}:{SECRET}@{POOLER}:5432/postgres"
DEV_URL = f"postgresql://postgres:{SECRET}@db.{DEV}.supabase.co:5432/postgres"
UNKNOWN_URL = f"postgresql://postgres:{SECRET}@203.0.113.7:5432/postgres"
LOCAL_URL = "postgresql://postgres:x@localhost:5432/postgres"
ENV = {"PRODUCTION_SUPABASE_REF": LIVE}

ADMIN = "admin@wingzhub.dev"
STUDENT = "student@wingzhub.dev"


# --- The demo files -------------------------------------------------------------


@pytest.fixture(scope="module")
def content() -> Content:
    return load_content()


def test_the_demo_files_are_sound(content: Content) -> None:
    assert lint_content(content) == []


def test_every_quiz_question_has_one_right_answer_and_an_explanation(content: Content) -> None:
    assert len(content.quizzes) == 8
    states = sorted(q["state"] for q in content.quizzes)
    assert states == ["closed"] * 4 + ["draft", "open", "open", "scheduled"]
    for quiz in content.quizzes:
        assert 8 <= len(quiz["questions"]) <= 10, quiz["slug"]
        for question in quiz["questions"]:
            options = question["options"]
            assert len(options) >= 2, question["prompt"]
            assert len({o.strip().lower() for o in options}) == len(options), question["prompt"]
            # One declared answer, and it is exactly one of the options.
            assert options.count(question["answer"]) == 1, question["prompt"]
            assert len(question["explanation"].strip()) >= 15, question["prompt"]
    # The right answer is not always in the same place.
    for quiz in content.quizzes:
        places = {q["options"].index(q["answer"]) for q in quiz["questions"]}
        assert len(places) >= 2, quiz["slug"]


def test_nobody_in_the_demo_files_could_be_a_real_contact(content: Content) -> None:
    everyone = content.everyone()
    assert len(content.students) == 14
    assert len(content.general_users) == 2 and len(content.trainers) == 2
    for _, person in everyone:
        assert person["email"].endswith("@wingzhub.dev")
        assert person["phone"].startswith("+91 90000 0")
    text = json.dumps(
        [content.people, content.lessons, content.quizzes, content.library, content.counselling]
    )
    # No address or number other than the invented ones, and no secret.
    for address in set(re.findall(r"[\w.+-]+@[\w-]+\.[\w.]+", text)):
        assert address.endswith("@wingzhub.dev"), address
    for number in set(re.findall(r"\+91[\d ]+", text)):
        assert number.startswith("+91 90000 0"), number
    # No bare Indian mobile number either (ten digits beginning 6 to 9).
    assert re.findall(r"(?<![\d.])[6-9]\d{9}(?!\d)", text) == []
    assert "password" not in text.lower()
    for trainer in content.counselling["trainers"]:
        assert "placeholder" in trainer["meeting_url"]


def test_every_seeded_topic_has_lessons_with_text(content: Content) -> None:
    covered = {(lesson["course"], lesson["module"]) for lesson in content.lessons}
    assert covered == {(c, m) for c, modules in SEEDED_MODULES.items() for m in modules}


@pytest.mark.parametrize(
    ("change", "expected"),
    [
        (lambda c: c.quizzes[0]["questions"][0].update(answer="not an option"), "exactly one"),
        (
            lambda c: c.quizzes[0]["questions"][0].update(
                options=["goes", "goes", "go", "gone"], answer="go"
            ),
            "two options are the same",
        ),
        (lambda c: c.quizzes[0]["questions"][0].update(explanation=""), "explanation"),
        (lambda c: c.quizzes[0]["questions"][0].update(options=["goes"]), "2 to 6 options"),
        (lambda c: c.people["students"][1].update(email="someone@gmail.com"), "@wingzhub.dev"),
        (lambda c: c.people["students"][1].update(phone="+91 98765 43210"), "unused range"),
        (lambda c: c.quizzes[0]["attempts"][0].update(correct=11), "right answers"),
        (lambda c: c.quizzes[0].update(closes_in_days=3), "do not match the state"),
        (lambda c: c.lessons[0].update(notes="Lorem ipsum dolor sit amet " * 6), "placeholder"),
        (
            lambda c: c.people["students"][0]["enrollments"][0]["payments"][0].update(amount=99999),
            "more than the fee",
        ),
        (lambda c: c.counselling["bookings"][0].update(start="03:00"), "no slot"),
        (lambda c: c.weekly["words"][0].update(example="An honest answer."), "as written"),
        (lambda c: c.weekly["words"].append(dict(c.weekly["words"][0])), "a word appears twice"),
        (lambda c: c.weekly["practice_sets"][0]["questions"][0].update(answer=4), "0 to 3"),
        (
            lambda c: c.weekly["practice_sets"][-1].update(
                questions=c.weekly["practice_sets"][-1]["questions"][:4]
            ),
            "5 to 20 questions",
        ),
        (lambda c: c.weekly["boards"][1].update(words=["candid"]), "10 to 30 different words"),
        (lambda c: c.weekly["boards"][1].update(rc_sets=["pj-ideas"]), "general reading sets"),
        (lambda c: c.weekly["boards"][0].update(published=False), "are published"),
        (lambda c: c.corners["movies"][0].update(phrases=["one", "two"]), "5 to 10"),
        (
            lambda c: c.corners["movies"][0].update(watch_url="http://example.com/film"),
            "plain https",
        ),
        (
            lambda c: c.corners["mba"]["presentations"][0].update(slides_url="javascript:void(0)"),
            "plain https",
        ),
        (lambda c: c.corners["mba"]["case_studies"][0].update(body="Short."), "case text"),
    ],
)
def test_the_lint_catches_a_bad_edit(content: Content, change: Any, expected: str) -> None:
    edited = copy.deepcopy(content)
    change(edited)
    assert any(expected in problem for problem in lint_content(edited))


# --- The guard -------------------------------------------------------------------


def refused(url: str, env: dict[str, str], **options: Any) -> str:
    with pytest.raises(TargetRefusedError) as caught:
        check_demo_target(url, env, **options)
    assert SECRET not in str(caught.value)
    return str(caught.value)


def test_the_live_project_is_always_refused() -> None:
    for write in (False, True):
        assert "live project" in refused(LIVE_URL, ENV, write=write)
        # Naming it does not help: there is no way through.
        assert "live project" in refused(LIVE_URL, ENV, write=write, confirm=LIVE)
    assert "--production" not in refused(LIVE_URL, ENV, write=True, confirm=LIVE)


def test_a_project_that_cannot_be_identified_is_refused() -> None:
    assert "treated as" in refused(UNKNOWN_URL, ENV, write=False)
    assert "treated as" in refused(UNKNOWN_URL, ENV, write=True, confirm="203.0.113.7")


def test_the_guard_is_never_silently_off() -> None:
    assert "PRODUCTION_SUPABASE_REF" in refused(DEV_URL, {}, write=False)
    assert "ENVIRONMENT" in refused(
        DEV_URL, {**ENV, "ENVIRONMENT": "production"}, write=True, confirm=DEV
    )


def test_writing_to_a_remote_database_must_name_it() -> None:
    assert f"--confirm-target {DEV}" in refused(DEV_URL, ENV, write=True)
    assert "does not match" in refused(DEV_URL, ENV, write=True, confirm=LIVE)
    found = check_demo_target(DEV_URL, ENV, write=True, confirm=DEV)
    assert found.ref == DEV and SECRET not in found.shown
    # A dry run and a database on this machine need no confirmation.
    assert check_demo_target(DEV_URL, ENV, write=False).ref == DEV
    assert check_demo_target(LOCAL_URL, {}, write=True).local


@pytest.fixture
def no_database(monkeypatch: pytest.MonkeyPatch) -> None:
    async def must_not_connect(*_: Any, **__: Any) -> None:
        raise AssertionError("the script connected to a database")

    monkeypatch.setattr(seed_demo.asyncpg, "connect", must_not_connect)
    monkeypatch.setattr(seed_demo, "load_env_file", lambda: None)
    monkeypatch.setenv("PRODUCTION_SUPABASE_REF", LIVE)
    monkeypatch.delenv("ENVIRONMENT", raising=False)


@pytest.mark.usefixtures("no_database")
async def test_the_command_refuses_before_it_connects(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("MIGRATION_DATABASE_URL", LIVE_URL)
    for arguments in (
        ["reset"],
        ["seed"],
        ["reset", "--apply", "--yes-delete-test-data", "--confirm-target", LIVE],
        ["seed", "--apply", "--confirm-target", LIVE],
    ):
        with pytest.raises(TargetRefusedError):
            await seed_demo.main(arguments)
    # There is no flag that lets demo data into the live project.
    with pytest.raises(SystemExit):
        await seed_demo.main(["seed", "--apply", "--production", "--confirm-target", LIVE])

    monkeypatch.setenv("MIGRATION_DATABASE_URL", DEV_URL)
    with pytest.raises(TargetRefusedError):
        await seed_demo.main(["reset", "--apply", "--yes-delete-test-data"])
    with pytest.raises(TargetRefusedError):
        await seed_demo.main(["seed", "--apply"])
    # Deleting needs its own yes, on top of naming the database.
    assert await seed_demo.main(["reset", "--apply", "--confirm-target", DEV]) == 2
    printed = capsys.readouterr()
    assert "--yes-delete-test-data" in printed.err
    assert SECRET not in printed.out + printed.err

    monkeypatch.delenv("MIGRATION_DATABASE_URL")
    assert await seed_demo.main(["seed"]) == 2


async def test_lint_needs_no_database(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("MIGRATION_DATABASE_URL", raising=False)
    monkeypatch.setattr(seed_demo, "load_env_file", lambda: None)
    assert await seed_demo.main(["lint"]) == 0


def test_accounts_are_created_only_in_the_project_of_the_database() -> None:
    database = check_demo_target(DEV_URL, ENV, write=True, confirm=DEV)
    keys = {"SUPABASE_SECRET_KEY": SECRET, **ENV}
    with pytest.raises(DemoRefusedError, match="live project"):
        seed_demo.build_auth({**keys, "SUPABASE_URL": f"https://{LIVE}.supabase.co"}, database)
    with pytest.raises(DemoRefusedError, match="not the project of the database"):
        seed_demo.build_auth(
            {**keys, "SUPABASE_URL": "https://otherprojectrefxyz.supabase.co"}, database
        )
    with pytest.raises(DemoRefusedError, match="not set"):
        seed_demo.build_auth(ENV, database)


# --- A database of its own -------------------------------------------------------


@pytest_asyncio.fixture(scope="module")
async def demo_db(admin_url: str) -> AsyncIterator[asyncpg.Connection[Any]]:
    name = f"wingz_demo_{uuid.uuid4().hex[:10]}"
    root = await asyncpg.connect(admin_url)
    await root.execute(f'create database "{name}"')
    parts = urlsplit(admin_url)
    conn = await asyncpg.connect(
        derive_dsn(
            admin_url,
            user=parts.username or "postgres",
            password=parts.password or "",
            database=name,
        )
    )
    try:
        await conn.execute(STUB.read_text())
        for migration in sorted(MIGRATIONS.glob("*.sql")):
            await conn.execute(migration.read_text())
        yield conn
    finally:
        await conn.close()
        await root.execute(f'drop database if exists "{name}" with (force)')
        await root.close()


class FakeAuth:
    """Supabase Auth's admin API, on the stub auth.users table."""

    def __init__(self, conn: asyncpg.Connection[Any]) -> None:
        self._conn = conn
        self.passwords: dict[str, str] = {}
        self.banned: dict[UUID, bool] = {}

    async def create_user(self, email: str, password: str, full_name: str) -> UUID:
        user_id: UUID = await self._conn.fetchval(
            "insert into auth.users (email, raw_user_meta_data) "
            "values ($1, jsonb_build_object('full_name', $2::text)) returning id",
            email,
            full_name,
        )
        self.passwords[email] = password
        return user_id

    async def set_banned(self, user_id: UUID, banned: bool) -> None:
        self.banned[user_id] = banned

    async def aclose(self) -> None:
        return None


async def add_user(conn: asyncpg.Connection[Any], email: str, role: str) -> UUID:
    user_id: UUID = await conn.fetchval(
        "insert into auth.users (email) values ($1) returning id", email
    )
    await conn.execute(
        "update app.profiles set role = $2::app.user_role, full_name = $3 where id = $1",
        user_id,
        role,
        email.split("@", maxsplit=1)[0],
    )
    return user_id


JUNK = """
with c as (
  insert into app.courses (slug, title, is_published) values ('e2e-course', 'E2E course', true)
  returning id
), m as (
  insert into app.course_modules (course_id, slug, title)
  select id, 'e2e-module', 'E2E module' from c returning id
), l as (
  insert into app.lessons (module_id, title) select id, 'E2E lesson' from m returning id
)
insert into app.lesson_assets (lesson_id, kind, title, external_url)
select id, 'link', 'E2E link', 'https://example.com/' from l;

insert into app.course_modules (course_id, slug, title)
select id, 'qa-module', 'QA module' from app.courses where slug = 'spoken-english';
insert into app.lessons (id, module_id, title, body)
select '00000000-0000-4000-8000-000000000001', m.id, 'A lesson the academy wrote', 'Notes'
from app.course_modules m join app.courses c on c.id = m.course_id
where c.slug = 'spoken-english' and m.slug = 'tenses';
insert into app.lesson_assets (lesson_id, kind, title, storage_key, original_name, content_type,
                               size_bytes)
values ('00000000-0000-4000-8000-000000000001', 'pdf', 'Old file', 'lessons/abc', 'a.pdf',
        'application/pdf', 10);

insert into app.enrollments (id, user_id, course_id, fee_amount)
select '00000000-0000-4000-8000-000000000002', $1, id, 1000 from app.courses
where slug = 'spoken-english';
insert into app.enrollments (user_id, course_id) select $1, id from app.courses
where slug = 'e2e-course';
insert into app.enrollments (user_id, course_id) select $3, id from app.courses
where slug = 'campus-placement';
insert into app.payments (user_id, enrollment_id, amount, mode, recorded_by)
values ($1, '00000000-0000-4000-8000-000000000002', 500, 'cash', $4);
insert into app.lesson_progress (user_id, lesson_id)
values ($3, '00000000-0000-4000-8000-000000000001');
insert into app.asset_progress (user_id, asset_id, position_seconds)
select $3, id, 12 from app.lesson_assets where storage_key = 'lessons/abc';

insert into app.quizzes (id, course_id, title, starts_at, ends_at, duration_minutes, is_published)
select '00000000-0000-4000-8000-000000000003', id, 'QA quiz 1', now() - interval '1 day',
       now() + interval '1 day', 10, true
from app.courses where slug = 'spoken-english';
insert into app.quiz_questions (id, quiz_id, position, prompt, options)
values ('00000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000003', 1,
        'Q?', '["a", "b"]');
insert into app.quiz_answer_keys (question_id, correct_index)
values ('00000000-0000-4000-8000-000000000004', 0);
insert into app.quiz_attempts (id, quiz_id, user_id)
values ('00000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000003', $1);
insert into app.quiz_attempt_answers (attempt_id, question_id, selected_index)
values ('00000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000004', 1);

insert into app.trainer_profiles (user_id, bio, meeting_url, accepts_bookings)
values ($2, 'QA trainer', 'https://meet.example.com/qa', true);
insert into app.trainer_availability (trainer_id, weekday, start_time, end_time)
values ($2, 1, '10:00', '12:00');
insert into app.trainer_availability_exceptions (trainer_id, on_date, kind)
values ($2, current_date + 3, 'unavailable');
insert into app.bookings (id, series_id, trainer_id, student_id, starts_at, ends_at)
values ('00000000-0000-4000-8000-000000000006', '00000000-0000-4000-8000-000000000006', $2, $1,
        now() + interval '2 days', now() + interval '2 days 30 minutes');
insert into app.email_outbox (to_user_id, kind, payload) values ($1, 'booking_confirmed', '{}');
insert into app.email_outbox (to_user_id, kind, payload) values ($3, 'booking_confirmed', '{}');

insert into app.library_items (kind, title, url) values ('article', 'QA item', 'https://example.com/a');
insert into app.submissions (user_id, kind, url)
values ($1, 'linkedin', 'https://www.linkedin.com/in/qa-profile');
insert into app.uploads (owner_id, purpose, storage_key, original_name, declared_content_type,
                         declared_size_bytes)
values ($1, 'resume', 'resumes/qa', 'cv.pdf', 'application/pdf', 100);
insert into app.user_devices (user_id, device_hash) values ($3, repeat('a', 64)), ($1, repeat('b', 64));
insert into app.idempotency_keys (user_id, key, route, request_hash, response_status, response_body)
values ($4, 'key-12345678', 'POST /x', repeat('c', 64), 201, '{}');
insert into app.access_log (user_id, resource_type, resource_id) values ($3, 'lesson', gen_random_uuid());
insert into app.security_flags (user_id, kind) values ($1, 'device_limit');
insert into app.audit_log (actor_id, actor_role, action) values
  ($4, 'admin', 'student.created'), ($1, 'student', 'auth.sign_in'), ($3, 'student', 'auth.sign_in');

insert into app.companies (id, slug, name, source_url, checked_on, status, reviewed_by, created_by)
values ('00000000-0000-4000-8000-000000000007', 'acme', 'Acme', 'https://example.com/acme',
        current_date, 'approved', $2, $4);
insert into app.company_rounds (company_id, position, name, source_url, checked_on)
values ('00000000-0000-4000-8000-000000000007', 1, 'Aptitude', 'https://example.com/acme',
        current_date);
insert into app.questions (id, company_id, topic, kind, source_url, prompt, status, reviewed_by)
values ('00000000-0000-4000-8000-000000000008', '00000000-0000-4000-8000-000000000007', 'Ratios',
        'aptitude', 'https://example.com/q', 'What is 2 + 2?', 'approved', $2),
       ('00000000-0000-4000-8000-000000000009', null, 'HR', 'hr', 'https://example.com/q',
        'Tell me about yourself.', 'rejected', $4);
insert into app.question_progress (user_id, question_id)
values ($1, '00000000-0000-4000-8000-000000000008');
insert into app.ai_sessions (id, user_id, kind, topic)
values ('00000000-0000-4000-8000-00000000000a', $1, 'extempore', 'A topic to speak on');
insert into app.ai_turns (session_id, position, speaker, content)
values ('00000000-0000-4000-8000-00000000000a', 1, 'student', 'Hello');
insert into app.ai_usage (user_id, day, kind, count) values ($1, current_date, 'extempore', 1);
insert into app.ai_call_counts (session_id, user_id, day, calls)
values ('00000000-0000-4000-8000-00000000000a', $1, current_date, 2);
insert into app.service_keys (name, key_hash) values ('outbox', repeat('d', 64));
insert into app.ai_provider_usage (provider, model, day, requests)
values ('fake', 'fake-model', current_date, 3);
insert into app.referral_codes (id, code, discount_type, discount_value, created_by)
values ('00000000-0000-4000-8000-00000000000b', 'E2ECODE10', 'percent', 10, $4);
insert into app.referral_redemptions (code_id, user_id, code, discount_type, discount_value)
values ('00000000-0000-4000-8000-00000000000b', $1, 'E2ECODE10', 'percent', 10);
insert into app.gd_topics (id, title, category, is_published)
values ('00000000-0000-4000-8000-00000000000c', 'QA topic', 'QA', true);
insert into app.gd_topic_notes (topic_id, facts)
values ('00000000-0000-4000-8000-00000000000c', 'QA facts');
insert into app.words (id, word, part_of_speech, meaning, example, is_published)
values ('00000000-0000-4000-8000-00000000000d', 'qaword', 'noun', 'a QA word', 'A qaword.', true);
insert into app.practice_sets (id, kind, title, passage, is_published)
values ('00000000-0000-4000-8000-00000000000e', 'rc', 'QA set', 'QA passage', true);
insert into app.practice_questions (id, set_id, position, prompt, options)
values ('00000000-0000-4000-8000-00000000000f', '00000000-0000-4000-8000-00000000000e', 1,
        'QA?', '["a", "b", "c", "d"]');
insert into app.practice_answer_keys (question_id, correct_index)
values ('00000000-0000-4000-8000-00000000000f', 0);
insert into app.practice_attempts (set_id, user_id)
values ('00000000-0000-4000-8000-00000000000e', $1);
insert into app.notice_boards (id, week_start)
values ('00000000-0000-4000-8000-000000000010', date '2026-12-21');
insert into app.notice_board_gd_topics (board_id, topic_id, position)
values ('00000000-0000-4000-8000-000000000010', '00000000-0000-4000-8000-00000000000c', 1);
insert into app.notice_board_rc_sets (board_id, set_id, position)
values ('00000000-0000-4000-8000-000000000010', '00000000-0000-4000-8000-00000000000e', 1);
insert into app.notice_board_words (board_id, word_id, position)
values ('00000000-0000-4000-8000-000000000010', '00000000-0000-4000-8000-00000000000d', 1);
insert into app.movies (title, year, genres, difficulty, why_watch, phrases)
values ('QA film', 2001, '{Drama}', 'easy', 'QA', '{one,two,three,four,five}');
insert into app.mba_case_studies (title, topic, summary, body) values ('QA case', 'QA', 'QA', 'QA');
insert into app.mba_presentation_topics (title, category, brief) values ('QA topic', 'QA', 'QA');
insert into app.mba_presentations (title, what_works) values ('QA deck', 'QA');
insert into app.game_rounds (id, user_id, game, day, total)
values ('00000000-0000-4000-8000-000000000011', $1, 'scramble', current_date, 1);
insert into app.game_round_items (round_id, position, word_id, prompt, scrambled, answer)
values ('00000000-0000-4000-8000-000000000011', 1, '00000000-0000-4000-8000-00000000000d',
        'a QA word', 'drowaq', 'qaword');
insert into app.writing_prompts (id, kind, title, instructions, is_published)
values ('00000000-0000-4000-8000-000000000012', 'essay', 'QA essay', 'QA', true);
insert into app.writing_prompt_notes (prompt_id, reviewer_notes)
values ('00000000-0000-4000-8000-000000000012', 'QA notes');
insert into app.writing_attempts
  (id, prompt_id, user_id, kind, body, status, word_count, submitted_at)
values ('00000000-0000-4000-8000-000000000013', '00000000-0000-4000-8000-000000000012', $1,
        'essay', 'QA text', 'submitted', 2, now());
insert into app.writing_reviews (attempt_id, user_id, review)
values ('00000000-0000-4000-8000-000000000013', $1, '{}');
insert into app.gd_sessions (id, user_id, topic_id, topic_title, week_start)
values ('00000000-0000-4000-8000-000000000014', $1, '00000000-0000-4000-8000-00000000000c',
        'QA topic', current_date);
insert into app.gd_turns (session_id, turn_no, user_id, point)
values ('00000000-0000-4000-8000-000000000014', 1, $1, repeat('QA point of view. ', 4));
insert into app.ai_chunks (source_type, source_id, chunk_no, visibility, body, content_hash)
values ('word', '00000000-0000-4000-8000-00000000000d', 0, 'students', 'QA', repeat('a', 64));
insert into app.ai_index_jobs (source_type, source_id, status)
values ('word', '00000000-0000-4000-8000-00000000000d', 'failed');
insert into app.ai_index_state (active_model, active_version, target_model, target_version)
values ('qa-model', 1, 'qa-model', 1);
insert into app.ai_feature_usage (user_id, day, feature, calls)
values ($1, current_date, 'gd_review', 1);
insert into app.ai_daily_totals (day, feature, calls) values (current_date, 'gd_review', 1);
insert into app.ai_call_log (feature, outcome) values ('gd_review', 'ok');
insert into app.jobs (id, source, external_id, title, company, kind, description, apply_url)
values ('00000000-0000-4000-8000-000000000015', 'himalayas', 'qa-1', 'QA job', 'QA company',
        'internship', 'QA description', 'https://example.org/apply');
insert into app.job_sync_runs (source, ok) values ('himalayas', true);
insert into app.career_profiles (user_id, source, experience_level, target_roles)
values ($1, 'form', 'student', '{QA role}');
insert into app.career_extractions (user_id, source, resume_text) values ($1, 'text', 'QA');
insert into app.job_matches (user_id, job_id, profile_version, score, strength)
values ($1, '00000000-0000-4000-8000-000000000015', 1, 0.5, 'low');
insert into app.job_explanations (user_id, job_id, profile_version, explanation)
values ($1, '00000000-0000-4000-8000-000000000015', 1, '{}');
"""


async def counts(conn: asyncpg.Connection[Any]) -> dict[str, int]:
    tables = [r["tablename"] for r in await conn.fetch(
        "select tablename from pg_tables where schemaname = 'app'"
    )]  # fmt: skip
    found = {t: int(await conn.fetchval(f"select count(*) from app.{t}")) for t in tables}
    found["auth.users"] = int(await conn.fetchval("select count(*) from auth.users"))
    return found


@pytest_asyncio.fixture(scope="module")
async def after_reset(demo_db: asyncpg.Connection[Any]) -> dict[str, Any]:
    """A database full of test data, reset. Returns what was there before."""
    admin = await add_user(demo_db, ADMIN, "admin")
    student = await add_user(demo_db, STUDENT, "student")
    junk_student = await add_user(demo_db, "qa.student.1797990713690@wingzhub.dev", "student")
    junk_trainer = await add_user(demo_db, "qa.trainer.1797990713690@wingzhub.dev", "trainer")
    await add_user(demo_db, "e2e.user@wingzhub.dev", "user")
    await add_user(demo_db, "second.admin@wingzhub.dev", "admin")
    script = JUNK
    for number, user_id in enumerate([junk_student, junk_trainer, student, admin], start=1):
        script = script.replace(f"${number}", f"'{user_id}'::uuid")
    await demo_db.execute(script)
    before = await counts(demo_db)
    kept_before = {
        t: await demo_db.fetch(f"select * from app.{t} order by 1, 2") for t in KEPT_TABLES
    }

    # A dry run changes nothing.
    dry = await reset(demo_db, [ADMIN, STUDENT], apply=False)
    assert await counts(demo_db) == before
    applied = await reset(demo_db, [ADMIN, STUDENT], apply=True)
    assert dry == applied
    return {"before": before, "kept": kept_before, "ids": {"admin": admin, "student": student}}


async def test_every_table_is_either_kept_or_emptied(demo_db: asyncpg.Connection[Any]) -> None:
    tables = {r["tablename"] for r in await demo_db.fetch(
        "select tablename from pg_tables where schemaname = 'app'"
    )}  # fmt: skip
    assert tables == set(EMPTIED_TABLES) | set(KEPT_TABLES) | set(TRIMMED_TABLES)
    assert not set(EMPTIED_TABLES) & set(KEPT_TABLES)


async def test_reset_empties_everything_that_is_not_kept(
    demo_db: asyncpg.Connection[Any], after_reset: dict[str, Any]
) -> None:
    before, after = after_reset["before"], await counts(demo_db)
    for table in EMPTIED_TABLES:
        assert before[table] > 0, f"{table} was not arranged"
        assert after[table] == 0, table


async def test_reset_keeps_exactly_the_keep_list(
    demo_db: asyncpg.Connection[Any], after_reset: dict[str, Any]
) -> None:
    after = await counts(demo_db)
    # The two sign-ins, with the ids they had: their passwords live in Supabase
    # Auth under those ids and are not touched.
    people = await demo_db.fetch("select id, email, role::text as role from app.profiles")
    assert {(r["email"], r["role"]) for r in people} == {(ADMIN, "admin"), (STUDENT, "student")}
    assert {r["id"] for r in people} == set(after_reset["ids"].values())
    assert {r["email"] for r in await demo_db.fetch("select email from auth.users")} == {
        ADMIN,
        STUDENT,
    }
    assert after["auth.users"] == 2

    # The five courses and their thirty topics, and nothing else.
    topics = await demo_db.fetch(
        "select c.slug as course, m.slug as module from app.course_modules m "
        "join app.courses c on c.id = m.course_id"
    )
    assert {(r["course"], r["module"]) for r in topics} == {
        (c, m) for c, modules in SEEDED_MODULES.items() for m in modules
    }
    assert after["courses"] == 5
    # A lesson under a kept topic stays (it may be real content); its file does not.
    assert [r["title"] for r in await demo_db.fetch("select title from app.lessons")] == [
        "A lesson the academy wrote"
    ]

    # Settings, features, upload rules, topics, the question bank, service keys.
    for table in KEPT_TABLES:
        assert after[table] == after_reset["before"][table] > 0, table
    for table in ("feature_access", "feature_access_courses", "settings", "upload_rules",
                  "extempore_topics", "service_keys"):  # fmt: skip
        rows = await demo_db.fetch(f"select * from app.{table} order by 1, 2")
        assert rows == after_reset["kept"][table], table
    # The question bank keeps its review state. Only the name of a reviewer
    # whose account is gone is cleared, as the schema's foreign keys say.
    questions = await demo_db.fetch(
        "select id, status::text as status, prompt, reviewed_by from app.questions order by id"
    )
    assert [(r["status"], r["prompt"]) for r in questions] == [
        ("approved", "What is 2 + 2?"),
        ("rejected", "Tell me about yourself."),
    ]
    assert [r["reviewed_by"] for r in questions] == [None, after_reset["ids"]["admin"]]
    assert await demo_db.fetchval("select status::text from app.companies") == "approved"


async def test_reset_refuses_when_it_could_not_keep_an_admin(
    demo_db: asyncpg.Connection[Any], after_reset: dict[str, Any]
) -> None:
    before = await counts(demo_db)
    with pytest.raises(DemoRefusedError, match="not all in this database"):
        await reset(demo_db, [ADMIN, "nobody@wingzhub.dev"], apply=True)
    with pytest.raises(DemoRefusedError, match="active admin"):
        await reset(demo_db, [STUDENT], apply=True)
    assert await counts(demo_db) == before


# --- seed -------------------------------------------------------------------------


@pytest.fixture(scope="module")
def accounts(tmp_path_factory: pytest.TempPathFactory) -> AccountsFile:
    path = tmp_path_factory.mktemp("accounts") / ".dev-accounts.json"
    path.write_text(
        json.dumps(
            {
                "admin": {"email": ADMIN, "password": "kept-admin-secret"},
                "student": {"email": STUDENT, "temporary_password": "kept-student-secret"},
            }
        )
    )
    return AccountsFile(path)


NOW = datetime(2027, 1, 13, 9, 30, tzinfo=UTC)  # a Wednesday afternoon in India


@pytest_asyncio.fixture(scope="module")
async def seeded(
    demo_db: asyncpg.Connection[Any],
    after_reset: dict[str, Any],
    content: Content,
    accounts: AccountsFile,
) -> dict[str, Any]:
    auth = FakeAuth(demo_db)
    report = await seed(demo_db, content, auth, accounts, now=NOW)
    return {"auth": auth, "report": report, "counts": await counts(demo_db)}


async def test_seed_loads_the_whole_demo_set(
    demo_db: asyncpg.Connection[Any], seeded: dict[str, Any], content: Content
) -> None:
    found = seeded["counts"]
    assert found["profiles"] == 1 + 14 + 2 + 2
    roles = await demo_db.fetch(
        "select role::text as role, status::text as status, count(*) as n "
        "from app.profiles group by 1, 2"
    )
    assert {(r["role"], r["status"]): r["n"] for r in roles} == {
        ("admin", "active"): 1,
        ("student", "active"): 13,
        ("student", "blocked"): 1,
        ("trainer", "active"): 2,
        ("user", "active"): 2,
    }
    assert found["enrollments"] == 27
    assert found["payments"] == sum(
        len(e["payments"]) for s in content.students for e in s["enrollments"]
    )
    assert found["lessons"] == len(content.lessons) + 1  # and the one that was kept
    assert found["quizzes"] == 8 and found["library_items"] == 12
    assert found["trainer_profiles"] == 2 and found["bookings"] == 8
    # Nothing that needs a stored file, no AI practice, no waiting mail.
    for table in ("lesson_assets", "uploads", "submissions", "ai_sessions", "email_outbox",
                  "user_devices", "security_flags"):  # fmt: skip
        assert found[table] == 0, table
    assert seeded["report"].notes  # counselling is still "coming soon" after the migrations


async def test_the_weekly_content_is_what_the_brief_asks_for(
    demo_db: asyncpg.Connection[Any], seeded: dict[str, Any], content: Content
) -> None:
    found = seeded["counts"]
    assert (found["gd_topics"], found["gd_topic_notes"], found["words"]) == (12, 12, 80)
    assert found["movies"] == 10
    assert found["mba_case_studies"] == 6
    assert found["mba_presentation_topics"] == 8 and found["mba_presentations"] == 4
    kinds = await demo_db.fetch(
        "select kind::text as kind, track::text as track, count(*) as n, "
        "bool_and(is_published) as live from app.practice_sets group by 1, 2"
    )
    assert {(r["kind"], r["track"]): (r["n"], r["live"]) for r in kinds} == {
        ("rc", "general"): (3, True),
        ("rc", "cat"): (3, True),
        ("parajumble", "cat"): (4, True),
    }
    # Every question has its key, in the table students have no policy on.
    assert found["practice_questions"] == found["practice_answer_keys"] > 40

    # Three boards: last week and this week published, next week still a draft.
    today = NOW.astimezone(INDIA).date()
    monday = today - timedelta(days=today.isoweekday() - 1)
    boards = await demo_db.fetch(
        """
        select b.week_start - $1::date as offset_days, b.is_published,
               (select count(*) from app.notice_board_gd_topics x where x.board_id = b.id) as gd,
               (select count(*) from app.notice_board_rc_sets x where x.board_id = b.id) as rc,
               (select count(*) from app.notice_board_words x where x.board_id = b.id) as words
        from app.notice_boards b order by b.week_start
        """,
        monday,
    )
    assert [(r["offset_days"], r["is_published"]) for r in boards] == [
        (-7, True),
        (0, True),
        (7, False),
    ]
    for row in boards:
        assert 1 <= row["gd"] <= 5 and 1 <= row["rc"] <= 5 and 10 <= row["words"] <= 30
    # A board never carries a set a student could not open from it.
    assert not await demo_db.fetchval(
        "select count(*) from app.notice_board_rc_sets x join app.practice_sets s "
        "on s.id = x.set_id where s.kind <> 'rc' or not s.is_published"
    )

    # Nothing in the demo set needs a stored file.
    assert not await demo_db.fetchval(
        "select (select count(*) from app.mba_case_studies where storage_key is not null) + "
        "(select count(*) from app.mba_presentations where storage_key is not null)"
    )
    # Every word can be played in Meaning Match; most in the other two games.
    playable = await demo_db.fetchval(
        "select count(*) from app.words w where app.word_blank(w.word, w.example) is not null"
    )
    assert playable == 80


async def test_a_parajumble_key_puts_the_shuffled_sentences_back_in_order(
    demo_db: asyncpg.Connection[Any], seeded: dict[str, Any], content: Content
) -> None:
    written = {
        (s["title"], position): q["sentences"]
        for s in content.weekly["practice_sets"]
        if s["kind"] == "parajumble"
        for position, q in enumerate(s["questions"], start=1)
    }
    rows = await demo_db.fetch(
        "select s.title, q.position, q.options, k.correct_order, k.correct_index "
        "from app.practice_questions q join app.practice_sets s on s.id = q.set_id "
        "join app.practice_answer_keys k on k.question_id = q.id where s.kind = 'parajumble'"
    )
    assert len(rows) == len(written) == 21
    for row in rows:
        shown, order = json.loads(row["options"]), list(row["correct_order"])
        sentences = written[(row["title"], row["position"])]
        assert row["correct_index"] is None
        assert [shown[place] for place in order] == sentences
        assert shown != sentences  # never handed over already solved


async def test_the_showcase_student_lands_on_a_full_account(
    demo_db: asyncpg.Connection[Any],
    seeded: dict[str, Any],
    after_reset: dict[str, Any],
    content: Content,
) -> None:
    student = after_reset["ids"]["student"]
    row = await demo_db.fetchrow("select * from app.profiles where id = $1", student)
    assert row is not None
    assert (row["full_name"], row["must_change_password"], row["status"]) == (
        "Aditi Sharma",
        False,
        "active",
    )
    courses = await demo_db.fetch(
        "select c.slug, f.fee_amount, f.paid_amount, f.due_amount "
        "from app.enrollment_fee_summary f join app.courses c on c.id = f.course_id "
        "where f.user_id = $1 order by 1",
        student,
    )
    assert [(r["slug"], int(r["paid_amount"]), int(r["due_amount"])) for r in courses] == [
        ("campus-placement", 4000, 5000),
        ("spoken-english", 6000, 0),
    ]
    done = await demo_db.fetchval(
        "select count(*) from app.lesson_progress where user_id = $1 and status = 'completed'",
        student,
    )
    assert done >= 8
    attempts = await demo_db.fetch(
        "select q.title, a.score, a.total from app.quiz_attempts a "
        "join app.quizzes q on q.id = a.quiz_id where a.user_id = $1 order by 1",
        student,
    )
    assert [(r["title"], r["score"], r["total"]) for r in attempts] == [
        ("Articles and prepositions", 8, 10),
        ("Email and message writing", 9, 9),
        ("Tenses in everyday conversation", 9, 10),
    ]
    upcoming = await demo_db.fetch(
        "select status::text as status from app.bookings where student_id = $1 and starts_at > $2",
        student,
        NOW,
    )
    assert [r["status"] for r in upcoming] == ["booked"]
    # Only the student who has never used the site is still shown as
    # "not signed in yet"; she has no progress, attempts or sessions.
    # Nobody sat a quiz in the middle of the night.
    hours = await demo_db.fetch(
        "select extract(hour from started_at at time zone 'Asia/Kolkata')::int as h "
        "from app.quiz_attempts"
    )
    assert hours
    assert all(8 <= r["h"] < 22 for r in hours)
    waiting = await demo_db.fetch(
        "select email::text as email from app.profiles where must_change_password"
    )
    idle = [s["email"] for s in content.students if s.get("never_signed_in")]
    assert [r["email"] for r in waiting] == idle
    assert len(idle) == 1
    used = await demo_db.fetchval(
        """
        select (select count(*) from app.lesson_progress where user_id = p.id)
             + (select count(*) from app.quiz_attempts where user_id = p.id)
             + (select count(*) from app.bookings where student_id = p.id)
             + (select count(*) from app.audit_log where actor_id = p.id)
        from app.profiles p where p.email = $1
        """,
        idle[0],
    )
    assert used == 0


async def test_quizzes_are_in_the_states_the_files_say(
    demo_db: asyncpg.Connection[Any], seeded: dict[str, Any]
) -> None:
    rows = await demo_db.fetch(
        """
        select q.title,
               case when not q.is_published then 'draft' when $1 < q.starts_at then 'scheduled'
                    when $1 < q.ends_at then 'live' else 'closed' end as state,
               (select count(*) from app.quiz_questions x where x.quiz_id = q.id) as questions,
               (select count(*) from app.quiz_attempts a where a.quiz_id = q.id) as attempts
        from app.quizzes q
        """,
        NOW,
    )
    states = sorted((r["state"], r["attempts"]) for r in rows)
    assert states == [
        ("closed", 6), ("closed", 6), ("closed", 6), ("closed", 7),
        ("draft", 0), ("live", 2), ("live", 4), ("scheduled", 0),
    ]  # fmt: skip
    assert all(8 <= r["questions"] <= 10 for r in rows)
    # Every attempt fits its quiz: inside the window, within the time allowed,
    # finished before now, and scored as the app scores (app.rescore_quiz).
    bad = await demo_db.fetchval(
        """
        select count(*) from app.quiz_attempts a join app.quizzes q on q.id = a.quiz_id
        where a.started_at < q.starts_at or a.submitted_at > least(q.ends_at, $1)
           or a.submitted_at > a.deadline_at or a.time_seconds > q.duration_minutes * 60
           or a.total <> (select count(*) from app.quiz_questions x where x.quiz_id = q.id)
           or a.score <> (
             select count(*) from app.quiz_attempt_answers s
             join app.quiz_answer_keys k on k.question_id = s.question_id
             where s.attempt_id = a.id and s.selected_index = k.correct_index)
           or not exists (
             select 1 from app.enrollments e
             where e.user_id = a.user_id and e.course_id = q.course_id
               and e.starts_on <= (a.started_at at time zone 'Asia/Kolkata')::date)
        """,
        NOW,
    )
    assert bad == 0
    # Scores and times differ, so a leaderboard has an order.
    spread = await demo_db.fetch(
        "select count(distinct (score, time_seconds)) as n, count(*) as all "
        "from app.quiz_attempts group by quiz_id"
    )
    assert all(r["n"] == r["all"] for r in spread)


async def test_fees_and_access_cover_the_cases_an_admin_looks_for(
    demo_db: asyncpg.Connection[Any], seeded: dict[str, Any]
) -> None:
    today = NOW.astimezone(seed_demo.INDIA).date()
    fees = await demo_db.fetch(
        "select f.total_fee, f.total_paid, f.total_due from app.student_fee_summary f "
        "join app.profiles p on p.id = f.user_id where p.role = 'student'"
    )
    assert sum(1 for r in fees if r["total_due"] == 0) >= 3
    assert sum(1 for r in fees if r["total_due"] > 0 and r["total_paid"] > 0) >= 3
    assert sum(1 for r in fees if r["total_paid"] == 0) == 1
    ends = [
        r["access_until"] for r in await demo_db.fetch("select access_until from app.enrollments")
    ]
    assert any(today <= d <= today + timedelta(days=10) for d in ends)
    assert any(d < today for d in ends)
    modes = await demo_db.fetch("select distinct mode::text as mode from app.payments")
    assert {r["mode"] for r in modes} == {"cash", "upi", "bank_transfer", "card", "other"}
    # A payment is never dated before the enrollment or after today.
    assert await demo_db.fetchval(
        "select count(*) from app.payments p join app.enrollments e on e.id = p.enrollment_id "
        "where p.paid_on < e.starts_on or p.paid_on > $1",
        today,
    ) == 0  # fmt: skip
    blocked = await demo_db.fetchrow(
        "select id, blocked_reason from app.profiles where status = 'blocked'"
    )
    assert blocked is not None and blocked["blocked_reason"]
    assert seeded["auth"].banned == {blocked["id"]: True}


async def test_counselling_is_consistent(
    demo_db: asyncpg.Connection[Any], seeded: dict[str, Any]
) -> None:
    rows = await demo_db.fetch(
        "select status::text as status, cancelled_by_kind, starts_at > $1 as ahead, "
        "outcome_by is not null as marked from app.bookings",
        NOW,
    )
    summary = sorted((r["status"], r["cancelled_by_kind"] or "", r["ahead"]) for r in rows)
    assert summary == [
        ("booked", "", True), ("booked", "", True), ("booked", "", True),
        ("cancelled", "student", False), ("cancelled", "trainer", False),
        ("completed", "", False), ("completed", "", False), ("completed", "", False),
    ]  # fmt: skip
    assert all(r["marked"] == (r["status"] == "completed") for r in rows)
    # Every session sits on a slot of its trainer's weekly hours, and the
    # meeting links pass the rule the app applies.
    assert await demo_db.fetchval(
        """
        select count(*) from app.bookings b where not exists (
          select 1 from app.trainer_availability a
          where a.trainer_id = b.trainer_id
            and a.weekday = extract(isodow from b.starts_at at time zone 'Asia/Kolkata')
            and (b.starts_at at time zone 'Asia/Kolkata')::time >= a.start_time
            and (b.ends_at at time zone 'Asia/Kolkata')::time <= a.end_time
            and b.ends_at - b.starts_at = make_interval(mins => a.slot_minutes))
        """
    ) == 0  # fmt: skip
    assert await demo_db.fetchval(
        "select bool_and(app.meeting_url_is_safe(meeting_url) and accepts_bookings) "
        "from app.trainer_profiles"
    )
    # The day off is ahead, and nobody is booked on it.
    assert await demo_db.fetchval(
        "select count(*) from app.trainer_availability_exceptions x where x.on_date > $1::date "
        "and not exists (select 1 from app.bookings b where b.trainer_id = x.trainer_id "
        "and (b.starts_at at time zone 'Asia/Kolkata')::date = x.on_date)",
        NOW,
    ) == 1  # fmt: skip
    assert await demo_db.fetchval("select count(*) from app.email_outbox") == 0


async def test_nothing_is_dated_in_the_future_except_what_is_scheduled(
    demo_db: asyncpg.Connection[Any], seeded: dict[str, Any]
) -> None:
    for table, column in [
        ("profiles", "created_at"), ("enrollments", "created_at"), ("payments", "created_at"),
        ("lessons", "created_at"), ("lesson_progress", "updated_at"), ("quizzes", "created_at"),
        ("quiz_attempts", "submitted_at"), ("quiz_attempt_answers", "saved_at"),
        ("library_items", "created_at"), ("bookings", "created_at"), ("audit_log", "at"),
        ("trainer_profiles", "created_at"), ("access_log", "at"),
    ]:  # fmt: skip
        late = await demo_db.fetchval(f"select count(*) from app.{table} where {column} > $1", NOW)
        assert late == 0, table
    oldest = await demo_db.fetchval(
        "select min(created_at) from app.profiles where role <> 'admin'"
    )
    assert NOW - timedelta(days=80) < oldest < NOW - timedelta(days=60)
    # No lesson was read before it was written, or before its reader joined.
    assert await demo_db.fetchval(
        "select count(*) from app.lesson_progress lp join app.lessons l on l.id = lp.lesson_id "
        "where lp.updated_at < l.created_at"
    ) == 0  # fmt: skip
    assert await demo_db.fetchval(
        "select count(*) from app.access_log a join app.profiles p on p.id = a.user_id "
        "where a.at < p.created_at"
    ) == 0  # fmt: skip


async def test_the_activity_log_gives_the_dashboard_a_believable_shape(
    demo_db: asyncpg.Connection[Any],
    seeded: dict[str, Any],
    after_reset: dict[str, Any],
    content: Content,
) -> None:
    """Lesson opens spread over about ten weeks, with rest days, and a run of
    days in a row for a few students: what the heatmap and the streak show."""
    days = await demo_db.fetch(
        """
        select p.email::text as email, (a.at at time zone 'Asia/Kolkata')::date as day,
               count(*) as opens
        from app.access_log a join app.profiles p on p.id = a.user_id
        where a.resource_type = 'lesson'
        group by 1, 2 order by 1, 2
        """
    )
    by_student: dict[str, list[Any]] = {}
    for row in days:
        by_student.setdefault(row["email"], []).append(row["day"])
    today = NOW.astimezone(INDIA).date()

    idle = {s["email"] for s in content.students if s.get("never_signed_in")}
    active = {s["email"] for s in content.students} - idle
    assert set(by_student) == active

    def run_to_today(dates: list[Any]) -> int:
        have, length = set(dates), 0
        while today - timedelta(days=length) in have:
            length += 1
        return length

    showcase = by_student[STUDENT]
    assert (today - min(showcase)).days >= 63  # nine weeks and more
    assert 30 <= len(showcase) <= 62  # most days, not every day
    assert run_to_today(showcase) == 12
    signed_in = [s["email"] for s in content.students if s["email"] in active]
    assert [run_to_today(by_student[email]) for email in signed_in[:4]] == [12, 9, 6, 5]
    for email, dates in by_student.items():
        span = (max(dates) - min(dates)).days + 1
        # Everyone has days off: nobody studied every day they could.
        assert len(dates) < span, email
        assert len(dates) >= 12, email
    # Every open is of a lesson the student has reached, at a waking hour.
    assert await demo_db.fetchval(
        "select count(*) from app.access_log a where not exists (select 1 from "
        "app.lesson_progress lp where lp.user_id = a.user_id and lp.lesson_id = a.resource_id)"
    ) == 0  # fmt: skip
    hours = await demo_db.fetch(
        "select distinct extract(hour from at at time zone 'Asia/Kolkata')::int as h "
        "from app.access_log"
    )
    assert all(8 <= r["h"] < 22 for r in hours)
    # A course whose access has ended is not opened after that day.
    assert await demo_db.fetchval(
        """
        select count(*) from app.access_log a
        join app.lessons l on l.id = a.resource_id
        join app.course_modules m on m.id = l.module_id
        join app.enrollments e on e.user_id = a.user_id and e.course_id = m.course_id
        where (a.at at time zone 'Asia/Kolkata')::date > e.access_until
        """
    ) == 0  # fmt: skip


async def test_passwords_go_to_the_accounts_file_and_nowhere_else(
    seeded: dict[str, Any], accounts: AccountsFile, capsys: pytest.CaptureFixture[str]
) -> None:
    data = accounts.read()
    # What was in the file is still there, unchanged.
    assert data["admin"] == {"email": ADMIN, "password": "kept-admin-secret"}
    assert data["student"] == {"email": STUDENT, "temporary_password": "kept-student-secret"}
    assert len(data["demo_students"]) == 13
    assert len(data["trainers"]) == 2 and len(data["demo_general_users"]) == 2
    written = {
        e["email"]: e["temporary_password"]
        for group in ("demo_students", "trainers", "demo_general_users")
        for e in data[group]
    }
    assert written == seeded["auth"].passwords
    assert len(set(written.values())) == 17 and all(len(p) >= 14 for p in written.values())
    assert accounts.path.stat().st_mode & 0o077 == 0
    seed_demo.print_counts(seeded["report"].counts, dry_run=False)
    printed = capsys.readouterr().out + repr(seeded["report"])
    assert not any(password in printed for password in written.values())


async def test_seeding_again_changes_nothing(
    demo_db: asyncpg.Connection[Any],
    seeded: dict[str, Any],
    content: Content,
    accounts: AccountsFile,
) -> None:
    tables = ("profiles", "enrollments", "payments", "lessons", "quizzes", "quiz_questions",
              "quiz_attempts", "library_items", "bookings", "audit_log", "gd_topics", "words",
              "practice_sets", "practice_questions", "notice_boards", "movies",
              "mba_case_studies", "mba_presentation_topics", "mba_presentations")  # fmt: skip

    async def snapshot() -> dict[str, list[Any]]:
        return {
            t: [r[0] for r in await demo_db.fetch(f"select id from app.{t} order by id")]
            for t in tables
        }

    first, file_before = await snapshot(), accounts.path.read_text()
    scores = await demo_db.fetch(
        "select id, score, time_seconds from app.quiz_attempts order by id"
    )
    auth = FakeAuth(demo_db)
    report = await seed(demo_db, content, auth, accounts, now=NOW)
    assert report.created_accounts == [] and len(report.existing_accounts) == 18
    assert auth.passwords == {} and accounts.path.read_text() == file_before
    assert await counts(demo_db) == seeded["counts"]
    assert await snapshot() == first
    assert scores == await demo_db.fetch(
        "select id, score, time_seconds from app.quiz_attempts order by id"
    )
    assert all(before == after for _, before, after in report.counts)


async def test_seeding_on_a_later_day_moves_the_dates_not_the_rows(
    demo_db: asyncpg.Connection[Any],
    seeded: dict[str, Any],
    content: Content,
    accounts: AccountsFile,
) -> None:
    # A visitor signed in as the showcase student on two devices (the most a
    # student may have), booked a session and a mail about it is waiting.
    student = await demo_db.fetchval("select id from app.profiles where email = $1", STUDENT)
    await demo_db.execute(
        "insert into app.email_outbox (to_user_id, kind, payload) "
        "values ($1, 'booking_confirmed', '{}')",
        student,
    )
    await demo_db.execute(
        "insert into app.user_devices (user_id, device_hash) "
        "values ($1, repeat('e', 64)), ($1, repeat('f', 64))",
        student,
    )
    for days in (1, 2, 3, 4, 5, 6, 7):  # every weekday, once
        later = NOW + timedelta(days=days, hours=5 * days)
        await seed(demo_db, content, FakeAuth(demo_db), accounts, now=later)
        assert await counts(demo_db) == seeded["counts"]
        assert await demo_db.fetchval(
            "select count(*) from app.quizzes where is_published and starts_at <= $1 "
            "and ends_at > $1",
            later,
        ) == 2  # fmt: skip
        assert await demo_db.fetchval(
            "select count(*) from app.bookings where status = 'booked' and starts_at > $1", later
        ) == 3  # fmt: skip
        assert await demo_db.fetchval(
            "select count(*) from app.bookings where status <> 'booked' and ends_at < $1", later
        ) == 5  # fmt: skip


async def test_reset_then_seed_again_brings_the_same_set_back(
    demo_db: asyncpg.Connection[Any],
    seeded: dict[str, Any],
    content: Content,
    accounts: AccountsFile,
) -> None:
    await reset(demo_db, [ADMIN, STUDENT], apply=True)
    assert await demo_db.fetchval("select count(*) from app.profiles") == 2
    await seed(demo_db, content, FakeAuth(demo_db), accounts, now=NOW)
    again = await counts(demo_db)
    # The demo lessons sit under kept topics, so a reset leaves them; the rest is rebuilt.
    assert again == seeded["counts"]


async def test_the_writing_section_has_prompts_with_reviewer_notes_and_sample_reviews(
    demo_db: asyncpg.Connection[Any], seeded: dict[str, Any], content: Content
) -> None:
    found = seeded["counts"]
    assert (found["writing_prompts"], found["writing_prompt_notes"]) == (6, 6)
    assert found["writing_attempts"] == found["writing_reviews"] == 3
    prompts = await demo_db.fetch(
        "select p.kind::text as kind, p.is_published, p.image_key, "
        "char_length(n.reviewer_notes) as notes "
        "from app.writing_prompts p join app.writing_prompt_notes n on n.prompt_id = p.id"
    )
    assert sorted(r["kind"] for r in prompts) == ["essay"] * 3 + ["ppdt"] + ["story"] * 2
    assert all(r["notes"] >= 40 for r in prompts)
    # The demo set carries no files, so the PPDT waits as a draft for its picture.
    assert [(r["is_published"], r["image_key"]) for r in prompts if r["kind"] == "ppdt"] == [
        (False, None)
    ]
    assert all(r["is_published"] for r in prompts if r["kind"] != "ppdt")

    reviews = await demo_db.fetch(
        "select r.provider, r.prompt_version, r.review, a.status, a.word_count, a.body, "
        "a.user_id = r.user_id as same_owner "
        "from app.writing_reviews r join app.writing_attempts a on a.id = r.attempt_id"
    )
    for row in reviews:
        review = json.loads(row["review"])
        # From the stand-in provider, through the real checks: the real shape.
        assert (row["provider"], row["prompt_version"]) == ("fake", "writing-1")
        assert row["status"] == "submitted" and row["same_owner"] and row["word_count"] > 40
        assert set(review["scores"]) == {"content", "structure", "grammar", "vocabulary"}
        assert all(1 <= s["score"] <= 5 for s in review["scores"].values())
        assert all(fix["quote"] in row["body"] for fix in review["improvements"])
        assert review["summary"]
        # Reviewer notes never reach what a student is shown.
        for prompt in content.writing["prompts"]:
            assert prompt["reviewer_notes"][:60] not in row["review"]


def test_the_writing_demo_rules_are_checked(content: Content) -> None:
    broken = copy.deepcopy(content)
    broken.writing["prompts"][5]["published"] = True
    broken.writing["prompts"][0]["reviewer_notes"] = "short"
    broken.writing["attempts"][0]["prompt"] = broken.writing["prompts"][5]["title"]
    problems = "\n".join(lint_content(broken))
    assert "a PPDT stays a draft until a picture is attached by hand" in problems
    assert "reviewer notes of 40 to 4,000 characters are required" in problems
    assert "it must be for a published essay or story prompt" in problems


async def test_the_showcase_student_has_a_career_profile_and_no_listing_is_ever_seeded(
    demo_db: asyncpg.Connection[Any], seeded: dict[str, Any], content: Content
) -> None:
    assert seeded["counts"]["career_profiles"] == 1
    row = await demo_db.fetchrow(
        "select c.*, p.email from app.career_profiles c join app.profiles p on p.id = c.user_id"
    )
    assert row["email"] == content.showcase
    assert (row["source"], row["use_for_matching"], row["version"]) == ("form", True, 1)
    assert list(row["skills"]) == content.career["skills"]
    assert list(row["target_roles"]) == content.career["target_roles"]
    # Listings must be genuine: the demo set holds none, from any source.
    for table in ("jobs", "job_sync_runs", "job_matches", "job_explanations"):
        assert await demo_db.fetchval(f"select count(*) from app.{table}") == 0, table
    # ...and the lint refuses a file that tries to carry one.
    bad = dataclasses.replace(content, career={**content.career, "jobs": [{"title": "x"}]})
    problems = seed_demo.lint_content(bad)
    assert any("never demo data" in problem for problem in problems)
