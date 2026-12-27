"""Academy openings (staff) and job sources (admin): the normal path, every rule, the attacks."""

from __future__ import annotations

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

import asyncpg
import httpx
import pytest_asyncio
from fastapi import FastAPI

from tests.conftest import AsApi, World
from tests.helpers_ai import make_student
from tests.helpers_content import restore_features  # noqa: F401
from tests.helpers_jobs import (
    ADMIN,
    OPENINGS,
    OPPS,
    Desk,
    ScriptedSource,
    desk,
    listing,
    opening_body,
    save_profile,
)
from tests.sql.test_phase3_database import sqlstate

NOW = datetime.now(UTC)


def code(response: httpx.Response) -> str:
    return str(response.json()["error"]["code"])


@pytest_asyncio.fixture
async def room(
    app: FastAPI,
    admin_db: asyncpg.Pool[Any],
    world: World,
    restore_features: None,  # noqa: F811
) -> AsyncIterator[Desk]:
    async with desk(app, admin_db, world) as made:
        yield made


async def test_staff_post_an_opening_and_students_see_it_like_any_other_listing(
    client: httpx.AsyncClient, world: World, room: Desk
) -> None:
    trainer, student = await world.user("trainer"), await make_student(world, client)
    draft = await client.post(
        OPENINGS, json=opening_body(is_published=False), headers=trainer.headers
    )
    assert draft.status_code == 201, draft.text
    made = draft.json()
    assert (made["status"], made["is_published"], made["is_live"]) == ("open", False, False)
    assert made["skills"] == ["excel", "communication"] and made["location"] == "Lucknow"
    # a draft is not shown to students
    listed = await client.get(OPPS, params={"location": "any"}, headers=student.headers)
    assert listed.json()["items"] == []

    shown = await client.patch(
        f"{OPENINGS}/{made['id']}", json={"is_published": True, "title": "  ZQ Sales Intern "},
        headers=trainer.headers,
    )  # fmt: skip
    assert (
        shown.status_code == 200
        and shown.json()["is_live"]
        and shown.json()["title"] == "ZQ Sales Intern"
    )
    await room.index()
    await save_profile(
        client, student, skills=["Excel", "Communication"], target_roles=["Sales intern"]
    )
    await room.index()
    card = (await client.get(OPPS, headers=student.headers)).json()["items"][0]
    assert (card["title"], card["source"], card["source_name"]) == (
        "ZQ Sales Intern",
        "academy",
        "Academy",
    )
    assert (
        card["location"] == "Lucknow" and card["countries"] == ["India"] and not card["is_remote"]
    )
    assert (
        card["apply_url"] == "https://example.org/apply/zq-marketing"
        and card["listing_url"] is None
    )
    assert card["salary_text"] == "Rs 8,000 a month" and card["strength"] is not None
    assert card["matched_skills"] == ["excel", "communication"]

    # closing it takes it away at once; reopening brings it back
    closed = await client.patch(
        f"{OPENINGS}/{made['id']}", json={"closed": True}, headers=trainer.headers
    )
    assert (closed.json()["status"], closed.json()["is_live"]) == ("closed", False)
    assert (await client.get(OPPS, headers=student.headers)).json()["items"] == []
    assert (await client.get(f"{OPPS}/{made['id']}", headers=student.headers)).status_code == 404
    reopened = await client.patch(
        f"{OPENINGS}/{made['id']}", json={"closed": False}, headers=trainer.headers
    )
    assert reopened.json()["is_live"] is True

    page = (await client.get(OPENINGS, params={"q": "sales"}, headers=trainer.headers)).json()
    assert page["page"]["total"] == 1 and page["items"][0]["id"] == made["id"]
    assert (
        await client.get(f"{OPENINGS}/{made['id']}", headers=trainer.headers)
    ).status_code == 200

    actions = [
        r["action"]
        for r in await room.db.fetch(
            "select action from app.audit_log where entity_id = $1 order by at", made["id"]
        )
    ]
    assert actions == ["job_opening.created"] + ["job_opening.updated"] * 3


