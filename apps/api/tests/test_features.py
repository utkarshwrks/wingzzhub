"""Feature access: the admin decides who can use each feature."""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Any

import asyncpg
import httpx
import pytest
import pytest_asyncio

from tests.conftest import Actor, AsApi, World

FEATURES = "/api/v1/admin/features"


@pytest_asyncio.fixture(autouse=True)
async def _restore_features(admin_db: asyncpg.Pool[Any]) -> AsyncIterator[None]:
    before = await admin_db.fetch("select feature_key, mode from app.feature_access")
    courses = await admin_db.fetch("select feature_key, course_id from app.feature_access_courses")
    yield
    await admin_db.execute("delete from app.feature_access_courses")
    for row in before:
        await admin_db.execute(
            "update app.feature_access set mode = $2 where feature_key = $1",
            row["feature_key"],
            row["mode"],
        )
    await admin_db.executemany(
        "insert into app.feature_access_courses (feature_key, course_id) values ($1, $2)",
        [(r["feature_key"], r["course_id"]) for r in courses],
    )


async def allowed(client: httpx.AsyncClient, actor: Actor) -> dict[str, bool]:
    me = (await client.get("/api/v1/me", headers=actor.headers)).json()
    return {f["key"]: f["allowed"] for f in me["features"]}


async def test_default_settings_for_each_kind_of_user(
    client: httpx.AsyncClient, world: World
) -> None:
    general = await allowed(client, await world.user("user"))
    spoken = await allowed(client, await world.student("spoken-english"))
    placement = await allowed(client, await world.student("campus-placement"))
    admin = await allowed(client, await world.user("admin"))

    # all logged-in users
    assert general["library"] and spoken["library"]
    # enrolled students
    assert not general["quiz"] and spoken["quiz"]
    assert not general["courses"] and spoken["courses"]
    # specific courses
    assert not spoken["resume_review"] and placement["resume_review"]
    # coming soon: nobody but staff
    assert not general["counselling"] and not spoken["counselling"] and admin["counselling"]
    # AI practice has no provider key here, so it reads as coming soon for everyone.
    assert not general["ai_practice"] and not spoken["ai_practice"] and not admin["ai_practice"]


async def test_expired_student_falls_back_to_general_access(
    client: httpx.AsyncClient, world: World
) -> None:
    expired = await allowed(client, await world.student("campus-placement", access_days=-1))
    assert expired["library"]
    assert not expired["quiz"]
    assert not expired["resume_review"]


async def test_admin_changes_take_effect_at_once(client: httpx.AsyncClient, world: World) -> None:
    admin = await world.user("admin")
    general = await world.user("user")
    student = await world.student("spoken-english")
    lesson = await world.lesson("spoken-english")
    await world.register_device(client, student)
    lesson_url = f"/api/v1/lessons/{lesson['lesson']}"

    assert (await client.get(lesson_url, headers=student.headers)).status_code == 200

    # Switch courses off for everyone.
    off = await client.put(
        f"{FEATURES}/courses", json={"mode": "coming_soon"}, headers=admin.headers
    )
    assert off.status_code == 200
    closed = await client.get(lesson_url, headers=student.headers)
    assert closed.status_code == 403
    assert closed.json()["error"]["code"] == "feature_not_available"

    # Open the quiz to every logged-in user.
    await client.put(f"{FEATURES}/quiz", json={"mode": "all_users"}, headers=admin.headers)
    assert (await allowed(client, general))["quiz"] is True


async def test_specific_courses_setting(client: httpx.AsyncClient, world: World) -> None:
    admin = await world.user("admin")
    ielts = await world.student("ielts-preparation")
    spoken = await world.student("spoken-english")
    ielts_id = str(await world.course_id("ielts-preparation"))

    response = await client.put(
        f"{FEATURES}/counselling",
        json={"mode": "courses", "course_ids": [ielts_id]},
        headers=admin.headers,
    )
    assert response.status_code == 200
    assert response.json()["course_ids"] == [ielts_id]

    assert (await allowed(client, ielts))["counselling"] is True
    assert (await allowed(client, spoken))["counselling"] is False

    listed = (await client.get(FEATURES, headers=admin.headers)).json()
    assert {f["key"]: f["mode"] for f in listed}["counselling"] == "courses"


async def test_invalid_feature_updates_are_rejected(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    course = str(await world.course_id("communication"))
    cases: list[tuple[str, dict[str, Any], int]] = [
        ("quiz", {"mode": "everyone"}, 422),
        ("quiz", {"mode": "courses"}, 422),
        ("quiz", {"mode": "all_users", "course_ids": [course]}, 422),
        ("quiz", {"mode": "all_users", "extra": 1}, 422),
        ("does_not_exist", {"mode": "all_users"}, 404),
        ("quiz", {"mode": "courses", "course_ids": ["00000000-0000-4000-8000-000000000000"]}, 400),
    ]
    for key, body, status in cases:
        response = await client.put(f"{FEATURES}/{key}", json=body, headers=admin.headers)
        assert response.status_code == status, (key, body)


async def test_feature_change_is_audited(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    await client.put(f"{FEATURES}/leaderboard", json={"mode": "all_users"}, headers=admin.headers)
    row = await admin_db.fetchrow(
        "select details from app.audit_log where actor_id = $1 and action = 'feature.updated'",
        admin.id,
    )
    assert row is not None


async def test_library_rows_follow_the_feature_setting_at_the_database(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    await admin_db.execute(
        "insert into app.library_items (kind, title, url) values ('article', 'Read me', 'https://example.com/a')"
    )
    user = await world.user("user")
    assert await as_api.run(user, "select 1 from app.library_items") != []

    await admin_db.execute(
        "update app.feature_access set mode = 'enrolled' where feature_key = 'library'"
    )
    assert await as_api.run(user, "select 1 from app.library_items") == []


@pytest.mark.parametrize("key", ["unknown_feature", ""])
async def test_unknown_feature_is_denied(world: World, as_api: AsApi, key: str) -> None:
    student = await world.student()
    row = (await as_api.run(student, "select app.feature_allowed($1) as ok", key))[0]
    assert row["ok"] is False
