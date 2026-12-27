"""Jobs and career profiles in the database: security settings, grants and helper rules.

The policies and the sync, matching and profile functions are exercised row by
row in tests/test_jobs_sync.py, tests/test_opportunities.py and
tests/test_staff_opportunities.py. This file covers what is true of the tables
and functions as a whole.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Any
from uuid import uuid4

import asyncpg
import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI

from tests.conftest import AsApi, World
from tests.helpers_ai import make_student
from tests.helpers_content import restore_features  # noqa: F401
from tests.helpers_jobs import Desk, ScriptedSource, desk, listing, save_profile
from tests.sql.test_phase3_database import sqlstate

TABLES = (
    "job_sources", "job_sync_runs", "jobs",
    "career_profiles", "career_extractions", "job_matches", "job_explanations",
)  # fmt: skip


@pytest_asyncio.fixture
async def room(
    app: FastAPI,
    admin_db: asyncpg.Pool[Any],
    world: World,
    restore_features: None,  # noqa: F811
) -> AsyncIterator[Desk]:
    async with desk(app, admin_db, world) as made:
        yield made


async def test_tables_have_row_level_security_and_least_privilege_grants(
    admin_db: asyncpg.Pool[Any],
) -> None:
    for table in TABLES:
        assert await admin_db.fetchval(
            "select relrowsecurity from pg_class where oid = ('app.' || $1)::regclass", table
        ), table
    grants = {
        (r["table_name"], r["privilege_type"])
        for r in await admin_db.fetch(
            "select table_name, privilege_type from information_schema.role_table_grants "
            "where grantee = 'wingz_api' and table_schema = 'app' and table_name = any($1::text[])",
            list(TABLES),
        )
    }
    # Whole-table rights. Writes to jobs are by column (below); career_extractions
    # is readable by column so that the resume text never is.
    assert grants == {
        ("job_sources", "SELECT"), ("job_sync_runs", "SELECT"),
        ("jobs", "SELECT"), ("jobs", "DELETE"),
        ("career_profiles", "SELECT"), ("job_matches", "SELECT"), ("job_explanations", "SELECT"),
    }  # fmt: skip
    columns: dict[tuple[str, str], set[str]] = {}
    for r in await admin_db.fetch(
        "select table_name, privilege_type, column_name from information_schema.column_privileges "
        "where grantee = 'wingz_api' and table_schema = 'app' "
        "and table_name in ('jobs', 'career_extractions') and privilege_type <> 'SELECT' "
        "or (grantee = 'wingz_api' and table_schema = 'app' and table_name = 'career_extractions')"
    ):
        columns.setdefault((r["table_name"], r["privilege_type"]), set()).add(r["column_name"])
    assert "resume_text" not in columns[("career_extractions", "SELECT")]
    assert set(columns) == {
        ("career_extractions", "SELECT"), ("jobs", "INSERT"), ("jobs", "UPDATE"),
    }  # fmt: skip
    for forbidden in ("is_hidden", "duplicate_of", "dedupe_key", "external_id", "last_seen_at"):
        assert forbidden not in columns[("jobs", "UPDATE")], forbidden
    assert "source" not in columns[("jobs", "UPDATE")]

    # No policy lets a student read a listing table, and none lets anyone but the
    # owner read a career table.
    policies = {
        (r["tablename"], r["policyname"]): r["qual"] or r["with_check"]
        for r in await admin_db.fetch(
            "select tablename, policyname, qual, with_check from pg_policies "
            "where schemaname = 'app' and tablename = any($1::text[])",
            list(TABLES),
        )
    }
    for (table, name), rule in policies.items():
        if table in ("career_profiles", "career_extractions", "job_matches", "job_explanations"):
            assert "current_user_id" in rule and "is_staff" not in rule, name
        else:
            assert "is_staff" in rule or "is_admin" in rule, name
    assert {table for table, _ in policies} == set(TABLES)

    mode = await admin_db.fetchval(
        "select mode::text from app.feature_access where feature_key = 'opportunities'"
    )
    assert mode == "enrolled"
    sources = dict(await admin_db.fetch("select key, is_enabled from app.job_sources"))
    assert sources == {"himalayas": True, "academy": True, "adzuna": False}


async def test_every_new_function_pins_its_search_path_and_none_is_open_to_the_public(
    admin_db: asyncpg.Pool[Any],
) -> None:
    rows = await admin_db.fetch(
        """
        select p.proname, p.prosecdef, coalesce(array_to_string(p.proconfig, ','), '') as config,
               has_function_privilege('public', p.oid, 'execute') as public
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'app'
          and (p.proname like '%job%' or p.proname like '%career%' or p.proname like '%opportunit%'
               or p.proname in ('normal_skills', 'education_ok', 'rebuild_search_index'))
        """
    )
    assert len(rows) >= 30
    for r in rows:
        assert not r["public"], r["proname"]
        if r["prosecdef"]:
            assert 'search_path=""' in r["config"], r["proname"]


async def test_small_helpers(admin_db: asyncpg.Pool[Any]) -> None:
    assert await admin_db.fetchval(
        "select app.normal_skills(array['  Python ', 'SQL', 'python', 'Power   BI', ''], 40)"
    ) == ["python", "sql", "power bi"]
    key = "select app.job_dedupe_key($1, $2, $3, false)"
    one = await admin_db.fetchval(key, "Data Analyst (Intern)", "Acme, Inc.", "Bengaluru")
    two = await admin_db.fetchval(key, "  data   analyst intern", "ACME INC", "bengaluru ")
    other = await admin_db.fetchval(key, "Data Analyst Intern", "Acme Inc", "Pune")
    assert one == two != other
    ok = "select app.education_ok($1::jsonb)"
    assert await admin_db.fetchval(ok, '[{"degree": "B.Com", "field": "", "year": 2027}]')
    assert await admin_db.fetchval(ok, "[]")
    for bad in (
        '[{"field": "x"}]',
        '[{"degree": "B.Com", "year": 1800}]',
        '[{"degree": "B.Com", "year": "2027"}]',
        '[{"degree": "B.Com", "extra": 1}]',
        '{"degree": "B.Com"}',
        "[" + ", ".join(['{"degree": "a"}'] * 6) + "]",
    ):
        assert not await admin_db.fetchval(ok, bad), bad


async def test_a_listing_is_live_only_while_every_condition_holds(
    room: Desk, admin_db: asyncpg.Pool[Any]
) -> None:
    await room.sync(ScriptedSource(jobs=[listing(1)]))
    job = await room.job_id(listing(1).title)
    live = "select app.job_is_live(j) from app.jobs j where j.id = $1"
    assert await admin_db.fetchval(live, job)
    for change, undo in (
        ("is_hidden = true", "is_hidden = false"),
        ("status = 'closed', closed_at = now(), closed_reason = 'gone'",
         "status = 'open', closed_at = null, closed_reason = null"),
        ("closes_at = now() - interval '1 minute'", "closes_at = null"),
        ("posted_at = now() - interval '46 days'", "posted_at = now()"),
        ("is_published = false", "is_published = true"),
    ):  # fmt: skip
        await admin_db.execute(f"update app.jobs set {change} where id = $1", job)
        assert not await admin_db.fetchval(live, job), change
        await admin_db.execute(f"update app.jobs set {undo} where id = $1", job)
        assert await admin_db.fetchval(live, job), undo


async def test_the_index_can_be_rebuilt_from_the_source_text_alone(
    client: httpx.AsyncClient, world: World, room: Desk, as_api: AsApi
) -> None:
    student = await make_student(world, client)
    await room.sync(ScriptedSource(jobs=[listing(1), listing(2)]))
    await save_profile(client, student)
    await room.index()
    count = "select count(*) from app.ai_chunks where source_type = any($1::text[])"
    ours = ["job", "career_profile"]
    assert await room.db.fetchval(count, ours) == 3
    before = await room.db.fetchval("select count(*) from app.ai_chunks")

    # As after a restore that lost the chunk table: every vector is gone.
    await room.db.execute("delete from app.ai_chunks; delete from app.ai_index_jobs")
    # Only an admin or the indexing worker may ask for a rebuild.
    for actor in (None, student, await world.user("trainer")):
        assert await sqlstate(as_api.run(actor, "select app.rebuild_search_index()")) == "42501"
    queued = (await as_api.run(room.admin, "select app.rebuild_search_index() as n"))[0]["n"]
    assert queued >= 3
    await room.index()
    assert await room.db.fetchval("select count(*) from app.ai_chunks") == before
    vectors = await room.db.fetchval(
        "select count(*) from app.ai_chunks where source_type = any($1::text[]) "
        "and embedding is not null",
        ours,
    )
    assert vectors == 3
    # The profile's chunk came back as its owner's, and matching works again.
    owner = await room.db.fetchval(
        "select owner_id from app.ai_chunks where source_type = 'career_profile'"
    )
    assert owner == student.id
    # A second rebuild queues the sources again and changes nothing.
    await as_api.run(room.admin, "select app.rebuild_search_index()")
    await room.index()
    assert await room.db.fetchval("select count(*) from app.ai_chunks") == before
    # A chunk whose source has gone is removed by a rebuild.
    await room.db.execute(
        "insert into app.ai_chunks (source_type, source_id, chunk_no, visibility, body, "
        "content_hash) values ('job', $1, 0, 'staff', 'gone', repeat('a', 64))",
        uuid4(),
    )
    await as_api.run(room.admin, "select app.rebuild_search_index()")
    await room.index()
    assert await room.db.fetchval("select count(*) from app.ai_chunks") == before


async def test_a_replaced_reading_counts_for_the_day_and_can_hold_nothing(
    client: httpx.AsyncClient, world: World, room: Desk, as_api: AsApi
) -> None:
    """Migration 803. The limit of 8 a day used to count rows that the same
    function had just deleted."""
    student = await make_student(world, client)
    text = "Final-year student with Python, SQL and Excel projects. " * 6
    ask = "select app.request_career_extraction(null, $1) as id"
    first = (await as_api.run(student, ask, text))[0]["id"]
    second = (await as_api.run(student, ask, text))[0]["id"]
    rows = {
        r["id"]: r
        for r in await room.db.fetch(
            "select id, status, error, resume_text from app.career_extractions where user_id = $1",
            student.id,
        )
    }
    assert rows[first]["status"] == "failed" and rows[first]["error"] == "replaced"
    assert rows[first]["resume_text"] is None and rows[second]["status"] == "text_ready"
    # the caller is shown the live one, never the emptied one
    shown = await as_api.run(student, "select app.my_career_profile() -> 'reading' ->> 'id' as id")
    assert shown[0]["id"] == str(second)

    for _ in range(6):
        await as_api.run(student, ask, text)
    assert await sqlstate(as_api.run(student, ask, text)) == "WZ931"
    await as_api.run(student, "select app.delete_my_career_profile()")
    assert await sqlstate(as_api.run(student, ask, text)) == "WZ931"
    shown = await as_api.run(student, "select app.my_career_profile() -> 'reading' as reading")
    assert shown[0]["reading"] in (None, "null")

    # an emptied row cannot be given anything back, by any writer
    for change in ("resume_text = 'x'", "result = '{}'::jsonb", "status = 'text_ready'"):
        with pytest.raises(asyncpg.CheckViolationError):
            await room.db.execute(
                f"update app.career_extractions set {change} where id = $1", first
            )
