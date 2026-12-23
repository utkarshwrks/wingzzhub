"""Import the researched company guides and questions, all as drafts.

Usage (from apps/api):
    uv run python -m scripts.import_question_bank --admin-email you@example.com --dry-run
    uv run python -m scripts.import_question_bank --admin-email you@example.com
    uv run python -m scripts.import_question_bank --admin-email you@example.com a.json b.json

With no files it takes every content/question-bank/*.json of the repository.

What it does:

1. Reads and checks every file with the same rules as the admin import route
   (app/core/question_bank.py). Nothing has touched a database yet. If a row
   is refused it stops and says which (file, row number, reason); pass
   --skip-invalid to import the rest anyway.
2. Connects with MIGRATION_DATABASE_URL, the privileged connection that
   scripts.migrate uses, and runs app.import_question_bank as the admin named
   by --admin-email, so the rows are recorded as created by that person and
   the import appears in the audit log under their name.
3. Prints counts. Never the content.

Everything arrives as a draft: students see nothing until a trainer or an
admin approves it in the admin panel. The import is repeatable. Running it
again changes nothing, and a row that was approved, rejected or edited by a
reviewer is never touched.

--dry-run does the whole import inside a transaction, prints what it would
do, and rolls the transaction back. Nothing is written.

Safety: the same check as scripts.migrate. It prints the target's host and
project reference, refuses the project named in PRODUCTION_SUPABASE_REF (and
any target it cannot identify) unless --production is passed, and refuses a
target off this machine while PRODUCTION_SUPABASE_REF is not set. That holds
for a dry run too. A real import with --production must also repeat the
printed project reference: --confirm-target <ref>.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from pathlib import Path
from typing import Any
from uuid import UUID

import asyncpg

from app.core.question_bank import Checked, Problem, check_documents, count_rows
from scripts.migrate import load_env_file, target

REPO_ROOT = Path(__file__).resolve().parents[3]
CONTENT = REPO_ROOT / "content" / "question-bank"

PARTS = ("companies", "rounds", "questions")


class ImportRefusedError(Exception):
    """The import cannot run. The message says why and is safe to print."""


def find_files(arguments: list[str]) -> list[Path]:
    """The files to import: the ones named, or all of content/question-bank."""
    if not arguments:
        return sorted(CONTENT.glob("*.json"))
    found = []
    for argument in arguments:
        path = Path(argument)
        if not path.is_file() and not path.is_absolute() and (REPO_ROOT / path).is_file():
            # Paths may be given from the repository root as well as from apps/api.
            path = REPO_ROOT / path
        found.append(path)
    return found


def read_files(paths: list[Path]) -> tuple[Checked, list[tuple[str, int, int, int]]]:
    """Read and check the files. Returns the rows that passed, with every
    problem, and for each file its name and how many companies, rounds and
    questions it holds."""
    documents: list[tuple[str, Any]] = []
    unreadable: list[Problem] = []
    found: list[tuple[str, int, int, int]] = []
    for path in paths:
        try:
            document = json.loads(path.read_text(encoding="utf-8"))
        except OSError:
            unreadable.append(Problem(path.name, "file", None, "the file could not be read"))
            continue
        except ValueError:
            unreadable.append(Problem(path.name, "file", None, "the file is not valid JSON"))
            continue
        documents.append((path.name, document))
        found.append((path.name, *count_rows(document)))
    checked = check_documents(documents)
    checked.problems[:0] = unreadable
    return checked, found


async def find_admin(conn: asyncpg.Connection[Any], email: str) -> UUID:
    """The active admin the import is attributed to."""
    admin_id: UUID | None = await conn.fetchval(
        "select id from app.profiles "
        "where lower(email) = lower($1) and role = 'admin' and status = 'active'",
        email.strip(),
    )
    if admin_id is None:
        raise ImportRefusedError("--admin-email is not the email of an active admin account.")
    return admin_id


async def run_import(
    conn: asyncpg.Connection[Any], payload: dict[str, Any], admin_id: UUID, *, dry_run: bool
) -> dict[str, Any]:
    """Run app.import_question_bank as the admin and return its report.

    One transaction: the caller is set for this transaction only, exactly as
    the API does for a request. A dry run is rolled back.
    """
    transaction = conn.transaction()
    await transaction.start()
    try:
        await conn.execute("select set_config('app.user_id', $1, true)", str(admin_id))
        raw: str = await conn.fetchval(
            "select app.import_question_bank($1::text::jsonb)::text", json.dumps(payload)
        )
        result: dict[str, Any] = json.loads(raw)
        if not dry_run:
            await conn.execute(
                "insert into app.audit_log (actor_id, actor_role, action, details) "
                "values ($1, 'admin', 'question_bank.imported', $2::text::jsonb)",
                admin_id,
                json.dumps({"via": "command line", **{part: result[part] for part in PARTS}}),
            )
    except BaseException:
        await transaction.rollback()
        raise
    if dry_run:
        await transaction.rollback()
    else:
        await transaction.commit()
    return result


def skipped_rows(result: dict[str, Any]) -> int:
    return sum(int(result[part]["skipped"]) for part in PARTS)


def print_found(found: list[tuple[str, int, int, int]]) -> None:
    for name, companies, rounds, questions in found:
        print(f"  {name}: {companies} companies, {rounds} rounds, {questions} questions")


def print_result(result: dict[str, Any], *, dry_run: bool) -> None:
    print("Would be done (dry run, nothing written):" if dry_run else "Done:")
    for part in PARTS:
        counts = result[part]
        line = ", ".join(f"{key} {counts[key]}" for key in sorted(counts))
        print(f"  {part}: {line}")
    for problem in result["problems"]:
        # The database's reference for a question starts with its number in
        # the import; the words after it are the question, so they stay out.
        ref = str(problem.get("ref", ""))
        if problem.get("type") == "question":
            ref = ref.split(" ", 1)[0]
        print(f"  skipped {problem.get('type')} {ref}: {problem.get('reason')}")


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("files", nargs="*", help="JSON files (default: content/question-bank)")
    parser.add_argument(
        "--admin-email",
        required=True,
        help="email of the active admin the import is attributed to",
    )
    parser.add_argument("--dry-run", action="store_true", help="report only; write nothing")
    parser.add_argument(
        "--skip-invalid",
        action="store_true",
        help="import the rows that pass even when some are refused",
    )
    parser.add_argument("--production", action="store_true")
    parser.add_argument(
        "--confirm-target",
        metavar="REF",
        help="with --production and no --dry-run: the project ref (or host) printed as the target",
    )
    return parser.parse_args(argv)


async def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)

    paths = find_files(args.files)
    if not paths:
        print("No files to import.", file=sys.stderr)
        return 2
    checked, found = read_files(paths)
    print(f"Checked {len(paths)} files:")
    print_found(found)
    for problem in checked.problems:
        print(f"  refused  {problem}")
    if checked.problems and not args.skip_invalid:
        print(
            f"{len(checked.problems)} rows refused. Nothing was imported. "
            "Fix the files, or pass --skip-invalid to import the rest.",
            file=sys.stderr,
        )
        return 1

    load_env_file()
    url = os.environ.get("MIGRATION_DATABASE_URL")
    if not url:
        print("MIGRATION_DATABASE_URL is not set.", file=sys.stderr)
        return 2
    shown = target(url, args.production, write=not args.dry_run, confirm=args.confirm_target)
    print(f"Target database host: {shown}")

    conn = await asyncpg.connect(url, statement_cache_size=0, timeout=20)
    try:
        admin_id = await find_admin(conn, args.admin_email)
        result = await run_import(conn, checked.payload(), admin_id, dry_run=args.dry_run)
    except ImportRefusedError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    finally:
        await conn.close()
    print_result(result, dry_run=args.dry_run)
    return 1 if skipped_rows(result) or checked.problems else 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
