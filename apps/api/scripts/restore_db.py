"""Restore a backup made by scripts.backup_db into a fresh database.

Usage (from apps/api):
    uv run python -m scripts.restore_db --from backups/2026/12/23/<name>.wzbak --verify-only
    export RESTORE_TARGET_DATABASE_URL=<database url>     # keeps the password out of `ps`
    uv run python -m scripts.restore_db --from <object key or local file> \
        --confirm-target <project ref printed by the first attempt>

--target <database url> still works, but a URL on the command line shows its
password to other users of the machine and lands in the shell history.

The target must be a new database that has had the migrations applied
(`scripts.migrate apply`) and nothing else: only the tables the migrations
fill themselves (courses, modules, settings and the like) may hold rows, and
there must be no sign-in accounts. Anything else is refused; this script never
merges into a database that is in use.

What it does, in order:

1. Prints the target's host and project reference and checks them (see
   scripts.migrate.check_target): the project named in PRODUCTION_SUPABASE_REF,
   or one that cannot be identified, is refused unless --production; a target
   off this machine is refused while PRODUCTION_SUPABASE_REF is not set, and
   always needs --confirm-target <the printed project ref, or the host>.
2. Decrypts the whole file and checks it against its manifest (every
   encrypted chunk, every table checksum) before the database is touched.
3. Compares the migration version and the table layout of the backup with
   the target. A difference is refused unless --force-version.
4. In ONE transaction: empties the tables the migrations filled, loads every
   table, sets any sequences, then re-reads every table and compares row
   counts and checksums with the manifest, and checks every foreign key. If
   anything differs the transaction is rolled back and the target is as it
   was.

Triggers and row-level security. The restore connects as the owner of the
tables (the user scripts.migrate uses), for whom row-level security does not
apply; `row_security = off` makes that an error instead of a silent filter if
it is ever not true. The rows are loaded with
`session_replication_role = replica` for the length of the transaction, the
standard Postgres switch for loading a dump: the guard, stamp and
"updated_at" triggers do not fire, so every row arrives exactly as it was
saved, and foreign keys are not checked row by row (the tables reference each
other in a circle). Nothing is dropped or disabled permanently, and the
foreign keys are checked in full before the transaction commits.

--verify-only stops after step 2 and needs no database: use it to rehearse.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import shutil
import sys
import tempfile
from collections.abc import AsyncIterator, Iterator, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import asyncpg

from app.core.backup import (
    FRAME_DATA,
    FRAME_END,
    FRAME_TABLE,
    BackupError,
    BackupStore,
    S3BackupStore,
    TableSummary,
    VerifiedBackup,
    parse_key,
    read_frames,
    verify_file,
)
from scripts.backup_db import (
    APP_SCHEMA,
    AUTH_SCHEMA,
    SNAPSHOT_SETTINGS,
    TableSpec,
    export_table,
    list_tables,
    migration_versions,
    quote_ident,
    schema_fingerprint,
    table_sql,
)
from scripts.migrate import load_env_file, note_url_on_command_line, target

TARGET_VARIABLE = "RESTORE_TARGET_DATABASE_URL"

# Tables the migrations fill themselves. A fresh target has rows in these;
# the restore replaces them with the rows of the backup.
SEEDED_TABLES = frozenset(
    {
        "courses",
        "course_modules",
        "extempore_topics",
        "feature_access",
        "feature_access_courses",
        "job_sources",
        "settings",
        "upload_rules",
    }
)


@dataclass
class RestoreReport:
    migration_version: str | None
    created_at: str
    tables: list[TableSummary] = field(default_factory=list)
    skipped: list[str] = field(default_factory=list)
    foreign_keys_checked: int = 0
    sequences_set: int = 0
    accounts_without_profile: int = 0

    @property
    def rows(self) -> int:
        return sum(t.rows for t in self.tables)


async def _check_target(
    conn: asyncpg.Connection[Any],
    backup: VerifiedBackup,
    *,
    force_version: bool,
    keep_existing_auth: bool,
) -> dict[str, TableSpec]:
    """Refuse a target that is not a fresh, migrated database of the same version."""
    specs = {t.qualified: t for t in await list_tables(conn, APP_SCHEMA)}
    if not specs:
        raise BackupError(
            "The target has no schema `app`. Apply the migrations first: "
            "uv run python -m scripts.migrate apply"
        )
    versions = await migration_versions(conn)
    target_version = versions[-1] if versions else None
    if target_version != backup.migration_version and not force_version:
        raise BackupError(
            f"The backup is at migration {backup.migration_version or 'not recorded'}, the "
            f"target at {target_version or 'not recorded'}. Bring the target to the same "
            "migration, or pass --force-version if you know the tables match."
        )
    app_in_backup = {t.qualified for t in backup.tables if t.schema == APP_SCHEMA}
    if app_in_backup != set(specs) or (
        backup.manifest.get("schema_fingerprint") != schema_fingerprint(list(specs.values()))
        and not force_version
    ):
        raise BackupError(
            "The tables of the target are not the tables of the backup. Apply the same "
            "migrations as the backed-up database had."
        )

    in_use: list[str] = []
    for spec in specs.values():
        if spec.name in SEEDED_TABLES or (keep_existing_auth and spec.name == "profiles"):
            continue
        if await conn.fetchval(
            f"select exists (select 1 from {table_sql(spec.schema, spec.name)})"
        ):
            in_use.append(spec.qualified)
    auth_in_backup = [t for t in backup.tables if t.schema == AUTH_SCHEMA]
    if auth_in_backup and not keep_existing_auth:
        for spec in await list_tables(conn, AUTH_SCHEMA, tuple(t.name for t in auth_in_backup)):
            specs[spec.qualified] = spec
            if await conn.fetchval(
                f"select exists (select 1 from {table_sql(spec.schema, spec.name)})"
            ):
                in_use.append(spec.qualified)
    if in_use:
        raise BackupError(
            "The target is not empty; nothing was changed. Tables holding rows: "
            + ", ".join(sorted(in_use))
            + ". Restore into a new database with the migrations applied."
            + (
                ""
                if keep_existing_auth
                else " If the sign-in accounts of this project are intact and must stay, "
                "pass --keep-existing-auth."
            )
        )
    return specs


def _columns_for(table: TableSummary, spec: TableSpec | None) -> None:
    if spec is None:
        raise BackupError(f"The target has no table {table.qualified}.")
    missing = [c for c in table.columns if c not in spec.columns]
    if missing:
        raise BackupError(
            f"The target's {table.qualified} lacks columns the backup has: "
            + ", ".join(sorted(missing))
        )


async def _load(
    conn: asyncpg.Connection[Any], path: Path, key: bytes, skip_schemas: frozenset[str]
) -> None:
    frames: Iterator[tuple[bytes, bytes]] = read_frames(path, key)

    async def rows() -> AsyncIterator[bytes]:
        for kind, payload in frames:
            if kind == FRAME_END:
                return
            if kind == FRAME_DATA:
                yield payload

    for kind, payload in frames:
        if kind != FRAME_TABLE:
            continue
        meta = json.loads(payload)
        if meta["schema"] in skip_schemas:
            async for _ in rows():
                pass
            continue
        await conn.copy_to_table(
            meta["name"],
            schema_name=meta["schema"],
            columns=list(meta["columns"]),
            source=rows(),
            format="csv",
        )


async def _set_sequences(conn: asyncpg.Connection[Any]) -> int:
    """Move every sequence owned by an app column past the highest value loaded."""
    owned = await conn.fetch(
        """
        select s.oid::regclass::text as sequence, n.nspname::text as schema,
               t.relname::text as "table", a.attname::text as "column"
        from pg_class s
        join pg_depend d on d.objid = s.oid and d.classid = 'pg_class'::regclass
          and d.refclassid = 'pg_class'::regclass and d.deptype in ('a', 'i')
        join pg_class t on t.oid = d.refobjid
        join pg_namespace n on n.oid = t.relnamespace
        join pg_attribute a on a.attrelid = t.oid and a.attnum = d.refobjsubid
        where s.relkind = 'S' and n.nspname = $1
        """,
        APP_SCHEMA,
    )
    for row in owned:
        column = quote_ident(row["column"])
        await conn.execute(
            f"select setval($1::regclass, coalesce(max({column}), 1), max({column}) is not null) "
            f"from {table_sql(row['schema'], row['table'])}",
            row["sequence"],
        )
    return len(owned)


async def _check_foreign_keys(conn: asyncpg.Connection[Any]) -> int:
    """Every foreign key of schema app, checked in full. Returns how many."""
    constraints = await conn.fetch(
        """
        select con.conname::text as name,
          con.conrelid::regclass::text as child, con.confrelid::regclass::text as parent,
          array(
            select quote_ident(a.attname) from unnest(con.conkey) with ordinality as k (n, o)
            join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.n order by k.o
          ) as child_columns,
          array(
            select quote_ident(a.attname) from unnest(con.confkey) with ordinality as k (n, o)
            join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.n order by k.o
          ) as parent_columns
        from pg_constraint con
        join pg_namespace n on n.oid = con.connamespace
        where con.contype = 'f' and n.nspname = $1
        """,
        APP_SCHEMA,
    )
    for con in constraints:
        pairs = list(zip(con["child_columns"], con["parent_columns"], strict=True))
        orphans = await conn.fetchval(
            f"select count(*) from {con['child']} c where "
            + " and ".join(f"c.{child} is not null" for child, _ in pairs)
            + f" and not exists (select 1 from {con['parent']} p where "
            + " and ".join(f"p.{parent} = c.{child}" for child, parent in pairs)
            + ")"
        )
        if orphans:
            hint = (
                " The backup holds no sign-in accounts: restore into the project that still "
                "has them (--keep-existing-auth), or recreate the accounts first."
                if con["parent"] == "auth.users"
                else ""
            )
            raise BackupError(
                f"{orphans} rows of {con['child']} point at rows of {con['parent']} that do "
                f"not exist ({con['name']}). Nothing was restored.{hint}"
            )
    return len(constraints)


async def restore_into(
    conn: asyncpg.Connection[Any],
    path: Path,
    key: bytes,
    *,
    force_version: bool = False,
    keep_existing_auth: bool = False,
) -> RestoreReport:
    """Verify the file, then load it into the target in one transaction."""
    backup = verify_file(path, key)
    report = RestoreReport(
        migration_version=backup.migration_version,
        created_at=str(backup.manifest.get("created_at", "")),
    )
    skip = frozenset({AUTH_SCHEMA}) if keep_existing_auth else frozenset()
    async with conn.transaction():
        try:
            await conn.execute("set local session_replication_role = replica")
        except asyncpg.InsufficientPrivilegeError:
            raise BackupError(
                "This database user may not load a dump (session_replication_role). "
                "Connect as the owner of the tables, the user scripts.migrate uses."
            ) from None
        for statement in SNAPSHOT_SETTINGS:
            await conn.execute(statement)
        specs = await _check_target(
            conn, backup, force_version=force_version, keep_existing_auth=keep_existing_auth
        )
        to_load = [t for t in backup.tables if t.schema not in skip]
        for table in to_load:
            _columns_for(table, specs.get(table.qualified))
        report.skipped = [t.qualified for t in backup.tables if t.schema in skip]

        app_tables = [s for s in specs.values() if s.schema == APP_SCHEMA]
        await conn.execute(
            "truncate table " + ", ".join(table_sql(s.schema, s.name) for s in app_tables)
        )
        await _load(conn, path, key, skip)
        report.sequences_set = await _set_sequences(conn)

        for table in to_load:
            digest = hashlib.sha256()
            rows = await export_table(
                conn, specs[table.qualified], digest.update, columns=table.columns
            )
            if rows != table.rows or digest.hexdigest() != table.sha256:
                raise BackupError(
                    f"{table.qualified} does not match the backup after loading "
                    f"({rows} rows, expected {table.rows}). Nothing was restored."
                )
            report.tables.append(table)
        report.foreign_keys_checked = await _check_foreign_keys(conn)
        report.accounts_without_profile = int(
            await conn.fetchval(
                "select count(*) from auth.users u "
                "where not exists (select 1 from app.profiles p where p.id = u.id)"
            )
        )
    return report


def print_verified(backup: VerifiedBackup) -> None:
    print(f"Backup taken: {backup.manifest.get('created_at')}")
    print(f"Migration version: {backup.migration_version or 'not recorded'}")
    print(f"Sign-in accounts included: {'yes' if backup.manifest.get('includes_auth') else 'NO'}")
    for table in backup.tables:
        print(f"  {table.qualified}: {table.rows} rows")
    print(f"The file decrypts and all {len(backup.tables)} table checksums match.")


def print_report(report: RestoreReport) -> None:
    print(f"Restored the backup taken {report.created_at} (migration {report.migration_version}).")
    for table in report.tables:
        print(f"  {table.qualified}: {table.rows} rows, checksum matches")
    for name in report.skipped:
        print(f"  {name}: left as it is in the target")
    print(
        f"{len(report.tables)} tables, {report.rows} rows. Row counts and checksums match the "
        f"manifest; {report.foreign_keys_checked} foreign keys hold; "
        f"{report.sequences_set} sequences set."
    )
    if report.accounts_without_profile:
        print(
            f"Note: {report.accounts_without_profile} sign-in accounts have no profile "
            "(created after the backup was taken)."
        )


def fetch_backup(source: str, env: Mapping[str, str], workdir: Path) -> Path:
    """The backup as a local file: `source` itself, or downloaded from the bucket."""
    local = Path(source)
    if local.is_file():
        return local
    store: BackupStore = S3BackupStore.from_env(env)
    path = workdir / "download.wzbak"
    store.get_file(source, path)
    return path


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("--from", dest="source", required=True, help="object key or local file")
    parser.add_argument(
        "--target",
        help=f"database URL of the fresh database to restore into; prefer {TARGET_VARIABLE} in "
        "the environment, which keeps the password off the command line",
    )
    parser.add_argument(
        "--confirm-target",
        metavar="REF",
        help="needed unless the target is on this machine: the project ref (or the host, when "
        "there is none) printed as the target",
    )
    parser.add_argument("--verify-only", action="store_true", help="check the file; no database")
    parser.add_argument(
        "--force-version",
        action="store_true",
        help="restore although the migration version of backup and target differ",
    )
    parser.add_argument(
        "--keep-existing-auth",
        action="store_true",
        help="the target already holds the sign-in accounts: leave them, restore the rest",
    )
    parser.add_argument("--production", action="store_true")
    return parser.parse_args(argv)


async def main(argv: list[str] | None = None, env: Mapping[str, str] | None = None) -> int:
    args = parse_args(argv)
    if env is None:
        load_env_file()
        env = os.environ
    target_url = args.target or env.get(TARGET_VARIABLE, "").strip()
    if not args.verify_only and not target_url:
        print(
            f"Set {TARGET_VARIABLE} (or give --target <database url>), or use --verify-only.",
            file=sys.stderr,
        )
        return 2
    if args.target and not args.verify_only:
        note_url_on_command_line("--target", TARGET_VARIABLE, args.target)
    workdir = Path(tempfile.mkdtemp(prefix="wingz-restore-"))
    try:
        key = parse_key(env.get("BACKUP_ENCRYPTION_KEY"))
        if not args.verify_only:
            # Before anything is downloaded or decrypted.
            shown = target(
                target_url,
                args.production,
                write=True,
                confirm=args.confirm_target,
                confirm_always=True,
            )
            print(f"Target database host: {shown}")
        path = await asyncio.to_thread(fetch_backup, args.source, env, workdir)
        if args.verify_only:
            print_verified(verify_file(path, key))
            return 0
        conn = await asyncpg.connect(target_url, statement_cache_size=0, timeout=20)
        try:
            report = await restore_into(
                conn,
                path,
                key,
                force_version=args.force_version,
                keep_existing_auth=args.keep_existing_auth,
            )
        finally:
            await conn.close()
    except BackupError as exc:
        print(f"Restore refused: {exc}", file=sys.stderr)
        return 1
    except (asyncpg.PostgresError, OSError) as exc:
        # A database message can quote a row; name the kind of error only.
        print(
            f"Restore failed and was rolled back: {type(exc).__name__}.",
            file=sys.stderr,
        )
        return 1
    finally:
        shutil.rmtree(workdir, ignore_errors=True)
    print_report(report)
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
