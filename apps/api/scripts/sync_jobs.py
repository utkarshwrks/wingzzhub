"""Sync the job sources once, and stop.

For a scheduled job (cron, a GitHub Actions schedule, the host's scheduler):

    uv run python -m scripts.sync_jobs
    uv run python -m scripts.sync_jobs --source himalayas

It connects as the API's own database role (DATABASE_URL) and proves itself
to the database with JOBS_WORKER_KEY; see docs/DEPLOYMENT.md for the one-time
SQL that registers the key's hash under the name "jobs". It calls only the
job sources on the allow-list (app/core/outbound.py), within the page budget
in Settings, and it is safe to run twice. It prints numbers and short reason
codes only.

Exit status: 0 the run finished (a source that failed keeps its last good
data and is reported in the output); 2 the worker key or the database is not
set up.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys

import asyncpg

from app.core import jobs_sync
from app.core.config import get_settings
from app.core.db import create_pool
from app.integrations.jobs import registry

EXIT_NOT_CONFIGURED = 2


async def run(source: str | None) -> int:
    try:
        settings = get_settings()
    except ValueError:
        # pydantic's message can echo a value, so it is not printed.
        print("The API settings are missing or not valid. Check apps/api/.env.")
        return EXIT_NOT_CONFIGURED
    worker_key = settings.jobs_worker_key.get_secret_value() if settings.jobs_worker_key else ""
    if len(worker_key) < 32:
        print("JOBS_WORKER_KEY is not set, or is shorter than 32 characters.")
        return EXIT_NOT_CONFIGURED
    adapters = [a for a in registry.build(settings) if source in (None, a.key)]
    if not adapters:
        print(f"There is no source to sync called {source!r}.")
        return EXIT_NOT_CONFIGURED
    try:
        pool = await create_pool(settings)
    except (OSError, asyncpg.PostgresError) as exc:
        print(f"Could not connect to the database ({type(exc).__name__}).")
        return EXIT_NOT_CONFIGURED
    try:
        reports = await jobs_sync.sync_all(pool, adapters, worker_key)
    except asyncpg.InsufficientPrivilegeError:
        print("The database did not accept JOBS_WORKER_KEY. Register its hash first.")
        return EXIT_NOT_CONFIGURED
    finally:
        for adapter in adapters:
            await adapter.aclose()
        await pool.close()
    print(json.dumps([r.as_dict() for r in reports], sort_keys=True))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync the job sources once.")
    parser.add_argument("--source", help="only this source, for example himalayas")
    args = parser.parse_args()
    return asyncio.run(run(args.source))


if __name__ == "__main__":
    sys.exit(main())
