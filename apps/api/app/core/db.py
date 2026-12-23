"""Postgres connection pool.

Waiting for a free connection is limited (`db_acquire_timeout_seconds`, 5
seconds unless set): a request that cannot get one is answered 503
`service_busy` instead of hanging.

The API connects as the least-privilege role wingz_api. All SQL in this
codebase uses bound parameters ($1, $2, ...); values are never formatted into
query text.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import Generator
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

import asyncpg

from app.core.config import Settings
from app.core.errors import AppError

logger = logging.getLogger("wingz.db")


@dataclass
class RequestTimings:
    """What one request spent, for the request log and the Server-Timing header.

    Numbers only: no SQL text, no values, nothing about the caller.
    """

    db_ms: float = 0.0
    # Statements sent, the transaction's BEGIN and COMMIT included.
    db_statements: int = 0
    # Round trips to the database. A statement that is not yet prepared on its
    # connection costs two (prepare, then run); see `ApiConnection`.
    db_round_trips: int = 0
    # Waiting for a free connection, which includes opening a new one.
    pool_wait_ms: float = 0.0
    # Token check plus loading the caller from the database.
    auth_ms: float = 0.0


# Set by the request middleware; `None` outside a request (the mail loop).
request_timings: ContextVar[RequestTimings | None] = ContextVar("request_timings", default=None)

_END_OF_TRANSACTION = frozenset({"COMMIT;", "ROLLBACK;"})


class ApiConnection(asyncpg.Connection):  # type: ignore[type-arg, unused-ignore]
    """A pooled connection that counts its round trips and saves one per request.

    **The saved round trip.** When a connection goes back to the pool, asyncpg
    resets it (`RESET ALL`, close cursors, drop advisory locks) so nothing set
    by one request can be seen by the next. That is one more round trip after
    the COMMIT. Here the same reset text is sent in the same message as the
    outermost COMMIT or ROLLBACK, and the pool's own reset is skipped only
    when that message succeeded and nothing else ran on the connection since.
    Any other path (an error, a statement after the commit, a connection used
    without a transaction) gets the pool's ordinary reset.
    """

    _reset_done: bool = False
    # True when statements are prepared again on every use (no statement
    # cache, as behind a transaction pooler).
    prepares_every_time: bool = True

    def _note(self, started: float, round_trips: int) -> None:
        timings = request_timings.get()
        if timings is not None:
            timings.db_ms += (time.perf_counter() - started) * 1000
            timings.db_statements += 1
            timings.db_round_trips += round_trips

    def _prepared_trips(self) -> int:
        return 2 if self.prepares_every_time else 1

    async def execute(self, query: str, *args: Any, **kwargs: Any) -> str:
        self._reset_done = False
        started = time.perf_counter()
        try:
            if (
                not args
                and query in _END_OF_TRANSACTION
                and getattr(self, "_top_xact", self) is None
            ):
                # The outermost transaction is ending (asyncpg clears
                # `_top_xact` just before it sends this).
                reset = super().get_reset_query()
                status: str = await super().execute(query + " " + reset, **kwargs)
                self._reset_done = bool(reset)
                return status
            return await super().execute(query, *args, **kwargs)
        finally:
            self._note(started, self._prepared_trips() if args else 1)

    async def executemany(self, command: str, args: Any, **kwargs: Any) -> None:
        self._reset_done = False
        started = time.perf_counter()
        try:
            return await super().executemany(command, args, **kwargs)
        finally:
            self._note(started, self._prepared_trips())

    async def fetch(self, query: str, *args: Any, **kwargs: Any) -> Any:
        self._reset_done = False
        started = time.perf_counter()
        try:
            return await super().fetch(query, *args, **kwargs)
        finally:
            self._note(started, self._prepared_trips())

    async def fetchval(self, query: str, *args: Any, **kwargs: Any) -> Any:
        self._reset_done = False
        started = time.perf_counter()
        try:
            return await super().fetchval(query, *args, **kwargs)
        finally:
            self._note(started, self._prepared_trips())

    async def fetchrow(self, query: str, *args: Any, **kwargs: Any) -> Any:
        self._reset_done = False
        started = time.perf_counter()
        try:
            return await super().fetchrow(query, *args, **kwargs)
        finally:
            self._note(started, self._prepared_trips())

    def get_reset_query(self) -> str:
        if self._reset_done:
            self._reset_done = False
            return ""
        return super().get_reset_query()


async def _init_connection(conn: asyncpg.Connection[Any]) -> None:
    for type_name in ("json", "jsonb"):
        await conn.set_type_codec(
            type_name, encoder=json.dumps, decoder=json.loads, schema="pg_catalog"
        )


# How long a request waits for a free connection before it is told to try
# again. Without a limit, a pool whose connections are all held by slow
# requests makes every other request hang with them.
DEFAULT_ACQUIRE_TIMEOUT_SECONDS = 5.0

DEFAULT_STATEMENT_CACHE_SIZE = 200
TRANSACTION_POOLER_PORT = 6543


def _pool_busy() -> AppError:
    return AppError(
        503,
        "service_busy",
        "The service is busy right now. Please try again in a moment.",
        headers={"Retry-After": "2"},
    )


class _Acquire:
    """`pool.acquire()` whose wait for a connection ends as a 503, not a hang or a 500."""

    def __init__(self, inner: Any) -> None:
        self._inner = inner

    async def __aenter__(self) -> Any:
        started = time.perf_counter()
        try:
            return await self._inner.__aenter__()
        except TimeoutError as exc:
            logger.warning("db_pool_exhausted", extra={"event": "db_pool_exhausted"})
            raise _pool_busy() from exc
        finally:
            timings = request_timings.get()
            if timings is not None:
                timings.pool_wait_ms += (time.perf_counter() - started) * 1000

    async def __aexit__(self, *exc: Any) -> None:
        await self._inner.__aexit__(*exc)

    def __await__(self) -> Generator[Any, None, Any]:
        return self._wait().__await__()

    async def _wait(self) -> Any:
        try:
            return await self._inner
        except TimeoutError as exc:
            logger.warning("db_pool_exhausted", extra={"event": "db_pool_exhausted"})
            raise _pool_busy() from exc


class TimedPool(asyncpg.Pool):  # type: ignore[type-arg, unused-ignore]
    """The pool, with a default limit on how long `acquire` waits.

    Every use of the pool goes through `acquire` (the pool's own `fetch` and
    `execute` included), so nothing waits for a connection for ever. A caller
    that passes its own timeout keeps it.
    """

    acquire_timeout: float = DEFAULT_ACQUIRE_TIMEOUT_SECONDS

    def acquire(self, *, timeout: float | None = None) -> Any:
        return _Acquire(
            super().acquire(timeout=self.acquire_timeout if timeout is None else timeout)
        )


def statement_cache_size(settings: Settings) -> int:
    """How many prepared statements each connection keeps.

    A kept statement is sent in one round trip instead of two. It needs a
    connection that stays with one database session, which a transaction
    pooler (Supabase's port 6543) does not give, so the cache is off there.
    `DB_STATEMENT_CACHE_SIZE` overrides the choice.
    """
    configured = getattr(settings, "db_statement_cache_size", None)
    if configured is not None:
        return int(configured)
    try:
        port = urlsplit(settings.database_url.get_secret_value()).port
    except ValueError:
        port = None
    return 0 if port == TRANSACTION_POOLER_PORT else DEFAULT_STATEMENT_CACHE_SIZE


async def create_pool(settings: Settings) -> asyncpg.Pool[Any]:
    cache_size = statement_cache_size(settings)

    async def init(conn: asyncpg.Connection[Any]) -> None:
        if isinstance(conn, ApiConnection):
            conn.prepares_every_time = cache_size == 0
        await _init_connection(conn)

    pool = TimedPool(
        settings.database_url.get_secret_value(),
        min_size=settings.db_pool_min,
        max_size=settings.db_pool_max,
        max_queries=50_000,
        # An idle connection is closed after five minutes: hosts drop silent
        # connections without telling either end, and the next request would
        # then wait on a dead one. `keep_warm` keeps a few in use so they are
        # never idle that long.
        max_inactive_connection_lifetime=300.0,
        init=init,
        loop=None,
        connection_class=ApiConnection,
        record_class=asyncpg.Record,
        command_timeout=15,
        statement_cache_size=cache_size,
        # A prepared statement stays valid for as long as its connection.
        max_cached_statement_lifetime=0,
        server_settings={"application_name": "wingz-api"},
    )
    timeout = getattr(settings, "db_acquire_timeout_seconds", DEFAULT_ACQUIRE_TIMEOUT_SECONDS)
    if isinstance(timeout, (int, float)) and not isinstance(timeout, bool) and timeout > 0:
        pool.acquire_timeout = float(timeout)
    await pool
    return pool


async def warm_pool(pool: asyncpg.Pool[Any], connections: int) -> int:
    """Use `connections` connections at once, so that many are open. Returns how many answered.

    Opening a connection to a database in another country costs a TLS
    handshake, a password exchange and several round trips: about as long as
    three or four whole requests. A page asks for several things at once, so
    with one open connection the others each pay that. Never raises.
    """

    async def touch() -> bool:
        try:
            async with pool.acquire(timeout=10) as conn:
                await conn.fetchval("select 1", timeout=10)
                # Long enough that the others cannot be handed this connection.
                await asyncio.sleep(0.05)
            return True
        except Exception:
            return False

    done = await asyncio.gather(*(touch() for _ in range(max(0, connections))))
    return sum(done)


async def keep_warm(pool: asyncpg.Pool[Any], connections: int, interval_seconds: float) -> None:
    """Background task: open `connections` at start and keep them from going idle."""
    while True:
        opened = await warm_pool(pool, connections)
        if opened < connections:
            logger.warning(
                "db_pool_warm_incomplete",
                extra={"event": "db_pool_warm_incomplete", "opened": opened, "wanted": connections},
            )
        await asyncio.sleep(interval_seconds)
