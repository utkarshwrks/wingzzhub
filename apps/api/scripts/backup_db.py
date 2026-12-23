"""Back up the database to the private bucket, encrypted.

Usage (from apps/api):
    uv run python -m scripts.backup_db                  # dump, encrypt, upload, verify, prune
    uv run python -m scripts.backup_db --no-upload --out /path/to/file.wzbak
    uv run python -m scripts.backup_db --generate-key   # print a new BACKUP_ENCRYPTION_KEY

What it does:

1. Opens one REPEATABLE READ, READ ONLY transaction, so every table is read
   as of the same instant and nothing can be written by mistake. Row-level
   security is switched off for the transaction with `row_security = off`:
   if the connecting role is not allowed to see every row the dump fails
   instead of quietly leaving rows out.
2. Copies every table of schema `app` (and, when the role can read them, the
   Supabase Auth tables that hold the logins) as CSV into one file, with a
   manifest of row counts and SHA-256 checksums and the migration version.
3. The file is gzip-compressed and encrypted with BACKUP_ENCRYPTION_KEY
   (AES-256-GCM in chunks; see app/core/backup.py) before it leaves this
   process. Nothing unencrypted is written to disk.
4. Uploads it as backups/YYYY/MM/DD/<time>-<migration>-<random>.wzbak, reads
   it back from the bucket and compares size and SHA-256.
5. Deletes old backups: the newest of each day is kept for 14 days, of each
   week for 8 weeks, of each month for 6 months, and the 3 newest always.
   Only objects under backups/ that carry a backup name are ever deleted,
   and none at all when the bucket holds anything unexpected (a name that is
   not a backup name, a date in the future, too many backups in one day, a
   kept backup that does not decrypt). The run then ends with exit code 3:
   the new backup is safe, the old ones are untouched, a person must look.

It prints totals only: how many tables, rows and bytes. With --verbose (for
use on your own machine, not in a public workflow log) also the database
host, the rows of each table and the names of deleted backups. Never a row,
a key or a connection string.

Environment: BACKUP_DATABASE_URL (or MIGRATION_DATABASE_URL), a connection
that owns the tables, e.g. the Supabase "postgres" user over the session
pooler; BACKUP_ENCRYPTION_KEY; R2_ACCOUNT_ID, R2_ACCESS_KEY_ID,
R2_SECRET_ACCESS_KEY, BACKUP_R2_BUCKET (a bucket for backups only; there is
no fallback to R2_BUCKET); optional R2_ENDPOINT_URL, BACKUP_KEEP_DAILY_DAYS,
BACKUP_KEEP_WEEKLY_WEEKS, BACKUP_KEEP_MONTHLY_MONTHS, BACKUP_KEEP_RECENT,
BACKUP_MAX_PER_DAY.
"""

from __future__ import annotations

import argparse
import asyncio
import datetime as dt
import hashlib
import os
import shutil
import sys
import tempfile
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlsplit

import asyncpg

from app.core.backup import (
    BackupError,
    BackupStore,
    BackupWriter,
    RetentionPlan,
    RetentionPolicy,
    S3BackupStore,
    apply_retention,
    backup_key,
    generate_key,
    parse_key,
    sha256_of_file,
    verify_file,
)
from scripts.migrate import load_env_file

APP_SCHEMA = "app"
AUTH_SCHEMA = "auth"
# What Supabase Auth needs to let people sign in again: the accounts (with
# their password hashes) and how each account signs in.
AUTH_TABLES = ("users", "identities")

AuthMode = Literal["auto", "include", "skip"]

# The backup was made and verified, but old backups were not pruned because
# the bucket holds something unexpected.
EXIT_NOT_PRUNED = 3

# The same text for the same value on every server: checksums of a table are
# compared between the database that was backed up and the one restored into.
SNAPSHOT_SETTINGS = (
    "set local row_security = off",
    "set local timezone = 'UTC'",
    "set local datestyle = 'ISO, YMD'",
    "set local intervalstyle = 'postgres'",
    "set local extra_float_digits = 1",
    "set local bytea_output = 'hex'",
)


@dataclass(frozen=True)
class TableSpec:
    schema: str
    name: str
    columns: list[str]
    types: list[str]
    key: list[str]

    @property
    def qualified(self) -> str:
        return f"{self.schema}.{self.name}"


