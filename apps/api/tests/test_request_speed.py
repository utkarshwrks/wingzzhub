"""Fewer round trips per request, with every check still made on every request.

The database is in another country from the API, so each statement costs a
round trip. These tests pin down what was folded together, and that folding
it changed nothing about who is let in:

- the caller, their features and their device are read in one statement;
- the connection's reset rides with the COMMIT, and still happens on every path;
- a verified token is remembered, but the session and the account are still
  read from the database on every request.
"""

from __future__ import annotations

import asyncio
import logging
import re
import uuid
from collections.abc import AsyncIterator
from typing import Any

import asyncpg
import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI

from app.auth.context import hash_device_id
from app.core import db as core_db
from app.core.db import ApiConnection, create_pool, statement_cache_size, warm_pool
from app.core.security import TokenVerifier
from tests.conftest import Actor, AsApi, Database, World, make_settings, make_token
from tests.helpers_counselling import use_device
from tests.helpers_people import on_other_device
from tests.helpers_question_bank import set_feature

API = "/api/v1"

SERVER_TIMING = re.compile(
    r"^auth;dur=\d+\.\d, pool;dur=\d+\.\d, "
    r'db;dur=\d+\.\d;desc="\d+ round trips", total;dur=\d+\.\d$'
)


def access_lines(caplog: pytest.LogCaptureFixture) -> list[logging.LogRecord]:
    return [r for r in caplog.records if r.name == "wingz.access"]


async def statements_of(
    client: httpx.AsyncClient,
    caplog: pytest.LogCaptureFixture,
    actor: Actor,
    path: str,
    expect: int = 200,
) -> int:
    caplog.clear()
    with caplog.at_level(logging.INFO, logger="wingz.access"):
        response = await client.get(f"{API}{path}", headers=actor.headers)
    assert response.status_code == expect, response.text
    (line,) = access_lines(caplog)
    count: int = line.db_statements  # type: ignore[attr-defined]
    return count


# --- Statements per request -------------------------------------------------------


async def test_the_busiest_routes_send_no_more_statements_than_this(
    client: httpx.AsyncClient, world: World, caplog: pytest.LogCaptureFixture
) -> None:
    """BEGIN, "who is calling", the route's own work, COMMIT. A feature check
    and a device check add nothing; the reset after COMMIT adds nothing."""
    student = await use_device(world, await world.student())
    admin = await world.user("admin")
    # BEGIN + caller + COMMIT.
    assert await statements_of(client, caplog, student, "/me/device") == 3
    # ... + one statement of its own.
    assert await statements_of(client, caplog, student, "/me") == 4
    assert await statements_of(client, caplog, student, "/courses") == 4
    assert await statements_of(client, caplog, student, "/me/dashboard") == 4
    # A feature route: the feature answer came with the caller.
    assert await statements_of(client, caplog, student, "/leaderboard/toppers") == 4
    # A feature and a device route: two statements of its own, down from four.
    assert await statements_of(client, caplog, student, "/quizzes") == 5
    assert await statements_of(client, caplog, admin, "/me") == 4
    # Refused before any work: BEGIN, caller, ROLLBACK.
    assert await statements_of(client, caplog, student, "/admin/overview", expect=403) == 3


