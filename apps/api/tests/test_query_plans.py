"""The queries behind the busiest screens use an index.

A migration that drops or changes one of these indexes fails here, instead of
being found later as a slow page. The statements are not copied into this
file: each test calls a route, takes the SQL the API really sent and asks
Postgres for its plan as the API's database role and the same caller.

The data is the load test's seed at a tenth of its size, in a database of its
own, so the row counts of other tests are left alone. `ANALYZE` has run and no
planner setting is changed.
"""

from __future__ import annotations

import json
import uuid
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

import asyncpg
import httpx
import pytest
import pytest_asyncio

from app.core.db import _init_connection
from app.main import create_app
from scripts import load_test
from tests.conftest import (
    API_ROLE_PASSWORD,
    MIGRATIONS,
    STUB,
    Database,
    derive_dsn,
    make_settings,
    make_token,
)

SIZES = {
    "students": 300,
    "signed_up_only": 30,
    "admins": 3,
    "trainers": 6,
    "lessons_per_module": 6,
    "quizzes_per_course": 3,
    "questions_per_quiz": 5,
    "booking_days_back": 30,
    "audit_rows": 20_000,
    "outbox_rows": 1000,
    "ai_sessions": 300,
    "submissions": 200,
    "library_items": 20,
    "jobs": 400,
}


@dataclass
class Seeded:
    client: httpx.AsyncClient
    timer: load_test.SqlTimer
    api: asyncpg.Connection[Any]
    owner: asyncpg.Connection[Any]
    people: load_test.Fixtures


@pytest_asyncio.fixture(scope="module")
async def seeded(admin_url: str) -> AsyncIterator[Seeded]:
    name = f"wingz_plans_{uuid.uuid4().hex[:10]}"
    root = await asyncpg.connect(admin_url)
    await root.execute(f'create database "{name}"')
    owner_dsn = derive_dsn(
        admin_url,
        user=urlsplit(admin_url).username or "postgres",
        password=urlsplit(admin_url).password or "",
        database=name,
    )
    api_dsn = derive_dsn(admin_url, user="wingz_api", password=API_ROLE_PASSWORD, database=name)
    owner = await asyncpg.connect(owner_dsn, command_timeout=120)
    timer = load_test.SqlTimer()
    try:
        await owner.execute(STUB.read_text())
        for migration in sorted(MIGRATIONS.glob("*.sql")):
            await owner.execute(migration.read_text())
        await owner.execute(f"alter role wingz_api with login password '{API_ROLE_PASSWORD}'")
        await load_test.seed(owner, SIZES, quiet=True)

        people = await load_test.load_fixtures(
            owner, sign=lambda user, session: make_token(uuid.UUID(user), uuid.UUID(session))
        )

        app = create_app(
            make_settings(Database(admin_dsn=owner_dsn, api_dsn=api_dsn), ai_provider="fake")
        )
        api = await asyncpg.connect(api_dsn, statement_cache_size=0)
        await _init_connection(api)
        timer.install()
        try:
            async with app.router.lifespan_context(app):
                transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
                async with httpx.AsyncClient(transport=transport, base_url="http://api.test") as c:
                    yield Seeded(client=c, timer=timer, api=api, owner=owner, people=people)
        finally:
            timer.uninstall()
            await api.close()
    finally:
        await owner.close()
        await root.execute(f'drop database if exists "{name}" with (force)')
        await root.close()


@pytest.fixture(autouse=True)
def _fresh_recording(seeded: Seeded) -> Iterator[None]:
    seeded.timer.statements.clear()
    seeded.timer.recording = True
    yield
    seeded.timer.recording = False


def nodes(plan: dict[str, Any]) -> Iterator[dict[str, Any]]:
    yield plan
    for child in plan.get("Plans", []):
        yield from nodes(child)


