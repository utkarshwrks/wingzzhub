"""Idempotent writes.

A client sends an Idempotency-Key header with a create request. If the same
key arrives again (a retry after a timeout, a double tap on a slow phone), the
first result is returned instead of creating a duplicate.
"""

from __future__ import annotations

import hashlib
import json
from typing import Annotated, Any

from fastapi import Header

from app.auth.context import Ctx
from app.core.errors import conflict

IdempotencyKey = Annotated[
    str,
    Header(
        alias="Idempotency-Key",
        min_length=8,
        max_length=128,
        pattern=r"^[A-Za-z0-9_-]+$",
        description="A unique value per intended write, e.g. a UUID. Reuse it when retrying.",
    ),
]


def request_hash(payload: Any) -> str:
    return hashlib.sha256(json.dumps(payload, sort_keys=True, default=str).encode()).hexdigest()


async def find_replay(ctx: Ctx, key: str, route: str, digest: str) -> dict[str, Any] | None:
    """Return the stored response for this key, or None if it is new."""
    row = await ctx.db.fetchrow(
        """
        select route, request_hash, response_body
        from app.idempotency_keys
        where user_id = $1 and key = $2
        """,
        ctx.principal.user_id,
        key,
    )
    if row is None:
        return None
    if row["route"] != route or row["request_hash"] != digest:
        raise conflict(
            "idempotency_key_reused", "This Idempotency-Key was already used for another request."
        )
    body: dict[str, Any] = row["response_body"]
    return body


async def remember(
    ctx: Ctx, key: str, route: str, digest: str, status: int, body: dict[str, Any]
) -> None:
    await ctx.db.execute(
        """
        insert into app.idempotency_keys
          (user_id, key, route, request_hash, response_status, response_body)
        values ($1, $2, $3, $4, $5, $6::jsonb)
        """,
        ctx.principal.user_id,
        key,
        route,
        digest,
        status,
        body,
    )