async def test_every_response_says_where_the_time_went_and_nothing_else(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await world.student()
    ok = await client.get(f"{API}/me?secret=hunter2", headers=student.headers)
    assert ok.status_code == 200
    header = ok.headers["server-timing"]
    assert SERVER_TIMING.match(header), header
    assert 'desc="4 round trips"' in header
    for private in (str(student.id), student.email, "hunter2", "select", "/me"):
        assert private not in header

    # Refused and unauthenticated requests carry it too, in the same form.
    for response in (
        await client.get(f"{API}/me"),
        await client.get(f"{API}/health"),
        await client.get(f"{API}/admin/overview", headers=student.headers),
    ):
        assert SERVER_TIMING.match(response.headers["server-timing"])
    assert 'desc="0 round trips"' in (await client.get(f"{API}/health")).headers["server-timing"]


# --- The caller, their features and their device, in one statement ------------------


async def test_the_folded_feature_answer_is_the_databases_answer(
    client: httpx.AsyncClient, world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    enrolled = await world.student()
    visitor = await world.user("user")
    trainer = await world.user("trainer")
    keys = [
        r["feature_key"] for r in await admin_db.fetch("select feature_key from app.feature_access")
    ]
    assert len(keys) >= 10

    keys.append("no-such-feature")  # staff only, as in app.feature_allowed

    for actor in (enrolled, visitor, trainer):
        (row,) = await as_api.run(
            actor,
            "select * from app.request_context($1, $2, null, $3::text[])",
            actor.id,
            actor.session_id,
            keys,
        )
        assert set(row["features"]) <= set(keys)
        for key in keys:
            (single,) = await as_api.run(actor, "select app.feature_allowed($1) as ok", key)
            assert (key in row["features"]) == single["ok"], (actor.email, key)
        # Only what was asked about is answered.
        (none,) = await as_api.run(
            actor, "select * from app.request_context($1, $2)", actor.id, actor.session_id
        )
        assert none["features"] == []
        # Text, not enums: a new connection does not have to look the types up.
        (types,) = await as_api.run(
            actor,
            "select pg_typeof(role)::text as role, pg_typeof(status)::text as status "
            "from app.request_context($1, $2, null)",
            actor.id,
            actor.session_id,
        )
        assert (types["role"], types["status"]) == ("text", "text")

    # A feature switched off stops the next request; switched on, it opens.
    assert (await client.get(f"{API}/library", headers=visitor.headers)).status_code == 200
    await set_feature(admin_db, "library", "coming_soon")
    try:
        refused = await client.get(f"{API}/library", headers=visitor.headers)
        assert refused.status_code == 403
        assert refused.json()["error"]["code"] == "feature_not_available"
        # Staff may still prepare it, and an unknown feature is staff only too.
        assert (await client.get(f"{API}/library", headers=trainer.headers)).status_code == 200
    finally:
        await set_feature(admin_db, "library", "all_users")
    assert (await client.get(f"{API}/library", headers=visitor.headers)).status_code == 200


async def test_request_context_answers_only_for_the_bound_caller(
    as_api: AsApi, world: World
) -> None:
    me = await world.student()
    other = await world.student()
    assert (
        await as_api.run(
            me, "select * from app.request_context($1, $2, null)", other.id, other.session_id
        )
        == []
    )
    assert (
        await as_api.run(
            None, "select * from app.request_context($1, $2, null)", me.id, me.session_id
        )
        == []
    )
    # Someone else's session id does not count as mine.
    (row,) = await as_api.run(
        me, "select * from app.request_context($1, $2, null)", me.id, other.session_id
    )
    assert row["session_active"] is False
    # A blocked account is reported as blocked, with no features.
    await world.db.execute("update app.profiles set status = 'blocked' where id = $1", me.id)
    (row,) = await as_api.run(
        me,
        "select * from app.request_context($1, $2, null, '{library,courses,quiz}')",
        me.id,
        me.session_id,
    )
    assert row["status"] == "blocked" and row["features"] == []


async def test_the_folded_device_answer_is_the_databases_answer(
    client: httpx.AsyncClient, world: World, as_api: AsApi
) -> None:
    student = await world.student()
    lesson = await world.lesson("spoken-english")
    url = f"{API}/lessons/{lesson['lesson']}"
    # Not registered yet: refused.
    assert (await client.get(url, headers=student.headers)).status_code == 403
    assert (await client.get(f"{API}/me/device", headers=student.headers)).json() == {
        "current": False
    }
    await world.register_device(client, student)
    assert (await client.get(url, headers=student.headers)).status_code == 200
    assert (await client.get(f"{API}/me/device", headers=student.headers)).json() == {
        "current": True
    }

    for device, expected in ((student.device_id, True), (uuid.uuid4().hex, False), (None, False)):
        digest = hash_device_id(device) if device else None
        (row,) = await as_api.run(
            student,
            "select device_current, app.device_is_current($3) as single "
            "from app.request_context($1, $2, $3)",
            student.id,
            student.session_id,
            digest,
        )
        assert row["device_current"] is expected and bool(row["single"]) is expected

    # Another browser, no device header, a header too short to be a device id.
    other = on_other_device(student)
    assert (await client.get(url, headers=other.headers)).status_code == 403
    bare = {"Authorization": f"Bearer {student.token}"}
    assert (await client.get(url, headers=bare)).status_code == 403
    assert (await client.get(url, headers={**bare, "X-Device-Id": "short"})).status_code == 422
    # The other browser signs in: it becomes current and the first one stops, at once.
    await world.register_device(client, other)
    assert (await client.get(url, headers=other.headers)).status_code == 200
    stale = await client.get(url, headers=student.headers)
    assert stale.status_code == 403
    assert stale.json()["error"]["code"] == "device_not_current"
    assert (await client.get(f"{API}/me/device", headers=student.headers)).json() == {
        "current": False
    }


async def test_a_feature_the_route_did_not_declare_is_still_asked_of_the_database(
    client: httpx.AsyncClient, app: FastAPI, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    """`Ctx.feature_allowed` never answers from what it was not given."""
    from app.auth.context import Ctx, Principal

    student = await world.student()
    visitor = await world.user("user")
    async with app.state.pool.acquire() as conn, conn.transaction():
        for actor, role, expected in ((student, "student", True), (visitor, "user", False)):
            await conn.execute(
                "select set_config('app.user_id', $1, true), set_config('app.session_id', $2, true)",
                str(actor.id),
                str(actor.session_id),
            )
            ctx = Ctx(
                principal=Principal(actor.id, actor.session_id, role, "", "", None, False),  # type: ignore[arg-type]
                db=conn,
                request_id="test",
                ip=None,
                features_asked=frozenset({"library"}),
                features=frozenset({"library"}),
            )
            assert await ctx.feature_allowed("library") is True
            assert await ctx.feature_allowed("courses") is expected
            assert await ctx.feature_allowed("no-such-feature") is False

    # Every route that declares a feature is found, so none of them pays the extra question.
    from tests.conftest import api_routes

    declared = [
        r for r in api_routes(app)
        if any(
            getattr(getattr(d, "call", None), "feature_key", None)
            for d in _flatten(r.dependant)
        )
    ]  # fmt: skip
    assert len(declared) >= 20


def _flatten(dependant: Any) -> list[Any]:
    found: list[Any] = []
    for sub in getattr(dependant, "dependencies", None) or ():
        found.append(sub)
        found.extend(_flatten(sub))
    return found


# --- A remembered token -------------------------------------------------------------


async def test_a_token_is_verified_once_and_the_account_is_still_checked_every_time(
    client: httpx.AsyncClient, app: FastAPI, world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    verifier: TokenVerifier = app.state.verifier
    decoded: list[str] = []
    original = verifier._decode

    async def counting(token: str) -> dict[str, Any]:
        decoded.append(token)
        return await original(token)

    monkeypatch.setattr(verifier, "_decode", counting)

    student = await world.student()
    for _ in range(3):
        assert (await client.get(f"{API}/me", headers=student.headers)).status_code == 200
    assert decoded == [student.token]

    # Blocked: the remembered token no longer opens anything.
    await world.db.execute("update app.profiles set status = 'blocked' where id = $1", student.id)
    blocked = await client.get(f"{API}/me", headers=student.headers)
    assert (blocked.status_code, blocked.json()["error"]["code"]) == (403, "account_blocked")
    await world.db.execute("update app.profiles set status = 'active' where id = $1", student.id)
    assert (await client.get(f"{API}/me", headers=student.headers)).status_code == 200

    # Signed out: the same.
    await world.db.execute("delete from auth.sessions where id = $1", student.session_id)
    gone = await client.get(f"{API}/me", headers=student.headers)
    assert (gone.status_code, gone.json()["error"]["code"]) == (401, "session_revoked")
    assert decoded == [student.token]


async def test_a_remembered_token_still_expires_and_bad_tokens_are_never_remembered(
    client: httpx.AsyncClient, app: FastAPI, world: World
) -> None:
    verifier: TokenVerifier = app.state.verifier
    student = await world.student()
    # Expired seven seconds ago: inside the ten seconds allowed for clocks that
    # disagree, so it is accepted and remembered. Three seconds later it is not.
    short = make_token(student.id, student.session_id, expires_in=-7)
    headers = {"Authorization": f"Bearer {short}"}
    assert (await client.get(f"{API}/me", headers=headers)).status_code == 200
    assert (await client.get(f"{API}/me", headers=headers)).status_code == 200
    await asyncio.sleep(3.5)
    expired = await client.get(f"{API}/me", headers=headers)
    assert (expired.status_code, expired.json()["error"]["code"]) == (401, "invalid_token")

    before = len(verifier._verified)
    for bad in (
        make_token(student.id, student.session_id, secret="x" * 40),
        make_token(student.id, student.session_id, expires_in=-60),
        make_token(student.id, student.session_id, audience="someone-else"),
        make_token(student.id, student.session_id, extra={"role": "anon"}),
        short[:-2] + ("AA" if not short.endswith("AA") else "BB"),
        "not-a-token",
    ):
        for _ in range(2):
            refused = await client.get(f"{API}/me", headers={"Authorization": f"Bearer {bad}"})
            assert refused.status_code == 401
    assert len(verifier._verified) == before


async def test_the_memory_of_tokens_is_bounded(
    app: FastAPI, world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    verifier = TokenVerifier(app.state.settings)
    monkeypatch.setattr(TokenVerifier, "_MAX_REMEMBERED", 20)
    student = await world.student()
    tokens = [
        make_token(student.id, student.session_id, extra={"n": n}, expires_in=600 + n)
        for n in range(75)
    ]
    for token in tokens:
        await verifier.verify(token)
        assert len(verifier._verified) <= 20
    # A token that was let go is simply verified again.
    assert (await verifier.verify(tokens[0])).user_id == student.id


# --- The connection's reset rides with the COMMIT ------------------------------------


@pytest_asyncio.fixture
async def owner_pool(database: Database) -> AsyncIterator[asyncpg.Pool[Any]]:
    """The API's own kind of pool, one connection, as a user who may create a
    temporary table (the reset tests need a COMMIT that fails)."""
    settings = make_settings(database, database_url=database.admin_dsn, db_pool_max=1)
    pool = await create_pool(settings)
    try:
        yield pool
    finally:
        await pool.close()


class Sent:
    """Every statement text the connection sends, in order."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.queries: list[str] = []
        original = asyncpg.Connection.execute

        async def recording(conn: Any, query: str, *args: Any, **kwargs: Any) -> str:
            self.queries.append(query)
            return await original(conn, query, *args, **kwargs)

        monkeypatch.setattr(asyncpg.Connection, "execute", recording)

    def resets(self) -> list[str]:
        return [q for q in self.queries if "RESET ALL" in q]


async def leftover(pool: asyncpg.Pool[Any]) -> str | None:
    """What the next user of the connection sees of a session-level setting."""
    async with pool.acquire() as conn:
        value: str | None = await conn.fetchval("select current_setting('app.user_id', true)")
        return value or None


async def test_a_commit_carries_the_reset_and_nothing_survives_it(
    owner_pool: asyncpg.Pool[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    sent = Sent(monkeypatch)
    async with owner_pool.acquire() as conn, conn.transaction():
        assert isinstance(conn._con, ApiConnection)
        # A session-level setting, as a careless statement might leave behind.
        await conn.fetchval("select set_config('app.user_id', 'left-behind', false)")
    assert len(sent.resets()) == 1 and sent.resets()[0].startswith("COMMIT;")
    assert [q for q in sent.queries if q.startswith(("BEGIN", "COMMIT"))] == [
        "BEGIN;",
        sent.resets()[0],
    ]
    sent.queries.clear()
    assert await leftover(owner_pool) is None


async def test_a_rollback_carries_the_reset_too(
    owner_pool: asyncpg.Pool[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    sent = Sent(monkeypatch)
    with pytest.raises(asyncpg.DivisionByZeroError):
        async with owner_pool.acquire() as conn, conn.transaction():
            await conn.execute("set app.user_id = 'left-behind'")
            await conn.fetchval("select 1 / 0")
    assert len(sent.resets()) == 1 and sent.resets()[0].startswith("ROLLBACK;")
    assert await leftover(owner_pool) is None


async def test_a_savepoint_does_not_reset_and_the_outer_commit_does(
    owner_pool: asyncpg.Pool[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    sent = Sent(monkeypatch)
    async with owner_pool.acquire() as conn, conn.transaction():
        await conn.fetchval("select set_config('app.user_id', 'caller', true)")
        async with conn.transaction():
            await conn.fetchval("select 1")
        # Still inside the request's transaction, still bound to the caller.
        assert sent.resets() == []
        assert await conn.fetchval("select current_setting('app.user_id', true)") == "caller"
        with pytest.raises(asyncpg.DivisionByZeroError):
            async with conn.transaction():
                await conn.fetchval("select 1 / 0")
        assert sent.resets() == []
        assert await conn.fetchval("select current_setting('app.user_id', true)") == "caller"
    assert len(sent.resets()) == 1


async def test_any_other_path_gets_the_pools_ordinary_reset(
    owner_pool: asyncpg.Pool[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    sent = Sent(monkeypatch)
    # No transaction at all.
    async with owner_pool.acquire() as conn:
        await conn.execute("set app.user_id = 'left-behind'")
    assert len(sent.resets()) == 1 and not sent.resets()[0].startswith(("COMMIT", "ROLLBACK"))
    assert await leftover(owner_pool) is None

    # A statement after the commit: the reset that rode with the commit is not
    # trusted, and the pool resets again.
    sent.queries.clear()
    async with owner_pool.acquire() as conn:
        async with conn.transaction():
            await conn.fetchval("select 1")
        await conn.execute("set app.user_id = 'after-the-commit'")
    assert len(sent.resets()) == 2
    assert await leftover(owner_pool) is None

    # A COMMIT that fails: nothing is skipped.
    sent.queries.clear()
    with pytest.raises(asyncpg.UniqueViolationError):
        async with owner_pool.acquire() as conn, conn.transaction():
            await conn.execute("set app.user_id = 'left-behind'")
            await conn.execute(
                "create temporary table once (n integer, "
                "constraint once_n unique (n) deferrable initially deferred) on commit drop"
            )
            await conn.execute("insert into once values (1), (1)")
    assert sent.resets()[0].startswith("COMMIT;")
    assert not sent.resets()[-1].startswith(("COMMIT", "ROLLBACK")), sent.resets()
    assert await leftover(owner_pool) is None


async def test_the_callers_identity_never_reaches_the_next_request(
    client: httpx.AsyncClient, app: FastAPI, world: World
) -> None:
    student = await world.student()
    for _ in range(12):  # more than the pool: every connection has served this caller
        assert (await client.get(f"{API}/me", headers=student.headers)).status_code == 200
    for _ in range(12):
        async with app.state.pool.acquire() as conn:
            assert not await conn.fetchval("select current_setting('app.user_id', true)")
            assert await conn.fetchval("select app.current_user_id()") is None
            assert await conn.fetchval("select count(*) from app.profiles") == 0


# --- The pool -----------------------------------------------------------------------


def test_prepared_statements_are_kept_except_behind_a_transaction_pooler(
    database: Database,
) -> None:
    base = "postgresql://wingz_api:pw@aws-1-eu-west-1.pooler.supabase.com"
    assert (
        statement_cache_size(make_settings(database, database_url=f"{base}:5432/postgres")) == 200
    )
    assert statement_cache_size(make_settings(database, database_url=f"{base}:6543/postgres")) == 0
    assert statement_cache_size(make_settings(database, database_url=f"{base}/postgres")) == 200
    # Said outright, it is obeyed either way.
    forced = make_settings(
        database, database_url=f"{base}:6543/postgres", db_statement_cache_size=50
    )
    assert statement_cache_size(forced) == 50
    off = make_settings(database, database_url=f"{base}:5432/postgres", db_statement_cache_size=0)
    assert statement_cache_size(off) == 0


async def test_warming_opens_that_many_connections_and_never_raises(database: Database) -> None:
    pool = await create_pool(make_settings(database, db_pool_min=1, db_pool_max=6))
    try:
        assert pool.get_size() == 1
        assert await warm_pool(pool, 4) == 4
        assert pool.get_size() >= 4 and pool.get_idle_size() == pool.get_size()
        assert await warm_pool(pool, 0) == 0
    finally:
        await pool.close()
    # A pool that cannot answer: no exception, just the count.
    assert await warm_pool(pool, 2) == 0


async def test_time_spent_waiting_for_a_connection_is_counted(database: Database) -> None:
    pool = await create_pool(make_settings(database, db_pool_max=1))
    timings = core_db.RequestTimings()
    token = core_db.request_timings.set(timings)
    try:
        async with pool.acquire() as conn, conn.transaction():
            await conn.fetchval("select $1::int", 1)
            await conn.fetchval("select $1::int", 1)
    finally:
        core_db.request_timings.reset(token)
        await pool.close()
    assert timings.db_statements == 4 and timings.db_ms > 0 and timings.pool_wait_ms >= 0
    # BEGIN, two statements already prepared on this connection or not, COMMIT.
    assert 4 <= timings.db_round_trips <= 6
