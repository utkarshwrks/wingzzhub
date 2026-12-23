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

Safety (the same check guards restore_db, migrate_old_data and
import_question_bank; see `check_target`):

- The target's host AND its Supabase project reference are printed, never the
  password. The reference is read from a `db.<ref>.supabase.co` host or from a
  pooler user name (`postgres.<ref>`), because every project shares one pooler
  host.
- The project named in PRODUCTION_SUPABASE_REF is refused unless --production.
- A target that is not on this machine is refused while
  PRODUCTION_SUPABASE_REF is not set: the check can never be silently off.
- A target whose project cannot be told (an IP address, a custom domain) is
  treated like the live project: it needs --production.
- A run that writes with --production must also say which database it means:
  --confirm-target <project ref, or the host when there is no ref>, exactly
  as printed. Applying migrations to the development project needs neither.
"""

from __future__ import annotations

import argparse
import asyncio
import os
import re
import secrets
import sys
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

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


LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
_DB_HOST = re.compile(r"^db\.([a-z0-9]{6,40})\.supabase\.[a-z.]+$")
_API_HOST = re.compile(r"^([a-z0-9]{6,40})\.supabase\.[a-z.]+$")
_POOLER_USER = re.compile(r"^[^.]+\.([a-z0-9]{6,40})$")


class TargetRefusedError(SystemExit):
    """The target is not one this run may touch. The message is safe to print."""


@dataclass(frozen=True)
class Target:
    """Where a URL points, as far as can be told without connecting."""

    hosts: tuple[str, ...]  # lower case; empty for a local socket
    ref: str | None  # the Supabase project reference, lower case
    seen: str = ""  # host, user and query in lower case: never the password

    @property
    def local(self) -> bool:
        return all(h in LOCAL_HOSTS or h.startswith("/") for h in self.hosts)

    @property
    def host(self) -> str:
        return ", ".join(self.hosts) or "local socket"

    @property
    def label(self) -> str:
        """What --confirm-target must repeat: the project ref, else the host."""
        return self.ref or self.host

    @property
    def shown(self) -> str:
        if self.local:
            return f"{self.host} (on this machine)"
        return f"{self.host} (project ref: {self.ref or 'unknown'})"


def _strip_port(host: str) -> str:
    if host.startswith("["):
        return host[1:].partition("]")[0]
    return host.rpartition(":")[0] if ":" in host else host


def read_target(url: str, env: Mapping[str, str] | None = None) -> Target:
    """Host(s) and project reference of a Postgres URL, the way asyncpg reads it:
    hosts in the address first, then `?host=`, then PGHOST, then a local socket."""
    env = os.environ if env is None else env
    try:
        parts = urlsplit(url)
        named = parts.hostname
    except ValueError:
        raise TargetRefusedError("Refusing to run: the database URL cannot be read.") from None
    if parts.scheme not in ("postgres", "postgresql"):
        raise TargetRefusedError("Refusing to run: the database URL must start with postgresql://.")
    query = {k.lower(): v[-1] for k, v in parse_qs(parts.query).items()}
    address = parts.netloc.rpartition("@")[2]
    if "," in address:
        hosts = [_strip_port(h) for h in address.split(",")]
    elif named:
        hosts = [named]
    else:
        listed = query.get("host") or env.get("PGHOST", "")
        hosts = [h for h in listed.split(",") if h]
        service = query.get("service") or env.get("PGSERVICE", "")
        if not hosts and service:
            # Defined in a file this script does not read: cannot be called local.
            hosts = [f"service {service}"]
    hosts = [unquote(h).strip().lower() for h in hosts if h.strip()]
    user = unquote(parts.username or query.get("user") or "").lower()
    if not user and not all(h in LOCAL_HOSTS or h.startswith("/") for h in hosts):
        user = env.get("PGUSER", "").lower()

    refs = {m.group(1) for h in hosts if (m := _DB_HOST.match(h))}
    if (m := _POOLER_USER.match(user)) and not all(
        h in LOCAL_HOSTS or h.startswith("/") for h in hosts
    ):
        refs.add(m.group(1))
    # Two different references in one URL: say "unknown" rather than guess.
    ref = refs.pop() if len(refs) == 1 else None
    return Target(tuple(hosts), ref, " ".join([*hosts, user, parts.query.lower()]))


def read_api_target(url: str) -> Target:
    """The same for a Supabase project URL (https://<ref>.supabase.co)."""
    try:
        host = (urlsplit(url).hostname or "").lower()
    except ValueError:
        host = ""
    if not host:
        raise TargetRefusedError("Refusing to run: SUPABASE_URL cannot be read.")
    match = _API_HOST.match(host)
    return Target((host,), match.group(1) if match else None, host)


def is_live(found: Target, env: Mapping[str, str]) -> bool:
    """Whether this is the project named in PRODUCTION_SUPABASE_REF. Case does
    not matter, and the reference anywhere in the host, user or query counts."""
    live_ref = env.get("PRODUCTION_SUPABASE_REF", "").strip().lower()
    return bool(live_ref) and (found.ref == live_ref or live_ref in found.seen)


def check_target(
    found: Target,
    allow_production: bool,
    *,
    write: bool = False,
    confirm: str | None = None,
    confirm_always: bool = False,
    env: Mapping[str, str] | None = None,
) -> None:
    """Refuse (TargetRefusedError, a SystemExit) unless this run may use the target.

    `write` says the run changes the target. Such a run needs `confirm` to
    repeat the target's label when it is the live project or one that cannot
    be identified, and for every target off this machine with `confirm_always`
    (restore_db, migrate_old_data). A `confirm` that names another database is
    always refused, needed or not.
    """
    env = os.environ if env is None else env
    stated = (confirm or "").strip().lower()
    if confirm is not None and stated != found.label.lower():
        raise TargetRefusedError(
            f"Refusing to run: --confirm-target does not match. The target is {found.shown}; "
            f"to confirm it, pass --confirm-target {found.label}"
        )
    if is_live(found, env):
        if not allow_production:
            raise TargetRefusedError(
                f"Refusing to run: {found.shown} is the live project. "
                "Pass --production if you mean it."
            )
        sensitive = True
    elif found.local:
        return
    elif not env.get("PRODUCTION_SUPABASE_REF", "").strip():
        raise TargetRefusedError(
            f"Refusing to run: {found.shown} is not on this machine and "
            "PRODUCTION_SUPABASE_REF is not set, so it cannot be told apart from the live "
            "project. Set PRODUCTION_SUPABASE_REF to the live project's reference (in "
            "apps/api/.env; any placeholder such as not-created-yet while there is no live "
            "project) and run again."
        )
    elif found.ref is None:
        if not allow_production:
            raise TargetRefusedError(
                f"Refusing to run: cannot tell which project {found.host} is, so it is treated "
                "as the live project. Pass --production if you mean it."
            )
        sensitive = True
    else:
        sensitive = False
    if write and not found.local and (sensitive or confirm_always) and not stated:
        raise TargetRefusedError(
            f"Refusing to run: this would write to {found.shown}. If that is the database "
            f"you mean, run again with --confirm-target {found.label}"
        )


def target(
    url: str,
    allow_production: bool,
    *,
    write: bool = False,
    confirm: str | None = None,
    confirm_always: bool = False,
    env: Mapping[str, str] | None = None,
) -> str:
    """Check the target (see check_target) and return what to print about it:
    the host and the project reference. Never the password or the user."""
    found = read_target(url, env)
    check_target(
        found,
        allow_production,
        write=write,
        confirm=confirm,
        confirm_always=confirm_always,
        env=env,
    )
    return found.shown


def note_url_on_command_line(flag: str, variable: str, url: str) -> None:
    """A URL passed as an argument is visible in the process list and the shell
    history. Say so when it carries a password."""
    try:
        has_password = bool(urlsplit(url).password)
    except ValueError:
        has_password = False
    if has_password:
        print(
            f"Note: {flag} put a database password on the command line, where other users "
            f"of this machine and your shell history can see it. Prefer {variable}.",
            file=sys.stderr,
        )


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
    parser.add_argument(
        "--confirm-target",
        metavar="REF",
        help="with --production, for apply and set-api-password: the project ref (or host) "
        "printed as the target",
    )
    args = parser.parse_args()

    load_env_file()
    url = os.environ.get("MIGRATION_DATABASE_URL")
    if not url:
        print("MIGRATION_DATABASE_URL is not set.", file=sys.stderr)
        return 2
    shown = target(
        url, args.production, write=args.command != "status", confirm=args.confirm_target
    )
    print(f"Target database host: {shown}")

    conn = await asyncpg.connect(url, statement_cache_size=0, timeout=20)
    try:
        commands = {"status": status, "apply": apply, "set-api-password": set_api_password}
        return await commands[args.command](conn)
    finally:
        await conn.close()


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