async def test_an_opening_can_be_applied_to_by_email_and_needs_one_way_to_apply(
    client: httpx.AsyncClient, world: World, room: Desk
) -> None:
    admin = room.admin
    by_mail = await client.post(
        OPENINGS,
        json=opening_body(apply_url=None, apply_email="careers@example.org"),
        headers=admin.headers,
    )
    assert by_mail.status_code == 201, by_mail.text
    assert (by_mail.json()["apply_url"], by_mail.json()["apply_email"]) == (
        None,
        "careers@example.org",
    )
    # taking away the only way to apply is refused
    none_left = await client.patch(
        f"{OPENINGS}/{by_mail.json()['id']}", json={"apply_email": None}, headers=admin.headers
    )
    assert none_left.status_code == 422 and code(none_left) == "apply_route_needed"

    soon = (NOW + timedelta(days=5)).isoformat()
    for bad in (
        opening_body(apply_url=None),  # neither a link nor an email
        opening_body(apply_url="http://example.org/apply"),
        opening_body(apply_url="javascript:alert(1)"),
        opening_body(apply_url="https://user:pw@example.org/"),
        opening_body(apply_url=None, apply_email="not an email"),
        opening_body(apply_url=None, apply_email="a@b.org, c@d.org"),
        opening_body(title=" "),
        opening_body(title="two\nlines"),
        opening_body(kind="volunteer"),
        opening_body(seniority=["boss"]),
        opening_body(skills=["x"] * 41),
        opening_body(description=""),
        opening_body(closes_at=(NOW - timedelta(days=1)).isoformat()),
        opening_body(closes_at=(NOW + timedelta(days=500)).isoformat()),
        opening_body(closes_at="2027-01-01T00:00:00"),  # no time zone
        opening_body(source="himalayas"),
        opening_body(is_hidden=True),
        {k: v for k, v in opening_body(closes_at=soon).items() if k != "closes_at"},
    ):
        refused = await client.post(OPENINGS, json=bad, headers=admin.headers)
        assert refused.status_code == 422, bad
    assert await room.db.fetchval("select count(*) from app.jobs") == 1


async def test_who_may_do_what_with_openings(
    client: httpx.AsyncClient, world: World, room: Desk, as_api: AsApi
) -> None:
    trainer, student = await world.user("trainer"), await make_student(world, client)
    made = (await client.post(OPENINGS, json=opening_body(), headers=trainer.headers)).json()
    await room.sync(ScriptedSource(jobs=[listing(1)]))
    outside = await room.job_id(listing(1).title)

    for headers in ({}, student.headers):
        expected = 401 if not headers else 403
        for call in (
            client.get(OPENINGS, headers=headers),
            client.get(f"{OPENINGS}/{made['id']}", headers=headers),
            client.post(OPENINGS, json=opening_body(), headers=headers),
            client.patch(f"{OPENINGS}/{made['id']}", json={"closed": True}, headers=headers),
            client.delete(f"{OPENINGS}/{made['id']}", headers=headers),
        ):
            assert (await call).status_code == expected

    # A listing from an outside source is not an opening: staff cannot edit or delete it.
    for call in (
        client.get(f"{OPENINGS}/{outside}", headers=room.admin.headers),
        client.patch(f"{OPENINGS}/{outside}", json={"title": "Hacked"}, headers=room.admin.headers),
        client.delete(f"{OPENINGS}/{outside}", headers=room.admin.headers),
    ):
        assert (await call).status_code == 404
    assert (await client.get(OPENINGS, headers=trainer.headers)).json()["page"]["total"] == 1

    # Only admins delete.
    assert (
        await client.delete(f"{OPENINGS}/{made['id']}", headers=trainer.headers)
    ).status_code == 403
    assert (
        await client.delete(f"{OPENINGS}/{made['id']}", headers=room.admin.headers)
    ).status_code == 204
    assert (
        await client.delete(f"{OPENINGS}/{made['id']}", headers=room.admin.headers)
    ).status_code == 404

    # The database says the same to the API role, whatever the API sends.
    insert = (
        "insert into app.jobs (id, source, title, company, kind, description, apply_url, closes_at) "
        "values (gen_random_uuid(), $1, 'ZQ X', 'ZQ Y', 'internship', 'd', 'https://example.org/a', "
        "now() + interval '5 days')"
    )
    assert await sqlstate(as_api.run(student, insert, "academy")) == "42501"
    assert await sqlstate(as_api.run(trainer, insert, "himalayas")) == "42501"
    assert await sqlstate(as_api.run(trainer, insert, "academy")) is None
    changed = await as_api.run(
        trainer, "update app.jobs set title = 'Hacked' where source = 'himalayas' returning id"
    )
    assert changed == []
    removed = await as_api.run(
        trainer, "delete from app.jobs where source = 'academy' returning id"
    )
    assert removed == []  # trainers do not delete
    assert (
        await as_api.run(room.admin, "delete from app.jobs where source = 'himalayas' returning id")
        == []
    )
    # columns the API role may not write on any row
    for statement in (
        "update app.jobs set is_hidden = true where source = 'academy'",
        "update app.jobs set source = 'himalayas' where source = 'academy'",
        "update app.jobs set duplicate_of = null, dedupe_key = 'x' where source = 'academy'",
        "update app.job_sources set is_enabled = true",
        "insert into app.job_sync_runs (source, ok) values ('himalayas', true)",
    ):
        assert await sqlstate(as_api.run(trainer, statement)) == "42501", statement
    # a link the database will not hold, even from staff
    bad = insert.replace("https://example.org/a", "http://example.org/a")
    assert await sqlstate(as_api.run(trainer, bad, "academy")) == "23514"


