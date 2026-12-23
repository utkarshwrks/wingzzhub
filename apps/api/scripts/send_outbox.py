"""Send the emails waiting in the outbox, once, and stop.

For a scheduled job (cron, a GitHub Actions schedule, the host's scheduler):

    uv run python -m scripts.send_outbox            # up to 50 mails
    uv run python -m scripts.send_outbox --limit 20

It connects as the API's own database role (DATABASE_URL) and proves itself
to the database with OUTBOX_WORKER_KEY; see docs/SECURITY.md for the one-time
SQL that registers the key's hash. It prints numbers only: no address, no
name, no subject.

Exit status: 0 the run finished (even if some mails failed and will be
retried); 2 email, the worker key or the database is not set up.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from typing import Any

import asyncpg

from app.core import outbox
from app.core.config import Settings, get_settings
from app.core.db import create_pool
from app.integrations.email import EmailConfigError, EmailSender, build_email_sender

EXIT_NOT_CONFIGURED = 2


class _WithEnvironment:
    """Settings, falling back to the environment for a name config.py does not know."""

    def __init__(self, settings: Settings) -> None:
        self.base = settings

    def __getattr__(self, name: str) -> Any:
        if hasattr(self.base, name):
            return getattr(self.base, name)
        return os.environ.get(name.upper()) or None


def _plain(value: Any) -> str:
    reveal = getattr(value, "get_secret_value", None)
    return (reveal() if callable(reveal) else str(value or "")).strip()


class _NotConfiguredError(Exception):
    """Something the job needs is not set up. The message is safe to print."""


def _configure() -> tuple[Settings, EmailSender, str]:
    try:
        settings = _WithEnvironment(get_settings())
        sender = build_email_sender(settings)
    except EmailConfigError as exc:
        raise _NotConfiguredError(f"Email settings are wrong: {exc}") from None
    except ValueError:
        # pydantic's message can echo a value, so it is not printed.
        raise _NotConfiguredError(
            "The API settings are missing or not valid. Check apps/api/.env."
        ) from None
    if sender is None:
        raise _NotConfiguredError(
            "Email is not configured (RESEND_API_KEY + EMAIL_FROM, or SMTP_HOST + SMTP_FROM)."
        )
    worker_key = _plain(settings.outbox_worker_key)
    if len(worker_key) < 32:
        raise _NotConfiguredError("OUTBOX_WORKER_KEY is not set, or is shorter than 32 characters.")
    return settings.base, sender, worker_key


async def _send(settings: Settings, sender: EmailSender, worker_key: str, limit: int) -> str:
    try:
        pool = await create_pool(settings)
    except (OSError, asyncpg.PostgresError) as exc:
        raise _NotConfiguredError(
            f"Could not connect to the database ({type(exc).__name__})."
        ) from None
    try:
        result = await outbox.send_pending(pool, sender, worker_key, limit)
        # Old sent and failed mail holds names and links: do not keep it for ever.
        await outbox.purge_old(pool, worker_key)
    except asyncpg.InsufficientPrivilegeError:
        raise _NotConfiguredError(
            "The database did not accept OUTBOX_WORKER_KEY. Register its hash first."
        ) from None
    finally:
        await pool.close()
    return json.dumps(result.as_dict(), sort_keys=True)


async def run(limit: int) -> int:
    try:
        settings, sender, worker_key = _configure()
    except _NotConfiguredError as exc:
        print(exc)
        return EXIT_NOT_CONFIGURED
    try:
        print(await _send(settings, sender, worker_key, limit))
    except _NotConfiguredError as exc:
        print(exc)
        return EXIT_NOT_CONFIGURED
    finally:
        await sender.aclose()
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Send the emails waiting in the outbox.")
    parser.add_argument("--limit", type=int, default=50, choices=range(1, 101), metavar="1-100")
    return asyncio.run(run(parser.parse_args().limit))


if __name__ == "__main__":
    sys.exit(main())
