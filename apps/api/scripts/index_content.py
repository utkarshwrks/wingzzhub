"""Work the search index queue, once, and stop.

For a scheduled job, or by hand after loading content:

    uv run python -m scripts.index_content             # up to 50 items
    uv run python -m scripts.index_content --limit 20
    uv run python -m scripts.index_content --all       # until the queue is empty
    uv run python -m scripts.index_content --rebuild   # queue every source again, then --all

--rebuild is for after a restore: it rebuilds the whole index, vectors
included, from the source text. Text that has not changed and already has
its vector costs no embedding call.

It connects as the API's own database role (DATABASE_URL) and proves itself
to the database with INDEXER_WORKER_KEY; see docs/SECURITY.md for the one-time
SQL that registers the key's hash under the name 'indexer'. With no embedding
provider configured it still stores the text, so search by words works.
It prints numbers only.

Exit status: 0 the run finished (even if some items failed and will be
retried); 2 the worker key or the database is not set up.
"""

from __future__ import annotations

import argparse
import asyncio
import json

import asyncpg

from app.core import indexer
from app.core.config import get_settings
from app.core.db import create_pool
from app.integrations.ai.registry import build_embedder

EXIT_NOT_CONFIGURED = 2
MAX_ROUNDS = 200


async def run(limit: int, everything: bool, rebuild: bool = False) -> int:
    try:
        settings = get_settings()
    except ValueError:
        # pydantic's message can echo a value, so it is not printed.
        print("The API settings are missing or not valid. Check apps/api/.env.")
        return EXIT_NOT_CONFIGURED
    key = settings.indexer_worker_key.get_secret_value() if settings.indexer_worker_key else ""
    if len(key.strip()) < 32:
        print("INDEXER_WORKER_KEY is not set, or is shorter than 32 characters.")
        return EXIT_NOT_CONFIGURED
    try:
        pool = await create_pool(settings)
    except (OSError, asyncpg.PostgresError) as exc:
        print(f"Could not connect to the database ({type(exc).__name__}).")
        return EXIT_NOT_CONFIGURED
    embedder = build_embedder(settings)
    total = indexer.IndexReport()
    queued = 0
    try:
        if rebuild:
            queued = await indexer.rebuild(pool, key.strip())
            everything = True
        for _ in range(MAX_ROUNDS if everything else 1):
            report = await indexer.run_once(pool, embedder, key.strip(), min(limit, 50))
            for name, value in report.as_dict().items():
                setattr(total, name, getattr(total, name) + value)
            if report.claimed == 0:
                break
    except asyncpg.InsufficientPrivilegeError:
        print("The database did not accept INDEXER_WORKER_KEY. Register its hash first.")
        return EXIT_NOT_CONFIGURED
    finally:
        if embedder is not None:
            await embedder.aclose()
        await pool.close()
    summary = {"embeddings": embedder is not None, **total.as_dict()}
    if rebuild:
        summary["queued"] = queued
    print(json.dumps(summary, sort_keys=True))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Work the search index queue.")
    parser.add_argument("--limit", type=int, default=50, choices=range(1, 51), metavar="1-50")
    parser.add_argument("--all", action="store_true", help="keep going until the queue is empty")
    parser.add_argument(
        "--rebuild", action="store_true", help="queue every source again, then work the queue"
    )
    args = parser.parse_args()
    return asyncio.run(run(args.limit, args.all, args.rebuild))


if __name__ == "__main__":
    raise SystemExit(main())
