"""The CAT corner: CAT practice sets with the caller's progress, and CAT courses."""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Any

import asyncpg
import httpx
import pytest
import pytest_asyncio

from tests.conftest import Actor, AsApi, World
from tests.helpers_content import (
    API,
    correct_answers,
    make_bank,
    marker,
    ready_student,
    restore_features,  # noqa: F401  (fixture)
    set_feature,
)
from tests.helpers_people import audit_actions, on_other_device

CAT = f"{API}/cat"
COURSES = f"{API}/admin/courses"


@pytest_asyncio.fixture(autouse=True)
async def _clean(
    admin_db: asyncpg.Pool[Any],
    restore_features: None,  # noqa: F811
) -> AsyncIterator[None]:
    # Sets made by other tests would move the counts this file checks.
    await admin_db.execute("delete from app.notice_boards")
    await admin_db.execute("delete from app.practice_sets")
    yield
    await admin_db.execute("update app.courses set corner = 'none'")


async def take(client: httpx.AsyncClient, actor: Actor, made: dict[str, Any], right: int) -> None:
    started = await client.post(f"{API}/practice/sets/{made['id']}/start", headers=actor.headers)
    key = correct_answers(made)
    answers = dict(list(key.items())[:right])
    done = await client.post(
        f"{API}/practice/attempts/{started.json()['attempt_id']}/submit",
        json={"answers": answers},
        headers=actor.headers,
    )
    assert done.status_code == 200, done.text


async def test_the_corner_lists_cat_sets_with_my_best_score_and_progress(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    rc_easy = await bank.rc_set(track="cat", questions=4)
    rc_hard = await bank.rc_set(track="cat", level="advanced")
    pj = await bank.pj_set(track="cat")
    await bank.rc_set(track="general")  # not CAT
    await bank.rc_set(track="cat", published=False)  # a draft
    me, other = await ready_student(client, world), await ready_student(client, world)

    await take(client, me, rc_easy, 1)  # 25%
    await take(client, me, rc_easy, 3)  # 75%
    await take(client, other, rc_hard, 3)  # someone else's work

    response = await client.get(CAT, headers=me.headers)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["page"]["total"] == 3
    assert {s["id"] for s in body["sets"]} == {rc_easy["id"], rc_hard["id"], pj["id"]}
    mine = next(s for s in body["sets"] if s["id"] == rc_easy["id"])
    assert (mine["attempts"], mine["best_percent"], mine["question_count"]) == (2, 75, 4)
    untouched = next(s for s in body["sets"] if s["id"] == rc_hard["id"])
    assert (untouched["attempts"], untouched["best_percent"]) == (0, None)
    assert body["progress"]["rc"] == {
        "sets_total": 2,
        "sets_attempted": 1,
        "average_percent": 50,
    }
    assert body["progress"]["parajumble"] == {
        "sets_total": 1,
        "sets_attempted": 0,
        "average_percent": None,
    }
    assert "correct" not in response.text and "explanation" not in response.text


async def test_the_list_filters_by_kind_and_level_and_pages(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    hard = await bank.rc_set(track="cat", level="advanced")
    await bank.rc_set(track="cat")
    pj = await bank.pj_set(track="cat")
    student = await ready_student(client, world)

    by_level = await client.get(CAT, params={"level": "advanced"}, headers=student.headers)
    assert [s["id"] for s in by_level.json()["sets"]] == [hard["id"]]
    by_kind = await client.get(CAT, params={"kind": "parajumble"}, headers=student.headers)
    assert [s["id"] for s in by_kind.json()["sets"]] == [pj["id"]]
    assert by_kind.json()["progress"]["rc"]["sets_total"] == 2, "progress ignores the filter"

    paged = await client.get(CAT, params={"limit": 2, "offset": 2}, headers=student.headers)
    assert len(paged.json()["sets"]) == 1 and paged.json()["page"]["total"] == 3
    for bad in ({"limit": 101}, {"kind": "quiz"}, {"level": "expert"}):
        assert (await client.get(CAT, params=bad, headers=student.headers)).status_code == 422


async def test_admins_mark_courses_for_the_corner_and_enrolment_still_decides_access(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    spoken = await world.course_id("spoken-english")
    marked = await client.patch(
        f"{COURSES}/{spoken}", json={"corner": "cat"}, headers=admin.headers
    )
    assert marked.status_code == 200 and marked.json()["corner"] == "cat"
    assert "course.updated" in await audit_actions(world, admin)
    created = await client.post(
        COURSES,
        json={"title": f"CAT VARC {marker()}", "corner": "cat", "is_published": True},
        headers=admin.headers,
    )
    assert created.status_code == 201 and created.json()["corner"] == "cat"
    draft = await client.post(
        COURSES, json={"title": f"CAT draft {marker()}", "corner": "cat"}, headers=admin.headers
    )
    assert draft.status_code == 201
    bad = await client.patch(f"{COURSES}/{spoken}", json={"corner": "gmat"}, headers=admin.headers)
    assert bad.status_code == 422

    student = await ready_student(client, world, "spoken-english")
    courses = (await client.get(CAT, headers=student.headers)).json()["courses"]
    by_id = {c["id"]: c for c in courses}
    assert set(by_id) == {str(spoken), created.json()["id"]}, "drafts are not listed"
    assert by_id[str(spoken)]["has_access"] is True
    assert by_id[created.json()["id"]]["has_access"] is False
    # Listing a course opens nothing: the course route still asks for enrolment.
    outline = await client.get(f"{API}/courses/{created.json()['id']}", headers=student.headers)
    assert outline.status_code == 403

    trainer = await world.user("trainer")
    refused = await client.patch(
        f"{COURSES}/{spoken}", json={"corner": "none"}, headers=trainer.headers
    )
    assert refused.status_code == 403


async def test_who_cannot_open_the_cat_corner(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any], as_api: AsApi
) -> None:
    assert (await client.get(CAT)).status_code == 401

    general_user = await world.user("user")
    expired = await world.student(access_days=-2)
    for actor in (general_user, expired):
        await world.register_device(client, actor)
        response = await client.get(CAT, headers=actor.headers)
        assert response.status_code == 403
        assert response.json()["error"]["code"] == "feature_not_available"
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await as_api.run(actor, "select app.cat_corner()")

    student = await ready_student(client, world)
    elsewhere = await client.get(CAT, headers=on_other_device(student).headers)
    assert elsewhere.json()["error"]["code"] == "device_not_current"

    await set_feature(admin_db, "cat_corner", "coming_soon")
    assert (await client.get(CAT, headers=student.headers)).status_code == 403
    await set_feature(admin_db, "cat_corner", "enrolled")
    await admin_db.execute("update app.profiles set status = 'blocked' where id = $1", student.id)
    blocked = await client.get(CAT, headers=student.headers)
    assert blocked.json()["error"]["code"] == "account_blocked"


async def test_the_corner_is_one_statement(client: httpx.AsyncClient, world: World) -> None:
    bank = await make_bank(client, world)
    await bank.rc_set(track="cat")
    student = await ready_student(client, world)
    response = await client.get(CAT, headers=student.headers)
    assert 'desc="4 round trips"' in response.headers["Server-Timing"]
