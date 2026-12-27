"""Keeping listings real and current: one sync run per job source.

A run asks the source for what students need within a page budget, stores
each page (the database rejects what is malformed and never stores a listing
twice), then checks again the open listings that have gone longest without a
check, and closes the ones the source no longer has. It always ends with the
database's tidy-up: listings past their closing date or 45 days old are
closed, the cap is kept, and listings closed 30 days ago are deleted with
their search chunks.

When the source fails part way, what was stored stays and nothing is closed
for being unseen: the run is recorded with a short reason, which the admin
page shows as a warning. Running it twice is safe.

The run is worked the way the email outbox is: by `scripts.sync_jobs` from a
scheduler, by a loop inside the API when `JOBS_WORKER_KEY` is set, or by an
admin pressing "Sync now". It proves itself to the database with the worker
key (or as that admin); it has no service role.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from dataclasses import asdict, dataclass
from typing import Any
from uuid import UUID

import asyncpg

from app.integrations.jobs.base import SourceAdapter, SourceError

logger = logging.getLogger("wingz.jobs")


@dataclass(frozen=True)
class SyncActor:
    """An admin running a sync by hand."""

    user_id: UUID
    session_id: UUID


@dataclass
class SyncReport:
    source: str
    status: str = "ok"  # ok | off | busy | failed
    error: str | None = None
    pages: int = 0
    added: int = 0
    updated: int = 0
    rejected: int = 0
    capped: int = 0
    checked: int = 0
    gone: int = 0
    closed: int = 0

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


@asynccontextmanager
async def _transaction(
    pool: asyncpg.Pool[Any], worker_key: str | None, actor: SyncActor | None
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


async def _store_pages(
    pool: asyncpg.Pool[Any],
    adapter: SourceAdapter,
    worker_key: str | None,
    actor: SyncActor | None,
    budget: int,
    report: SyncReport,
) -> set[str]:
    seen: set[str] = set()
    async for page in adapter.pages(budget):
        report.pages += 1
        report.rejected += page.rejected
        if not page.jobs:
            continue
        # The pool's JSON codec encodes these (app.core.db).
        records = [job.as_record() for job in page.jobs]
        async with _transaction(pool, worker_key, actor) as conn:
            counts = await conn.fetchval(
                "select app.upsert_jobs($1, $2::jsonb)", adapter.key, records
            )
        report.added += int(counts["added"])
        report.updated += int(counts["updated"])
        report.rejected += int(counts["rejected"])
        report.capped += int(counts["capped"])
        seen.update(job.external_id for job in page.jobs)
    return seen


async def _reconfirm(
    pool: asyncpg.Pool[Any],
    adapter: SourceAdapter,
    worker_key: str | None,
    actor: SyncActor | None,
    limit: int,
    seen: set[str],
    report: SyncReport,
) -> None:
    if limit <= 0:
        return
    async with _transaction(pool, worker_key, actor) as conn:
        rows = await conn.fetch("select * from app.jobs_to_confirm($1, $2)", adapter.key, limit)
    still_open: list[str] = []
    gone: list[str] = []
    try:
        for row in rows:
            external_id = row["external_id"]
            if external_id in seen:
                continue
            answer = await adapter.confirm(external_id)
            report.checked += 1
            if answer == "open":
                still_open.append(external_id)
            elif answer == "gone":
                gone.append(external_id)
    finally:
        # What was learned before a failure is still true.
        if still_open or gone:
            async with _transaction(pool, worker_key, actor) as conn:
                report.gone += int(
                    await conn.fetchval(
                        "select app.confirm_jobs($1, $2::text[], $3::text[])",
                        adapter.key,
                        still_open,
                        gone,
                    )
                )


async def sync_source(
    pool: asyncpg.Pool[Any],
    adapter: SourceAdapter,
    worker_key: str | None,
    actor: SyncActor | None = None,
) -> SyncReport:
    """One run for one source. Raises asyncpg errors from the first call only
    (the key was refused, the database is away)."""
    report = SyncReport(adapter.key)
    async with _transaction(pool, worker_key, actor) as conn:
        plan = await conn.fetchval("select app.begin_job_sync($1)", adapter.key)
    if not plan.get("enabled"):
        report.status = "off"
        return report
    if plan.get("busy"):
        report.status = "busy"
        return report

    try:
        seen = await _store_pages(
            pool, adapter, worker_key, actor, int(plan["page_budget"]), report
        )
        await _reconfirm(pool, adapter, worker_key, actor, int(plan["reconfirm"]), seen, report)
    except SourceError as exc:
        report.status, report.error = "failed", exc.code
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        # Never the message: it could hold part of a response.
        report.status, report.error = "failed", "sync_error"
        logger.error(
            "job_sync_error",
            extra={"event": "job_sync_error", "source": adapter.key, "error": type(exc).__name__},
        )
    async with _transaction(pool, worker_key, actor) as conn:
        done = await conn.fetchval(
            "select app.finish_job_sync($1, $2, $3, $4, $5, $6)",
            adapter.key,
            report.error,
            report.added,
            report.updated,
            report.gone,
            report.rejected,
        )
    report.closed = int(done["closed"])
    logger.info("job_sync", extra={"event": "job_sync", **report.as_dict()})
    return report


async def sync_all(
    pool: asyncpg.Pool[Any],
    adapters: Sequence[SourceAdapter],
    worker_key: str | None,
    actor: SyncActor | None = None,
) -> list[SyncReport]:
    return [await sync_source(pool, adapter, worker_key, actor) for adapter in adapters]


async def run_loop(
    pool: asyncpg.Pool[Any],
    adapters: Sequence[SourceAdapter],
    worker_key: str,
    interval_seconds: float,
) -> None:
    """Sync every `interval_seconds`, until cancelled."""
    while True:
        try:
            await sync_all(pool, adapters, worker_key)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.error(
                "job_sync_loop_failed",
                extra={"event": "job_sync_loop_failed", "error": type(exc).__name__},
            )
        await asyncio.sleep(interval_seconds)