def quote_ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def table_sql(schema: str, name: str) -> str:
    return f"{quote_ident(schema)}.{quote_ident(name)}"


def copy_query(spec: TableSpec, columns: list[str] | None = None) -> str:
    """Every row of the table in one fixed order (its primary key, compared
    byte by byte so the order does not depend on the database's collation)."""
    chosen = columns if columns is not None else spec.columns
    order = spec.key or spec.columns
    return (
        f"select {', '.join(quote_ident(c) for c in chosen)} "
        f"from {table_sql(spec.schema, spec.name)} "
        f"order by {', '.join(f'({quote_ident(c)})::text collate "C"' for c in order)}"
    )


async def list_tables(
    conn: asyncpg.Connection[Any], schema: str, only: tuple[str, ...] | None = None
) -> list[TableSpec]:
    """The ordinary tables of a schema with their stored (not generated) columns."""
    rows = await conn.fetch(
        """
        select c.relname::text as name,
          array(
            select a.attname::text from pg_attribute a
            where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
              and a.attgenerated = ''
            order by a.attnum
          ) as columns,
          array(
            select format_type(a.atttypid, a.atttypmod) from pg_attribute a
            where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
              and a.attgenerated = ''
            order by a.attnum
          ) as types,
          array(
            select a.attname::text
            from pg_index i
            cross join lateral unnest(i.indkey::int2[]) with ordinality as k (attnum, position)
            join pg_attribute a on a.attrelid = c.oid and a.attnum = k.attnum
            where i.indrelid = c.oid and i.indisprimary
            order by k.position
          ) as key
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = $1 and c.relkind = 'r'
        order by c.relname
        """,
        schema,
    )
    return [
        TableSpec(schema, r["name"], list(r["columns"]), list(r["types"]), list(r["key"]))
        for r in rows
        if only is None or r["name"] in only
    ]


def schema_fingerprint(tables: list[TableSpec]) -> str:
    """One hash of the app tables, their columns and types."""
    digest = hashlib.sha256()
    for spec in sorted(tables, key=lambda t: t.qualified):
        digest.update(spec.qualified.encode())
        for column, kind in zip(spec.columns, spec.types, strict=True):
            digest.update(f"|{column}:{kind}".encode())
        digest.update(b"\n")
    return digest.hexdigest()


async def migration_versions(conn: asyncpg.Connection[Any]) -> list[str]:
    """Versions recorded by scripts.migrate (or the Supabase CLI), oldest first."""
    if await conn.fetchval("select to_regclass('supabase_migrations.schema_migrations')") is None:
        return []
    rows = await conn.fetch(
        "select version from supabase_migrations.schema_migrations order by version"
    )
    return [str(r["version"]) for r in rows]


async def readable_auth_tables(conn: asyncpg.Connection[Any]) -> list[TableSpec]:
    """The Supabase Auth tables this role may read, if there are any."""
    usable = await conn.fetchval(
        "select exists (select 1 from pg_namespace where nspname = $1) "
        "and has_schema_privilege($1, 'usage')",
        AUTH_SCHEMA,
    )
    if not usable:
        return []
    found = {t.name: t for t in await list_tables(conn, AUTH_SCHEMA, AUTH_TABLES)}
    readable: list[TableSpec] = []
    for name in AUTH_TABLES:
        spec = found.get(name)
        if spec is not None and await conn.fetchval(
            "select has_table_privilege($1, 'select')", table_sql(AUTH_SCHEMA, name)
        ):
            readable.append(spec)
    # identities without users would restore nothing useful.
    return readable if readable and readable[0].name == "users" else []


async def export_table(
    conn: asyncpg.Connection[Any],
    spec: TableSpec,
    sink: Callable[[bytes], None],
    columns: list[str] | None = None,
) -> int:
    """COPY the table out as CSV into `sink`. Returns the number of rows."""

    async def receive(chunk: bytes) -> None:
        sink(chunk)

    status = await conn.copy_from_query(copy_query(spec, columns), output=receive, format="csv")
    return int(status.split()[-1])