async def test_the_admin_page_shows_each_source_and_syncs_now(
    client: httpx.AsyncClient, world: World, room: Desk, app: FastAPI
) -> None:
    admin = room.admin
    source = ScriptedSource(jobs=[listing(n) for n in range(1, 4)], rejected=1)
    app.state.job_adapters = [source]
    ran = await client.post(f"{ADMIN}/sync", headers=admin.headers)
    assert ran.status_code == 200, ran.text
    result = ran.json()["results"][0]
    assert (result["source"], result["status"], result["added"], result["rejected"]) == (
        "himalayas",
        "ok",
        3,
        1,
    )

    seen = (await client.get(f"{ADMIN}/overview", headers=admin.headers)).json()
    by_key = {s["key"]: s for s in seen["sources"]}
    assert set(by_key) == {"academy", "adzuna", "himalayas"}
    assert by_key["himalayas"]["last_added"] == 3 and by_key["himalayas"]["last_error"] is None
    assert by_key["himalayas"]["open"] == 3 and by_key["himalayas"]["last_ok_at"] is not None
    assert by_key["adzuna"]["is_enabled"] is False
    assert (seen["open"], seen["live"], seen["max_open"]) == (3, 3, 5000)
    assert seen["runs"][0]["ok"] is True and seen["worker_configured"] is False
    assert (seen["profiles"], seen["profiles_in_use"]) == (0, 0)

    # The source goes down: the warning shows and the listings are still there.
    await room.db.execute("update app.job_sources set last_started_at = null")
    app.state.job_adapters = [ScriptedSource(fail_with="source_unavailable")]
    failed = (await client.post(f"{ADMIN}/sync", headers=admin.headers)).json()["results"][0]
    assert (failed["status"], failed["error"]) == ("failed", "source_unavailable")
    seen = (await client.get(f"{ADMIN}/overview", headers=admin.headers)).json()
    down = {s["key"]: s for s in seen["sources"]}["himalayas"]
    assert down["last_error"] == "source_unavailable" and down["open"] == 3
    assert seen["runs"][0]["ok"] is False and seen["live"] == 3

    # a second press while a run is going does not start another
    await room.db.execute(
        "update app.job_sources set last_started_at = now(), last_finished_at = null where key = 'himalayas'"
    )
    busy = (await client.post(f"{ADMIN}/sync", headers=admin.headers)).json()["results"][0]
    assert busy["status"] == "busy"

    audited = await room.db.fetchval(
        "select count(*) from app.audit_log where action = 'job_sync.run_requested'"
    )
    assert audited == 3