async def plan_of(
    seeded: Seeded, person: load_test.Person, path: str, sql_part: str, **params: Any
) -> list[dict[str, Any]]:
    """Call the route, then return the plan nodes of the statement it sent that
    contains `sql_part`."""
    response = await seeded.client.get(f"/api/v1{path}", params=params, headers=person.headers)
    assert response.status_code == 200, response.text
    found = [(q, s) for q, s in seeded.timer.statements.items() if sql_part in q]
    assert len(found) == 1, f"{len(found)} statements contain {sql_part!r}"
    query, statement = found[0]
    rows = await load_test.explain_statement(seeded.api, query, statement, "format json")
    document = rows[0][0]
    plan = (json.loads(document) if isinstance(document, str) else document)[0]["Plan"]
    return list(nodes(plan))


def indexes_used(plan: list[dict[str, Any]], table: str) -> set[str]:
    """The indexes of `table` the plan reads. (Index names here all start with the table's.)"""
    names = {n["Index Name"] for n in plan if "Index Name" in n}
    return {name for name in names if name.startswith(f"{table}_")}


def assert_no_full_scan(plan: list[dict[str, Any]], table: str) -> None:
    scans = [n for n in plan if n["Node Type"] == "Seq Scan" and n.get("Relation Name") == table]
    assert not scans, f"{table} is read from start to end"


async def test_the_seed_is_large_enough_for_the_planner(seeded: Seeded) -> None:
    counts = {
        table: await seeded.owner.fetchval(f"select count(*) from app.{table}")
        for table in ("audit_log", "payments", "enrollments", "bookings", "quiz_attempts")
    }
    assert counts["audit_log"] >= 20_000
    assert counts["payments"] > 1000 and counts["enrollments"] == 750
    assert counts["bookings"] > 500 and counts["quiz_attempts"] > 1500


async def test_the_audit_log_pages_are_read_in_order_from_an_index(seeded: Seeded) -> None:
    admin = seeded.people.admins[0]
    plan = await plan_of(seeded, admin, "/admin/audit", "from app.audit_log a")
    assert_no_full_scan(plan, "audit_log")
    assert indexes_used(plan, "audit_log") & {"audit_log_page_idx", "audit_log_at_idx"}
    # Newest first comes from the index: no sort of the whole table.
    assert not [n for n in plan if n["Node Type"] == "Sort"]


async def test_the_audit_log_of_one_person_and_of_one_record_use_their_indexes(
    seeded: Seeded,
) -> None:
    admin = seeded.people.admins[0]
    student = seeded.people.student_ids[0]
    by_actor = await plan_of(
        seeded, admin, "/admin/audit", "from app.audit_log a", actor_id=student
    )
    assert_no_full_scan(by_actor, "audit_log")
    assert "audit_log_actor_idx" in indexes_used(by_actor, "audit_log")

    seeded.timer.statements.clear()
    by_record = await plan_of(
        seeded, admin, "/admin/audit", "from app.audit_log a",
        entity_type="profile", entity_id=student,
    )  # fmt: skip
    assert_no_full_scan(by_record, "audit_log")
    assert indexes_used(by_record, "audit_log") & {
        "audit_log_entity_at_idx",
        "audit_log_entity_idx",
    }


async def test_a_students_own_rows_are_found_by_index(seeded: Seeded) -> None:
    student = next(s for s in seeded.people.students if s.ai_sessions and s.bookings)

    payments = await plan_of(seeded, student, "/me/payments", "from app.payments pay")
    assert_no_full_scan(payments, "payments")
    assert "payments_user_idx" in indexes_used(payments, "payments")

    seeded.timer.statements.clear()
    sessions = await plan_of(seeded, student, "/ai/sessions", "from app.ai_sessions where")
    assert_no_full_scan(sessions, "ai_sessions")
    assert "ai_sessions_user_idx" in indexes_used(sessions, "ai_sessions")

    seeded.timer.statements.clear()
    bookings = await plan_of(
        seeded, student, "/counselling/bookings", "select count(*) from app.bookings"
    )
    assert_no_full_scan(bookings, "bookings")
    assert "bookings_student_idx" in indexes_used(bookings, "bookings")