async def dump_database(
    conn: asyncpg.Connection[Any],
    writer: BackupWriter,
    *,
    now: dt.datetime,
    auth: AuthMode = "auto",
) -> None:
    """Write every table into `writer` from one consistent, read-only snapshot."""
    async with conn.transaction(isolation="repeatable_read", readonly=True):
        for statement in SNAPSHOT_SETTINGS:
            await conn.execute(statement)
        app_tables = await list_tables(conn, APP_SCHEMA)
        if not app_tables:
            raise BackupError("This database has no schema `app`: nothing to back up.")
        auth_tables = [] if auth == "skip" else await readable_auth_tables(conn)
        if auth == "include" and not auth_tables:
            raise BackupError("--auth include was asked for, but auth.users cannot be read.")
        versions = await migration_versions(conn)
        writer.header(
            {
                "created_at": now.astimezone(dt.UTC).isoformat(timespec="seconds"),
                "server_version": str(await conn.fetchval("show server_version")),
                "migration_version": versions[-1] if versions else None,
                "migrations": versions,
                "schema_fingerprint": schema_fingerprint(app_tables),
                "includes_auth": bool(auth_tables),
            }
        )
        for spec in [*auth_tables, *app_tables]:
            writer.begin_table(spec.schema, spec.name, spec.columns)
            rows = await export_table(conn, spec, writer.data)
            writer.end_table(rows)


@dataclass
class BackupResult:
    key: str | None
    path: Path | None
    size: int
    sha256: str
    manifest: dict[str, Any]
    retention: RetentionPlan | None


def upload_and_verify(store: BackupStore, key: str, path: Path, size: int, sha256: str) -> None:
    """Upload, then prove the bucket holds exactly the bytes that were written."""
    if store.size(key) is not None:
        raise BackupError("A backup with this name already exists; nothing was overwritten.")
    store.put_file(key, path, sha256)
    stored = store.size(key)
    if stored != size:
        raise BackupError("The upload did not verify: the stored size differs. Old backups kept.")
    check = path.with_suffix(".check")
    try:
        store.get_file(key, check)
        if sha256_of_file(check) != sha256:
            raise BackupError(
                "The upload did not verify: the stored content differs. Old backups kept."
            )
    finally:
        check.unlink(missing_ok=True)


def stored_backup_checker(store: BackupStore, key: bytes, workdir: Path) -> Callable[[str], bool]:
    """Says whether an object in the bucket is a complete backup made with our key."""

    def check(object_key: str) -> bool:
        path = workdir / "kept.check"
        try:
            store.get_file(object_key, path)
            verify_file(path, key)
        except BackupError:
            return False
        finally:
            path.unlink(missing_ok=True)
        return True

    return check


