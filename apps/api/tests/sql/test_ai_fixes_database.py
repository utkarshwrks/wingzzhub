"""The AI practice fixes at the database (migration 20261226000302_ai_fixes).

These connect as the API's database role and call the functions directly, to
prove the caps and the closed tables hold without any help from the API.
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncIterator, Awaitable
from typing import Any

import asyncpg
import pytest
import pytest_asyncio

from tests.conftest import Actor, AsApi, Database, World

CLAIM = "select app.claim_ai_model_call($1) as calls"
PROVIDER = "select app.claim_ai_provider_request($1, $2, $3) as ok"


@pytest_asyncio.fixture(autouse=True)
async def _ai_open(admin_db: asyncpg.Pool[Any]) -> AsyncIterator[None]:
    """AI practice open to enrolled students for the test; everything put back after."""
    mode = await admin_db.fetchval(
        "select mode::text from app.feature_access where feature_key = 'ai_practice'"
    )
    settings = await admin_db.fetch("select key, value from app.settings where key like 'ai_%'")
    await admin_db.execute(
        "update app.feature_access set mode = 'enrolled' where feature_key = 'ai_practice'"
    )
    await admin_db.execute("delete from app.ai_provider_usage")
    yield
    await admin_db.execute(
        "update app.feature_access set mode = $1::app.feature_mode "
        "where feature_key = 'ai_practice'",
        mode,
    )
    for row in settings:
        await admin_db.execute(
            "update app.settings set value = $2 where key = $1", row["key"], row["value"]
        )


async def sqlstate(call: Awaitable[Any]) -> str | None:
    try:
        await call
    except asyncpg.PostgresError as exc:
        return exc.sqlstate
    return None


async def start(as_api: AsApi, actor: Actor, kind: str = "mock_interview") -> uuid.UUID:
    if kind == "mock_interview":
        rows = await as_api.run(
            actor, "select app.start_ai_session('mock_interview', p_role => 'Tester') as id"
        )
    else:
        rows = await as_api.run(
            actor,
            "select app.start_ai_session('extempore', p_topic => "
            "(select id from app.random_extempore_topic())) as id",
        )
    session_id: uuid.UUID = rows[0]["id"]
    return session_id


async def claim(as_api: AsApi, actor: Actor, session_id: uuid.UUID) -> int:
    calls: int = (await as_api.run(actor, CLAIM, session_id))[0]["calls"]
    return calls


async def test_model_calls_are_capped_per_session(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await world.student()
    session_id = await start(as_api, student)

    # Eight calls that produce nothing, and then no more.
    assert [await claim(as_api, student, session_id) for _ in range(8)] == list(range(1, 9))
    assert await sqlstate(as_api.run(student, CLAIM, session_id)) == "WZ701"
    assert (
        await admin_db.fetchval(
            "select calls from app.ai_call_counts where session_id = $1", session_id
        )
        == 8
    )

    # A call that ended as a stored question is not waste: room for one more.
    await as_api.run(
        student, "select app.add_ai_turn($1, 'interviewer', 'Why this job?')", session_id
    )
    assert await claim(as_api, student, session_id) == 9
    assert await sqlstate(as_api.run(student, CLAIM, session_id)) == "WZ701"

    # The count is taken before the session is committed too (an interview's
    # first question): an id nobody has used yet is counted for the caller.
    unseen = uuid.uuid4()
    assert await claim(as_api, student, unseen) == 1


async def test_model_calls_are_capped_per_person_per_day(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    await admin_db.execute(
        "update app.settings set value = 10 where key = 'ai_daily_mock_interview'"
    )
    student = await world.student()
    wasted = 0
    refused: str | None = None
    for _ in range(4):
        session_id = await start(as_api, student)
        for _ in range(6):
            refused = await sqlstate(as_api.run(student, CLAIM, session_id))
            if refused:
                break
            wasted += 1
        if refused:
            break
    # Sixteen wasted calls in a day across sessions, whatever the session.
    assert (wasted, refused) == (16, "WZ701")
    fresh = await start(as_api, student)
    assert await sqlstate(as_api.run(student, CLAIM, fresh)) == "WZ701"

    # Somebody else is not affected, and yesterday's waste does not count today.
    other = await world.student()
    assert await claim(as_api, other, await start(as_api, other)) == 1
    await admin_db.execute(
        "update app.ai_call_counts set day = day - 1 where user_id = $1", student.id
    )
    assert await claim(as_api, student, fresh) == 1


async def test_parallel_claims_cannot_pass_the_cap(world: World, as_api: AsApi) -> None:
    student = await world.student()
    session_id = await start(as_api, student)
    results = await asyncio.gather(
        *(sqlstate(as_api.run(student, CLAIM, session_id)) for _ in range(14))
    )
    assert sorted(r or "ok" for r in results) == ["WZ701"] * 6 + ["ok"] * 8


async def test_a_call_count_belongs_to_one_person(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    alice, bob = await world.student(), await world.student()
    session_id = await start(as_api, alice)
    assert await claim(as_api, alice, session_id) == 1

    # Not on someone else's session, and not on an id someone else has counted on.
    assert await sqlstate(as_api.run(bob, CLAIM, session_id)) == "P0002"
    loose = uuid.uuid4()
    assert await claim(as_api, alice, loose) == 1
    assert await sqlstate(as_api.run(bob, CLAIM, loose)) == "P0002"
    # Releasing someone else's count does nothing.
    await as_api.run(bob, "select app.release_ai_model_call($1)", session_id)
    assert (
        await admin_db.fetchval(
            "select calls from app.ai_call_counts where session_id = $1", session_id
        )
        == 1
    )
    await as_api.run(alice, "select app.release_ai_model_call($1)", session_id)
    await as_api.run(alice, "select app.release_ai_model_call($1)", session_id)
    assert (
        await admin_db.fetchval(
            "select calls from app.ai_call_counts where session_id = $1", session_id
        )
        == 0
    )

    assert await sqlstate(as_api.run(alice, CLAIM, None)) == "22023"
    assert await sqlstate(as_api.run(None, CLAIM, session_id)) == "42501"
    blocked = await world.user("student", status="blocked")
    assert await sqlstate(as_api.run(blocked, CLAIM, uuid.uuid4())) == "42501"
    await admin_db.execute(
        "update app.feature_access set mode = 'coming_soon' where feature_key = 'ai_practice'"
    )
    assert await sqlstate(as_api.run(alice, CLAIM, session_id)) == "42501"
    assert await sqlstate(as_api.run(alice, PROVIDER, "groq", "m", 5)) == "42501"


async def test_provider_requests_are_counted_for_the_whole_academy(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    students = [await world.student() for _ in range(4)]
    results = await asyncio.gather(
        *(as_api.run(students[i % 4], PROVIDER, "groq", "small-model", 5) for i in range(12))
    )
    assert sorted(r[0]["ok"] for r in results) == [False] * 7 + [True] * 5
    row = await admin_db.fetchrow("select * from app.ai_provider_usage")
    assert row is not None
    assert (row["provider"], row["model"], row["requests"]) == ("groq", "small-model", 5)
    assert row["day"] == await admin_db.fetchval("select app.today()")

    # Each model has its own count; a cap of nothing allows nothing; a new day starts again.
    assert (await as_api.run(students[0], PROVIDER, "groq", "large-model", 5))[0]["ok"] is True
    assert (await as_api.run(students[0], PROVIDER, "gemini", "flash", 0))[0]["ok"] is False
    await admin_db.execute("update app.ai_provider_usage set day = day - 1")
    assert (await as_api.run(students[0], PROVIDER, "groq", "small-model", 5))[0]["ok"] is True

    for provider, model in (("Bad Name", "m"), ("groq", ""), (None, "m"), ("groq", "m" * 81)):
        assert await sqlstate(as_api.run(students[0], PROVIDER, provider, model, 5)) == "22023"
    assert await sqlstate(as_api.run(None, PROVIDER, "groq", "m", 5)) == "42501"


async def test_feedback_cannot_be_stored_on_an_old_session(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await world.student()
    session_id = await start(as_api, student)
    await as_api.run(
        student, "select app.add_ai_turn($1, 'interviewer', 'Why this job?')", session_id
    )
    await as_api.run(student, "select app.add_ai_turn($1, 'student', 'I like it.')", session_id)
    finish = "select app.finish_ai_session($1, '{\"v\": 1}'::jsonb, 'groq', 'm')"

    await admin_db.execute(
        "update app.ai_sessions set started_at = now() - interval '3 hours 1 minute' where id = $1",
        session_id,
    )
    assert await sqlstate(as_api.run(student, finish, session_id)) == "WZ702"
    assert (
        await admin_db.fetchval(
            "select status::text from app.ai_sessions where id = $1", session_id
        )
        == "active"
    )
    await admin_db.execute(
        "update app.ai_sessions set started_at = now() - interval '2 hours 59 minutes' "
        "where id = $1",
        session_id,
    )
    assert await sqlstate(as_api.run(student, finish, session_id)) is None
    row = await admin_db.fetchrow(
        "select status::text as status, provider, model from app.ai_sessions where id = $1",
        session_id,
    )
    assert row is not None and tuple(row.values()) == ("finished", "groq", "m")
    # The other checks are as they were.
    assert await sqlstate(as_api.run(student, finish, session_id)) == "WZ702"
    empty = await start(as_api, student)
    assert await sqlstate(as_api.run(student, finish, empty)) == "WZ704"


async def test_a_use_comes_back_only_for_a_session_that_made_no_model_call(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await world.student()
    abandon = "select app.abandon_ai_session($1, true) as refunded"

    async def used() -> int:
        count: int | None = await admin_db.fetchval(
            "select count from app.ai_usage where user_id = $1 and kind = 'extempore'", student.id
        )
        return count or 0

    untouched = await start(as_api, student, "extempore")
    assert await used() == 1
    assert (await as_api.run(student, abandon, untouched))[0]["refunded"] is True
    assert await used() == 0

    called = await start(as_api, student, "extempore")
    await claim(as_api, student, called)
    assert (await as_api.run(student, abandon, called))[0]["refunded"] is False
    assert await used() == 1

    # A call that was claimed and then released (the provider said "too many
    # requests") leaves the session refundable.
    released = await start(as_api, student, "extempore")
    await claim(as_api, student, released)
    await as_api.run(student, "select app.release_ai_model_call($1)", released)
    assert (await as_api.run(student, abandon, released))[0]["refunded"] is True
    assert await used() == 1


async def test_sessions_started_in_a_day_are_bounded_even_with_refunds(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    await admin_db.execute("update app.settings set value = 2 where key = 'ai_daily_extempore'")
    student = await world.student()
    started = 0
    refused: str | None = None
    for _ in range(40):
        try:
            session_id = await start(as_api, student, "extempore")
        except asyncpg.PostgresError as exc:
            refused = exc.sqlstate
            break
        started += 1
        await as_api.run(student, "select app.abandon_ai_session($1, true)", session_id)
    # The daily limit and twenty more, however many uses were given back.
    assert (started, refused) == (22, "WZ701")
    assert (
        await admin_db.fetchval(
            "select count(*) from app.ai_sessions where user_id = $1", student.id
        )
        == 22
    )
    # The other kind has its own count, and staff are not limited.
    assert await sqlstate(start(as_api, student, "mock_interview")) is None
    trainer = await world.user("trainer")
    for _ in range(3):
        assert await sqlstate(start(as_api, trainer, "extempore")) is None


async def test_the_new_tables_are_closed_to_the_api_role(world: World, as_api: AsApi) -> None:
    admin = await world.user("admin")
    student = await world.student()
    await claim(as_api, student, uuid.uuid4())
    await as_api.run(student, PROVIDER, "groq", "m", 5)
    for actor in (admin, student):
        for statement in (
            "select * from app.ai_call_counts",
            "insert into app.ai_call_counts (session_id, user_id, day, calls) "
            "values (gen_random_uuid(), gen_random_uuid(), current_date, 0)",
            "update app.ai_call_counts set calls = 0",
            "delete from app.ai_call_counts",
            "select * from app.ai_provider_usage",
            "insert into app.ai_provider_usage values ('groq', 'm', current_date, 0)",
            "update app.ai_provider_usage set requests = 0",
            "delete from app.ai_provider_usage",
        ):
            with pytest.raises(asyncpg.InsufficientPrivilegeError):
                await as_api.run(actor, statement)


async def test_row_level_security_is_on_with_policies_for_the_api_role_only(
    admin_db: asyncpg.Pool[Any],
) -> None:
    tables = await admin_db.fetch(
        "select relname, relrowsecurity from pg_class "
        "where relnamespace = 'app'::regnamespace "
        "and relname in ('ai_call_counts', 'ai_provider_usage') order by relname"
    )
    assert [tuple(t.values()) for t in tables] == [
        ("ai_call_counts", True),
        ("ai_provider_usage", True),
    ]
    policies = await admin_db.fetch(
        "select tablename, roles::text[] as roles, qual from pg_policies "
        "where schemaname = 'app' and tablename in ('ai_call_counts', 'ai_provider_usage')"
    )
    assert len(policies) == 2
    assert all(p["roles"] == ["wingz_api"] and p["qual"] == "false" for p in policies)

    functions = await admin_db.fetch(
        "select p.proname, p.prosecdef, p.proconfig, "
        "has_function_privilege('public', p.oid, 'execute') as open_to_all, "
        "has_function_privilege('wingz_api', p.oid, 'execute') as api "
        "from pg_proc p where p.pronamespace = 'app'::regnamespace and p.proname = any($1)",
        [
            "claim_ai_model_call",
            "release_ai_model_call",
            "claim_ai_provider_request",
            "claim_ai_use",
            "finish_ai_session",
            "abandon_ai_session",
        ],
    )
    assert len(functions) == 6
    for f in functions:
        assert f["prosecdef"] is True, f["proname"]
        assert f["proconfig"] == ['search_path=""'], f["proname"]
        assert f["open_to_all"] is False and f["api"] is True, f["proname"]


@pytest.mark.parametrize("role", ["anon", "authenticated"])
async def test_browser_roles_get_nothing(database: Database, role: str) -> None:
    conn = await asyncpg.connect(database.admin_dsn)
    try:
        await conn.execute(f"set role {role}")
        for statement in (
            "select * from app.ai_call_counts",
            "select * from app.ai_provider_usage",
            "select app.claim_ai_model_call(gen_random_uuid())",
            "select app.release_ai_model_call(gen_random_uuid())",
            "select app.claim_ai_provider_request('groq', 'm', 5)",
        ):
            with pytest.raises(asyncpg.InsufficientPrivilegeError):
                await conn.execute(statement)
    finally:
        await conn.close()