async def test_a_course_outline_finds_progress_and_enrolments_by_index(seeded: Seeded) -> None:
    student = seeded.people.students[0]
    outline = await plan_of(
        seeded, student, f"/courses/{student.courses[0]}", "left join app.lesson_progress"
    )
    assert_no_full_scan(outline, "lesson_progress")
    assert "lesson_progress_pkey" in indexes_used(outline, "lesson_progress")


async def test_the_account_and_the_dashboard_find_one_persons_rows_by_index(
    seeded: Seeded,
) -> None:
    """`/me` and `/me/dashboard` read inside database functions (app.my_account,
    app.my_dashboard), where a plan cannot be seen from outside. These are the
    same lookups, written out, as the owner the functions run as."""
    student = next(s for s in seeded.people.students if s.ai_sessions and s.bookings)
    me = uuid.UUID(student.id)

    async def plan(sql: str) -> list[dict[str, Any]]:
        document = await seeded.owner.fetchval(f"explain (format json) {sql}", me)
        parsed = json.loads(document) if isinstance(document, str) else document
        return list(nodes(parsed[0]["Plan"]))

    lookups = {
        "enrollments": (
            "select e.course_id from app.enrollments e join app.courses c on c.id = e.course_id "
            "where e.user_id = $1 and e.status <> 'cancelled'",
            {"enrollments_user_id_course_id_key"},
        ),
        "access_log": (
            "select resource_id, at from app.access_log "
            "where user_id = $1 and resource_type = 'lesson'",
            {"access_log_user_idx"},
        ),
        "lesson_progress": (
            "select lesson_id, completed_at, updated_at from app.lesson_progress "
            "where user_id = $1",
            {"lesson_progress_pkey"},
        ),
        "quiz_attempts": (
            "select id, score, total, submitted_at from app.quiz_attempts "
            "where user_id = $1 and submitted_at is not null",
            {"quiz_attempts_user_idx", "quiz_attempts_quiz_id_user_id_key"},
        ),
        "question_progress": (
            "select question_id, first_seen_at, updated_at from app.question_progress "
            "where user_id = $1 and (revealed_count > 0 or known)",
            {"question_progress_pkey", "question_progress_recent_idx"},
        ),
        "ai_sessions": (
            "select finished_at from app.ai_sessions where user_id = $1 and status = 'finished'",
            {"ai_sessions_user_idx", "ai_sessions_active_idx"},
        ),
        "bookings": (
            "select starts_at from app.bookings where student_id = $1 and status = 'completed'",
            {"bookings_student_idx"},
        ),
    }
    for table, (sql, expected) in lookups.items():
        found = await plan(sql)
        assert_no_full_scan(found, table)
        assert indexes_used(found, table) & expected, table

    # And the whole thing, as the API sends it: one statement, quick.
    response = await seeded.client.get("/api/v1/me/dashboard", headers=student.headers)
    assert response.status_code == 200, response.text
    sent = [q for q in seeded.timer.statements if "app.my_dashboard()" in q]
    assert len(sent) == 1
    assert seeded.timer.statements[sent[0]].max_ms < 250


async def test_admin_lists_page_through_an_index(seeded: Seeded) -> None:
    admin = seeded.people.admins[0]
    outbox = await plan_of(seeded, admin, "/admin/outbox", "from app.email_outbox o join")
    assert_no_full_scan(outbox, "email_outbox")
    assert "email_outbox_page_idx" in indexes_used(outbox, "email_outbox")

    seeded.timer.statements.clear()
    payments = await plan_of(seeded, admin, "/admin/payments", "select pay.id, pay.user_id")
    assert_no_full_scan(payments, "payments")
    assert "payments_paid_on_idx" in indexes_used(payments, "payments")