async def run_backup(
    database_url: str,
    key: bytes,
    store: BackupStore | None,
    *,
    now: dt.datetime | None = None,
    policy: RetentionPolicy | None = None,
    auth: AuthMode = "auto",
    out: Path | None = None,
    prune: bool = True,
) -> BackupResult:
    """Dump, encrypt, and (with a store) upload, verify and prune.

    With `out` the encrypted file is also kept at that path. Old backups are
    pruned only after the new one has been verified in the bucket.
    """
    moment = now or dt.datetime.now(dt.UTC)
    workdir = Path(tempfile.mkdtemp(prefix="wingz-backup-"))
    path = workdir / "backup.wzbak"
    writer = BackupWriter(path, key)
    try:
        conn = await asyncpg.connect(database_url, statement_cache_size=0, timeout=20)
        try:
            await dump_database(conn, writer, now=moment, auth=auth)
        except BaseException:
            writer.abort()
            raise
        finally:
            await conn.close()
        manifest, size, sha256 = writer.finish()

        object_key: str | None = None
        plan: RetentionPlan | None = None
        if store is not None:
            object_key = backup_key(moment, manifest.get("migration_version"))
            await asyncio.to_thread(upload_and_verify, store, object_key, path, size, sha256)
            if prune:
                plan = await asyncio.to_thread(
                    apply_retention,
                    store,
                    moment,
                    policy or RetentionPolicy(),
                    [object_key],
                    stored_backup_checker(store, key, workdir),
                )
        kept: Path | None = None
        if out is not None:
            out.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, out)
            kept = out
        return BackupResult(object_key, kept, size, sha256, manifest, plan)
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def print_result(result: BackupResult, *, verbose: bool = False) -> None:
    """Totals only, so the log of a public repository says nothing about the
    academy's size table by table. `verbose` adds the detail."""
    manifest = result.manifest
    print(f"Migration version: {manifest.get('migration_version') or 'not recorded'}")
    print(f"Sign-in accounts included: {'yes' if manifest.get('includes_auth') else 'NO'}")
    if verbose:
        for table in manifest["tables"]:
            print(f"  {table['schema']}.{table['name']}: {table['rows']} rows")
    rows = sum(int(t["rows"]) for t in manifest["tables"])
    print(f"{len(manifest['tables'])} tables, {rows} rows, {result.size} bytes encrypted.")
    print(f"SHA-256 of the file: {result.sha256}")
    if result.key:
        print(f"Uploaded and verified: {result.key}")
    if result.path:
        print(f"Local copy: {result.path}")
    if result.retention is not None:
        plan = result.retention
        if plan.problems:
            print(
                "Retention: NOTHING was deleted, because the bucket holds something "
                "this script did not put there:"
            )
            for problem in plan.problems:
                print(f"  {problem}.")
            print(
                "  Look at the bucket (run again with --verbose on your own machine to "
                "see which objects), remove what does not belong, and run again."
            )
            if verbose:
                for key in plan.suspects:
                    print(f"  unexpected: {key!r}")
            return
        print(f"Retention: {len(plan.keep)} backups kept, {len(plan.delete)} deleted.")
        if verbose:
            for key in plan.delete:
                print(f"  deleted {key}")


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("--generate-key", action="store_true", help="print a new key and stop")
    parser.add_argument("--out", type=Path, help="also keep the encrypted file at this path")
    parser.add_argument("--no-upload", action="store_true", help="do not upload (needs --out)")
    parser.add_argument("--no-prune", action="store_true", help="do not delete old backups")
    parser.add_argument(
        "--verbose",
        action="store_true",
        help="also print the database host, the rows of each table and the names of "
        "deleted backups (for your own machine, not a public workflow log)",
    )
    parser.add_argument(
        "--auth",
        choices=["auto", "include", "skip"],
        default="auto",
        help="sign-in accounts (auth.users): include when readable (default), require, or skip",
    )
    return parser.parse_args(argv)


async def main(argv: list[str] | None = None, env: Mapping[str, str] | None = None) -> int:  # noqa: PLR0911 - one exit code per refusal
    args = parse_args(argv)
    if args.generate_key:
        print(generate_key())
        return 0
    if env is None:
        load_env_file()
        env = os.environ
    if args.no_upload and args.out is None:
        print("--no-upload needs --out, or the backup would go nowhere.", file=sys.stderr)
        return 2
    url = env.get("BACKUP_DATABASE_URL") or env.get("MIGRATION_DATABASE_URL")
    if not url:
        print("BACKUP_DATABASE_URL (or MIGRATION_DATABASE_URL) is not set.", file=sys.stderr)
        return 2
    try:
        key = parse_key(env.get("BACKUP_ENCRYPTION_KEY"))
        store = None if args.no_upload else S3BackupStore.from_env(env)
        policy = RetentionPolicy.from_env(env)
        if args.verbose:
            print(f"Backing up the database at host: {urlsplit(url).hostname or 'local socket'}")
        result = await run_backup(
            url, key, store, policy=policy, auth=args.auth, out=args.out, prune=not args.no_prune
        )
    except BackupError as exc:
        print(f"Backup failed: {exc}", file=sys.stderr)
        return 1
    except asyncpg.InsufficientPrivilegeError:
        print(
            "Backup failed: this database user may not read every row. Connect as the "
            "owner of the tables (the user scripts.migrate uses).",
            file=sys.stderr,
        )
        return 1
    except (asyncpg.PostgresError, OSError) as exc:
        # The message of a connection error can quote the address; name the kind only.
        print(f"Backup failed: {type(exc).__name__}.", file=sys.stderr)
        return 1
    print_result(result, verbose=args.verbose)
    if result.retention is not None and result.retention.problems:
        print(
            "The new backup is safe, but old backups were not pruned. See above.",
            file=sys.stderr,
        )
        return EXIT_NOT_PRUNED
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
