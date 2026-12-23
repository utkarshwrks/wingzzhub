"""Postgres connection pool.

Waiting for a free connection is limited (`db_acquire_timeout_seconds`, 5
seconds unless set): a request that cannot get one is answered 503
`service_busy` instead of hanging.

The API connects as the least-privilege role wingz_api. All SQL in this
codebase uses bound parameters ($1, $2, ...); values are never formatted into
query text.
"""

from __future__ import annotations

import json
import logging
from collections.abc import Generator
from typing import Any

import asyncpg

from app.core.config import Settings
from app.core.errors import AppError

logger = logging.getLogger("wingz.db")


async def _init_connection(conn: asyncpg.Connection[Any]) -> None:
    for type_name in ("json", "jsonb"):
        await conn.set_type_codec(
            type_name, encoder=json.dumps, decoder=json.loads, schema="pg_catalog"
        )


# How long a request waits for a free connection before it is told to try
# again. Without a limit, a pool whose connections are all held by slow
# requests makes every other request hang with them.
DEFAULT_ACQUIRE_TIMEOUT_SECONDS = 5.0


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
        try:
            return await self._inner.__aenter__()
        except TimeoutError as exc:
            logger.warning("db_pool_exhausted", extra={"event": "db_pool_exhausted"})
            raise _pool_busy() from exc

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


async def create_pool(settings: Settings) -> asyncpg.Pool[Any]:
    pool = TimedPool(
        settings.database_url.get_secret_value(),
        min_size=settings.db_pool_min,
        max_size=settings.db_pool_max,
        max_queries=50_000,
        max_inactive_connection_lifetime=300.0,
        init=_init_connection,
        loop=None,
        connection_class=asyncpg.Connection,
        record_class=asyncpg.Record,
        command_timeout=15,
        statement_cache_size=settings.db_statement_cache_size,
        server_settings={"application_name": "wingz-api"},
    )
    timeout = getattr(settings, "db_acquire_timeout_seconds", DEFAULT_ACQUIRE_TIMEOUT_SECONDS)
    if isinstance(timeout, (int, float)) and not isinstance(timeout, bool) and timeout > 0:
        pool.acquire_timeout = float(timeout)
    await pool
    return pool