async def test_database_functions_find_their_rows_by_index(seeded: Seeded) -> None:
    """The leaderboard, a student's question marks and the mail that is due are read inside
    database functions, where a plan cannot be seen from outside. These are
    the same lookups, written out, as the owner the functions run as."""

    async def plan(sql: str, *args: Any) -> list[dict[str, Any]]:
        document = await seeded.owner.fetchval(f"explain (format json) {sql}", *args)
        parsed = json.loads(document) if isinstance(document, str) else document
        return list(nodes(parsed[0]["Plan"]))

    quiz = await seeded.owner.fetchval(
        "select quiz_id from app.quiz_attempts group by quiz_id order by count(*) desc limit 1"
    )
    ranking = await plan(
        "select user_id, score, time_seconds from app.quiz_attempts "
        "where quiz_id = $1 and submitted_at is not null "
        "order by score desc, time_seconds limit 10",
        quiz,
    )
    assert "quiz_attempts_rank_idx" in indexes_used(ranking, "quiz_attempts")
    assert not [n for n in ranking if n["Node Type"] == "Sort"]

    due = await plan(
        "select id from app.email_outbox where status = 'pending' and next_attempt_at <= now() "
        "order by next_attempt_at limit 20"
    )
    assert "email_outbox_due_idx" in indexes_used(due, "email_outbox")

    progress = await plan(
        "select question_id from app.question_progress where user_id = $1 and bookmarked",
        uuid.UUID(seeded.people.students[0].id),
    )
    assert indexes_used(progress, "question_progress") & {
        "question_progress_pkey",
        "question_progress_recent_idx",
    }


async def test_opportunities_read_one_persons_matches_and_the_open_listings_by_index(
    seeded: Seeded,
) -> None:
    """The list is built inside a database function. These are its lookups, written out."""

    async def plan(sql: str, *args: Any) -> list[dict[str, Any]]:
        document = await seeded.owner.fetchval(f"explain (format json) {sql}", *args)
        parsed = json.loads(document) if isinstance(document, str) else document
        return list(nodes(parsed[0]["Plan"]))

    student = seeded.people.students[0]
    # The route works, and a second read reuses the stored matches.
    for _ in range(2):
        page = await seeded.client.get("/api/v1/opportunities", headers=student.headers)
        assert page.status_code == 200, page.text
    assert page.json()["profile_state"] == "ready" and page.json()["page"]["total"] > 0
    assert (
        await seeded.owner.fetchval(
            "select count(*) from app.job_matches where user_id = $1", uuid.UUID(student.id)
        )
        > 0
    )

    # Enough people have matches for the planner to have a real choice.
    for other in seeded.people.students[1:25]:
        await seeded.client.get("/api/v1/opportunities", headers=other.headers)
    await seeded.owner.execute("analyze app.job_matches")
    mine = await plan(
        "select job_id, strength from app.job_matches where user_id = $1", uuid.UUID(student.id)
    )
    assert "job_matches_pkey" in indexes_used(mine, "job_matches")
    assert_no_full_scan(mine, "job_matches")
    newest = await plan(
        "select id from app.jobs where status = 'open' order by posted_at desc limit 20"
    )
    assert "jobs_open" in indexes_used(newest, "jobs")
    assert not [n for n in newest if n["Node Type"] == "Sort"]
    profile_chunk = await plan(
        "select embedding from app.ai_chunks where source_type = 'career_profile' "
        "and source_id = $1 and chunk_no = 0",
        uuid.uuid4(),
    )
    assert_no_full_scan(profile_chunk, "ai_chunks")
    one_job_chunk = await plan(
        "select embedding from app.ai_chunks where source_type = 'job' and source_id = $1 "
        "and chunk_no = 0",
        uuid.uuid4(),
    )
    assert_no_full_scan(one_job_chunk, "ai_chunks")
