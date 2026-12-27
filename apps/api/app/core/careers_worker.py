"""Reads the resume files students asked to have read, in the background.

The worker takes a file a student uploaded under the resume rules, reads its
text in a separate process (`app.core.resume_text`) and hands the text back
to the database for that student alone. It calls no AI provider: the student
turns the text into a profile draft from their own session, where their
limits and the redaction of their identity apply. A file that gives no text
is marked with a short reason, and the student is offered pasting or the
form instead.

It proves itself to the database with `JOBS_WORKER_KEY`, the key the job
sync uses.
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import asdict, dataclass
from typing import Any

import asyncpg

from app.core.resume_text import MAX_FILE_BYTES, ResumeError, read_resume
from app.integrations.storage import Storage, StorageError

logger = logging.getLogger("wingz.careers")


@dataclass
class ReadingReport:
    claimed: int = 0
    read: int = 0
    failed: int = 0

    def as_dict(self) -> dict[str, int]:
        return asdict(self)


async def _call(pool: asyncpg.Pool[Any], worker_key: str, query: str, *args: Any) -> Any:
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("select set_config('app.worker_key', $1, true)", worker_key)
        return await conn.fetch(query, *args)


async def read_pending(
    pool: asyncpg.Pool[Any], storage: Storage | None, worker_key: str, limit: int = 5
) -> ReadingReport:
    """Read up to `limit` waiting files. Raises asyncpg errors from the claim only."""
    report = ReadingReport()
    rows = await _call(pool, worker_key, "select * from app.claim_career_extractions($1)", limit)
    report.claimed = len(rows)
    for row in rows:
        text: str | None = None
        error: str | None = None
        try:
            if storage is None or row["storage_key"] is None:
                raise ResumeError("file_missing")
            data = await storage.read_range(row["storage_key"], 0, MAX_FILE_BYTES + 1)
            text = await read_resume(data, str(row["content_type"] or ""))
        except ResumeError as exc:
            error = exc.code
        except StorageError:
            error = "file_missing"
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            error = "could_not_read"
            logger.error(
                "resume_read_error",
                extra={"event": "resume_read_error", "error": type(exc).__name__},
            )
        await _call(
            pool,
            worker_key,
            "select app.finish_career_reading($1, $2, $3)",
            row["extraction_id"],
            text,
            error,
        )
        if text is None:
            report.failed += 1
        else:
            report.read += 1
    if report.claimed:
        logger.info("resume_readings", extra={"event": "resume_readings", **report.as_dict()})
    return report


async def run_loop(
    pool: asyncpg.Pool[Any], storage: Storage | None, worker_key: str, interval_seconds: float
) -> None:
    """Read what is waiting every `interval_seconds`, until cancelled."""
    while True:
        try:
            await read_pending(pool, storage, worker_key)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.error(
                "resume_loop_failed",
                extra={"event": "resume_loop_failed", "error": type(exc).__name__},
            )
        await asyncio.sleep(interval_seconds)