async def test_an_admin_hides_a_listing_and_switches_sources(
    client: httpx.AsyncClient, world: World, room: Desk
) -> None:
    admin, student = room.admin, await make_student(world, client)
    await room.sync(ScriptedSource(jobs=[listing(1), listing(2)]))
    listings = (
        await client.get(f"{ADMIN}/listings", params={"q": "intern 1"}, headers=admin.headers)
    ).json()
    assert listings["page"]["total"] == 1
    target = listings["items"][0]
    assert target["is_live"] and not target["is_hidden"] and target["source"] == "himalayas"

    hidden = await client.put(
        f"{ADMIN}/listings/{target['id']}/hidden", json={"hidden": True}, headers=admin.headers
    )
    assert hidden.status_code == 204
    shown = [i["title"] for i in (await client.get(OPPS, headers=student.headers)).json()["items"]]
    assert shown == [listing(2).title]
    assert (await client.get(f"{OPPS}/{target['id']}", headers=student.headers)).status_code == 404
    only_hidden = (
        await client.get(f"{ADMIN}/listings", params={"hidden": "true"}, headers=admin.headers)
    ).json()
    assert [i["id"] for i in only_hidden["items"]] == [target["id"]]
    # its search chunk is gone while it is hidden, and a sync does not bring it back
    assert (
        await room.db.fetchval(
            "select count(*) from app.ai_chunks where source_type = 'job' and source_id = $1",
            target["id"],
        )
        == 0
    )
    await room.db.execute("update app.job_sources set last_started_at = null")
    await room.sync(ScriptedSource(jobs=[listing(1), listing(2)]))
    assert await room.db.fetchval("select is_hidden from app.jobs where id = $1", target["id"])
    await client.put(
        f"{ADMIN}/listings/{target['id']}/hidden", json={"hidden": False}, headers=admin.headers
    )
    assert len((await client.get(OPPS, headers=student.headers)).json()["items"]) == 2
    missing = await client.put(
        f"{ADMIN}/listings/{uuid4()}/hidden", json={"hidden": True}, headers=admin.headers
    )
    assert missing.status_code == 404

    # Switching a source off stops its sync; the empty slot cannot be switched on.
    off = await client.put(
        f"{ADMIN}/sources/himalayas", json={"is_enabled": False}, headers=admin.headers
    )
    assert off.status_code == 204
    await room.db.execute("update app.job_sources set last_started_at = null")
    assert (await room.sync(ScriptedSource(jobs=[listing(3)]))).status == "off"
    slot = await client.put(
        f"{ADMIN}/sources/adzuna", json={"is_enabled": True}, headers=admin.headers
    )
    assert slot.status_code == 422
    assert (
        await client.put(
            f"{ADMIN}/sources/nowhere", json={"is_enabled": True}, headers=admin.headers
        )
    ).status_code == 404

    actions = {
        r["action"]
        for r in await room.db.fetch("select action from app.audit_log where action like 'job_%'")
    }
    assert {"job_listing.hidden", "job_listing.shown", "job_source.updated"} <= actions


async def test_the_admin_routes_are_for_admins(
    client: httpx.AsyncClient, world: World, room: Desk, as_api: AsApi
) -> None:
    trainer, student = await world.user("trainer"), await make_student(world, client)
    await room.sync(ScriptedSource(jobs=[listing(1)]))
    job = await room.job_id(listing(1).title)
    for headers, expected in (({}, 401), (student.headers, 403), (trainer.headers, 403)):
        for call in (
            client.get(f"{ADMIN}/overview", headers=headers),
            client.post(f"{ADMIN}/sync", headers=headers),
            client.get(f"{ADMIN}/listings", headers=headers),
            client.put(f"{ADMIN}/listings/{job}/hidden", json={"hidden": True}, headers=headers),
            client.put(f"{ADMIN}/sources/himalayas", json={"is_enabled": False}, headers=headers),
        ):
            assert (await call).status_code == expected
    for actor in (student, trainer):
        assert (
            await sqlstate(as_api.run(actor, "select app.set_job_hidden($1, true)", job)) == "42501"
        )
        assert (
            await sqlstate(
                as_api.run(actor, "select app.set_job_source_enabled('himalayas', false)")
            )
            == "42501"
        )
    assert await sqlstate(as_api.run(student, "select app.jobs_admin_overview()")) == "42501"
    assert await sqlstate(as_api.run(student, "select app.tidy_jobs()")) == "42501"
    assert await sqlstate(as_api.run(student, "select app.mark_job_duplicates()")) == "42501"
    assert not await room.db.fetchval("select is_hidden from app.jobs where id = $1", job)
