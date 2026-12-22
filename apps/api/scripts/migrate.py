"""Apply the SQL migrations in supabase/migrations to a database.

Usage (from apps/api):
    uv run python -m scripts.migrate status     # what is applied, what is pending
    uv run python -m scripts.migrate apply      # apply pending migrations
    uv run python -m scripts.migrate set-api-password   # enable the wingz_api login

It reads MIGRATION_DATABASE_URL (a privileged connection, e.g. the Supabase
"postgres" user). That URL is used only by this script, never by the API.

Applied versions are recorded in supabase_migrations.schema_migrations, the
same table the Supabase CLI uses, so `supabase db push` stays in step if you
adopt the CLI later.

Safety: the script prints the target host and refuses to run against the
project named in PRODUCTION_SUPABASE_REF unless --production is passed.
"""

from __future__ import annotations

import argparse
import asyncio
import os
import secrets
import sys
from pathlib import Path
from urllib.parse import urlsplit

import asyncpg

MIGRATIONS = Path(__file__).resolve().parents[3] / "supabase" / "migrations"


def load_env_file() -> None:
    """Read apps/api/.env for values that are not already in the environment."""
    env_file = Path(__file__).resolve().parents[1] / ".env"
    if not env_file.exists():
        return
    for raw in env_file.read_text().splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def target(url: str, allow_production: bool) -> str:
    host = urlsplit(url).hostname or "local socket"
    user = urlsplit(url).username or ""
    live_ref = os.environ.get("PRODUCTION_SUPABASE_REF", "").strip()
    if live_ref and (live_ref in host or live_ref in user) and not allow_production:
        raise SystemExit(
            f"Refusing to run: {host} is the live project. Pass --production if you mean it."
        )
    return host


def migrations() -> list[tuple[str, str, Path]]:
    found = []
    for path in sorted(MIGRATIONS.glob("*.sql")):
        version, _, name = path.stem.partition("_")
        found.append((version, name, path))
    return found


async def applied_versions(conn: asyncpg.Connection) -> set[str]:
    await conn.execute(
        """
        create schema if not exists supabase_migrations;
        create table if not exists supabase_migrations.schema_migrations (
          version text primary key,
          statements text[],
          name text
        );
        """
    )
    rows = await conn.fetch("select version from supabase_migrations.schema_migrations")
    return {r["version"] for r in rows}


async def status(conn: asyncpg.Connection) -> int:
    done = await applied_versions(conn)
    for version, name, _ in migrations():
        print(f"  {'applied' if version in done else 'PENDING'}  {version}  {name}")
    return 0


async def apply(conn: asyncpg.Connection) -> int:
    done = await applied_versions(conn)
    pending = [m for m in migrations() if m[0] not in done]
    if not pending:
        print("Nothing to apply.")
        return 0
    for version, name, path in pending:
        sql = path.read_text()
        # One transaction per migration: it applies completely or not at all.
        async with conn.transaction():
            await conn.execute(sql)
            await conn.execute(
                "insert into supabase_migrations.schema_migrations (version, name, statements) "
                "values ($1, $2, $3)",
                version,
                name,
                [sql],
            )
        print(f"  applied  {version}  {name}")
    return 0


async def set_api_password(conn: asyncpg.Connection) -> int:
    password = secrets.token_urlsafe(32)
    # ALTER ROLE cannot take a bound parameter; the value is generated here and
    # is URL-safe base64, so it contains no quote characters.
    await conn.execute(f"alter role wingz_api with login password '{password}'")
    print("wingz_api can now log in. Put this in apps/api/.env as the DATABASE_URL password:")
    print(password)
    return 0


async def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("command", choices=["status", "apply", "set-api-password"])
    parser.add_argument("--production", action="store_true")
    args = parser.parse_args()

    load_env_file()
    url = os.environ.get("MIGRATION_DATABASE_URL")
    if not url:
        print("MIGRATION_DATABASE_URL is not set.", file=sys.stderr)
        return 2
    print(f"Target database host: {target(url, args.production)}")

    conn = await asyncpg.connect(url, statement_cache_size=0, timeout=20)
    try:
        commands = {"status": status, "apply": apply, "set-api-password": set_api_password}
        return await commands[args.command](conn)
    finally:
        await conn.close()


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
