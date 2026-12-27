"""The search index worker: turning published content into searchable chunks.

The database queues a job whenever a source is published or edited
(app.ai_source_changed). This module works the queue the way the email outbox
is worked, and for the same reason, in short committed steps:

1. claim   app.claim_index_jobs marks jobs 'running' and hands over each
           source's current text (or nothing, when it is gone or unpublished).
2. plan    the text is cut into chunks here; app.plan_index_job stores them,
           drops the ones that no longer exist and says which still need a
           vector. Text whose vector is already held is not asked for again.
3. embed   no transaction is open while the embedding provider is called.
4. store   app.store_chunk_vectors, then app.finish_index_job.

A crash leaves the job 'running'; the database offers it again after 10
minutes. A failure goes back to 'pending' with the database's back-off, and
to 'failed' when its tries are used up, where an admin can see and retry it.
A provider that is only busy, or a used-up daily allowance, does not use up
a try.

With no embedding provider the text is still stored, so full-text search
works; vectors are made when a provider is switched on.

Text is redacted before it is stored, so nothing downstream (the embedding
provider, the text model) is sent an email address, a phone number or a link
that staff typed into a note.

Who may do this is decided by the database: an admin, or a worker that knows
the indexer key. Nothing from a document is logged: ids, counts and outcomes.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import asdict, dataclass
from typing import Any
from uuid import UUID

import asyncpg

from app.core import ai_safety
from app.core.chunking import Chunk, chunk_document
from app.integrations.ai.base import AiError, AiRateLimited
from app.integrations.ai.embeddings import BATCH_SIZE, Document, EmbeddingProvider

logger = logging.getLogger("wingz.indexer")

BATCH_JOBS = 10
EMBED_TIMEOUT_SECONDS = 60.0


@dataclass(frozen=True)
class IndexActor:
    """An admin working the queue by hand."""

    user_id: UUID
    session_id: UUID


@dataclass
class IndexReport:
    claimed: int = 0
    done: int = 0
    removed: int = 0
    retried: int = 0
    failed: int = 0
    embedded: int = 0

    def as_dict(self) -> dict[str, int]:
        return asdict(self)


@asynccontextmanager
async def _transaction(
    pool: asyncpg.Pool[Any], worker_key: str | None, actor: IndexActor | None
) -> AsyncIterator[Any]:
    """One committed transaction that has told the database who is working."""
    async with pool.acquire() as conn, conn.transaction():
        if actor is not None:
            await conn.execute(
                "select set_config('app.user_id', $1, true), "
                "set_config('app.session_id', $2, true)",
                str(actor.user_id),
                str(actor.session_id),
            )
        elif worker_key:
            await conn.execute("select set_config('app.worker_key', $1, true)", worker_key)
        yield conn


def _chunks(document: Any) -> list[Chunk]:
    """The chunks of a claimed document, with personal details removed."""
    parts = document
    if not isinstance(parts, list):
        return []
    safe = [
        {
            "visibility": str(part.get("visibility", "staff")),
            "title": ai_safety.redact(str(part.get("title") or "")),
            "text": ai_safety.redact(str(part.get("text") or "")),
        }
        for part in parts
        if isinstance(part, dict)
    ]
    return chunk_document(safe)


def _reason(exc: BaseException) -> str:
    text = str(exc)
    return text if text.isidentifier() and text.islower() else type(exc).__name__.lower()


async def _log(
    pool: asyncpg.Pool[Any],
    worker_key: str | None,
    actor: IndexActor | None,
    embedder: EmbeddingProvider,
    texts: int,
    started: float,
    outcome: str,
) -> None:
    try:
        async with _transaction(pool, worker_key, actor) as conn:
            await conn.execute(
                "select app.log_ai_call('indexing', $1, $2, $3, $4, $5, 0, '{}', '{}', $6)",
                embedder.name,
                embedder.model,
                f"v{embedder.version}",
                int((time.monotonic() - started) * 1000),
                texts,
                outcome[:40],
            )
    except Exception:
        logger.warning("index_log_failed", extra={"event": "index_log_failed"})


async def _index_one(
    pool: asyncpg.Pool[Any],
    embedder: EmbeddingProvider | None,
    worker_key: str | None,
    actor: IndexActor | None,
    job: asyncpg.Record,
    report: IndexReport,
) -> None:
    job_id: UUID = job["id"]
    chunks = _chunks(job["document"]) if job["document"] is not None else []
    # The pool's JSON codec encodes these (app.core.db).
    payload = [
        {
            "chunk_no": c.chunk_no,
            "visibility": c.visibility,
            "title": c.title,
            "body": c.body,
            "hash": c.content_hash,
        }
        for c in chunks
    ]
    async with _transaction(pool, worker_key, actor) as conn:
        wanted = await conn.fetch(
            "select * from app.plan_index_job($1, $2::jsonb)", job_id, payload
        )
        if not wanted or embedder is None:
            await conn.execute("select app.finish_index_job($1)", job_id)
            report.done += 1
            report.removed += 0 if chunks else 1
            return
        if (wanted[0]["model"], wanted[0]["version"]) != (embedder.model, embedder.version):
            # The settings changed under a running worker: the next run sets the target.
            await conn.execute("select app.fail_index_job($1, 'model_changed', false, 60)", job_id)
            report.retried += 1
            return
        requests = -(-len(wanted) // BATCH_SIZE)
        if not await conn.fetchval("select app.claim_worker_embedding($1)", requests):
            await conn.execute(
                "select app.fail_index_job($1, 'embedding_cap_reached', false, 3600)", job_id
            )
            report.retried += 1
            return

    started = time.monotonic()
    try:
        vectors = await asyncio.wait_for(
            embedder.embed_documents([Document(row["title"], row["body"]) for row in wanted]),
            EMBED_TIMEOUT_SECONDS,
        )
        if len(vectors) != len(wanted):
            raise ValueError("wrong_count")
    except (AiError, TimeoutError, ValueError) as exc:
        busy = isinstance(exc, AiRateLimited)
        retry = int(getattr(exc, "retry_after", 0) or 60) if busy else None
        reason = "rate_limited" if busy else _reason(exc)
        async with _transaction(pool, worker_key, actor) as conn:
            status = await conn.fetchval(
                "select app.fail_index_job($1, $2, $3, $4)", job_id, reason, not busy, retry
            )
            # No result came back: the academy's allowance is not used.
            await conn.execute("select app.release_worker_embedding($1)", requests)
        await _log(pool, worker_key, actor, embedder, len(wanted), started, reason)
        if status == "failed":
            report.failed += 1
        else:
            report.retried += 1
        logger.warning(
            "index_job_failed",
            extra={"event": "index_job_failed", "job": str(job_id), "reason": reason},
        )
        return

    items = [
        {"chunk_id": str(row["chunk_id"]), "embedding": vector}
        for row, vector in zip(wanted, vectors, strict=True)
    ]
    async with _transaction(pool, worker_key, actor) as conn:
        await conn.execute(
            "select app.store_chunk_vectors($1, $2, $3, $4, $5::jsonb)",
            job_id,
            wanted[0]["slot"],
            embedder.model,
            embedder.version,
            items,
        )
        await conn.execute("select app.finish_index_job($1)", job_id)
    await _log(pool, worker_key, actor, embedder, len(wanted), started, "ok")
    report.done += 1
    report.embedded += len(wanted)


async def run_once(
    pool: asyncpg.Pool[Any],
    embedder: EmbeddingProvider | None,
    worker_key: str | None,
    limit: int = BATCH_JOBS,
    actor: IndexActor | None = None,
) -> IndexReport:
    """Work up to `limit` jobs that are due. Raises asyncpg errors from the claim only."""
    report = IndexReport()
    async with _transaction(pool, worker_key, actor) as conn:
        if embedder is not None:
            await conn.execute(
                "select app.set_embedding_target($1, $2)", embedder.model, embedder.version
            )
        jobs = await conn.fetch("select * from app.claim_index_jobs($1)", limit)
    report.claimed = len(jobs)
    for job in jobs:
        try:
            await _index_one(pool, embedder, worker_key, actor, job, report)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            # Leave the job 'running': the database offers it again in 10 minutes.
            logger.error(
                "index_job_error",
                extra={
                    "event": "index_job_error",
                    "job": str(job["id"]),
                    "error": type(exc).__name__,
                },
            )
            try:
                async with _transaction(pool, worker_key, actor) as conn:
                    await conn.execute(
                        "select app.fail_index_job($1, 'worker_error', true, null)", job["id"]
                    )
                report.retried += 1
            except Exception:
                logger.warning("index_job_unmarked", extra={"event": "index_job_unmarked"})
    if report.claimed:
        logger.info("index_run", extra={"event": "index_run", **report.as_dict()})
    return report


async def rebuild(
    pool: asyncpg.Pool[Any], worker_key: str | None, actor: IndexActor | None = None
) -> int:
    """Queue every source that belongs in the index. Returns how many were queued."""
    async with _transaction(pool, worker_key, actor) as conn:
        return int(await conn.fetchval("select app.rebuild_search_index()"))


async def run_loop(
    pool: asyncpg.Pool[Any],
    embedder: EmbeddingProvider | None,
    worker_key: str,
    interval_seconds: float = 60.0,
    limit: int = BATCH_JOBS,
) -> None:
    """Work what is due every `interval_seconds`, until cancelled."""
    while True:
        try:
            await run_once(pool, embedder, worker_key, limit)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.error(
                "index_loop_failed",
                extra={"event": "index_loop_failed", "error": type(exc).__name__},
            )
        await asyncio.sleep(interval_seconds)
