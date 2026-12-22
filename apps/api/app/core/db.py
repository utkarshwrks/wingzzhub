"""Postgres connection pool.

The API connects as the least-privilege role wingz_api. All SQL in this
codebase uses bound parameters ($1, $2, ...); values are never formatted into
query text.
"""

from __future__ import annotations

import json
from typing import Any

import asyncpg

from app.core.config import Settings


async def _init_connection(conn: asyncpg.Connection[Any]) -> None:
    for type_name in ("json", "jsonb"):
        await conn.set_type_codec(
            type_name, encoder=json.dumps, decoder=json.loads, schema="pg_catalog"
        )


async def create_pool(settings: Settings) -> asyncpg.Pool[Any]:
    pool = await asyncpg.create_pool(
        dsn=settings.database_url.get_secret_value(),
        min_size=settings.db_pool_min,
        max_size=settings.db_pool_max,
        command_timeout=15,
        statement_cache_size=settings.db_statement_cache_size,
        init=_init_connection,
        server_settings={"application_name": "wingz-api"},
    )
    if pool is None:  # pragma: no cover - asyncpg typing quirk
        raise RuntimeError("could not create the database pool")
    return pool
