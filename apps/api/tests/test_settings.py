"""Admin settings: who may read and change them, ranges, effect and audit."""

from __future__ import annotations

import json
from typing import Any

import asyncpg
import httpx
import pytest

from tests.conftest import World
from tests.helpers_counselling import API, book, booked, code, make_trainer, slots_after

pytestmark = pytest.mark.usefixtures("counselling_open")

SETTINGS = f"{API}/admin/settings"


async def test_only_admins_read_or_change_settings(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    for role in ("user", "student", "trainer"):
        actor = await world.user(role)
        listed = await client.get(SETTINGS, headers=actor.headers)
        assert listed.status_code == 403 and code(listed) == "forbidden", role
        changed = await client.put(
            f"{SETTINGS}/counselling_max_upcoming", json={"value": 20}, headers=actor.headers
        )
        assert changed.status_code == 403 and code(changed) == "forbidden", role
    assert (await client.get(SETTINGS)).status_code == 401
    assert (
        await client.put(f"{SETTINGS}/counselling_max_upcoming", json={"value": 20})
    ).status_code == 401
    assert (
        await admin_db.fetchval(
            "select value from app.settings where key = 'counselling_max_upcoming'"
        )
        == 2
    )


async def test_an_admin_sees_every_setting_with_its_range(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    response = await client.get(SETTINGS, headers=admin.headers)
    assert response.status_code == 200, response.text
    items = {i["key"]: i for i in response.json()["items"]}
    assert {
        "counselling_max_upcoming",
        "counselling_max_per_week",
        "counselling_min_notice_minutes",
        "counselling_cancel_cutoff_minutes",
        "counselling_max_reschedules",
        "counselling_horizon_days",
        "ai_daily_mock_interview",
        "ai_daily_extempore",
        "ai_max_turns",
    } <= set(items)
    assert [i["key"] for i in response.json()["items"]] == sorted(items)
    notice = items["counselling_min_notice_minutes"]
    assert (notice["value"], notice["min_value"], notice["max_value"]) == (120, 0, 10080)
    assert notice["unit"] == "minutes" and notice["description"]
    assert notice["updated_by_name"] is None and notice["updated_at"]


async def test_a_change_is_range_checked_audited_and_used_by_the_next_booking(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin", full_name="Meera Admin")
    key = "counselling_max_upcoming"

    bad: list[tuple[str, Any, int]] = [
        (key, {"value": 0}, 422),
        (key, {"value": 21}, 422),
        (key, {"value": -1}, 422),
        (key, {"value": "3"}, 422),
        (key, {"value": 2.5}, 422),
        (key, {"value": True}, 422),
        (key, {"value": None}, 422),
        (key, {}, 422),
        (key, {"value": 3, "min_value": 0}, 422),
        (key, {"value": 3, "max_value": 999}, 422),
        (key, {"value": 99999999999999999999}, 422),
        ("no_such_setting", {"value": 3}, 404),
        ("Bad-Key", {"value": 3}, 422),
        ("x", {"value": 3}, 422),
    ]
    for name, body, status in bad:
        response = await client.put(f"{SETTINGS}/{name}", json=body, headers=admin.headers)
        assert response.status_code == status, (name, body, response.text)
    out_of_range = await client.put(f"{SETTINGS}/{key}", json={"value": 21}, headers=admin.headers)
    assert code(out_of_range) == "invalid_request"
    assert "between 1 and 20" in out_of_range.json()["error"]["message"]
    assert await admin_db.fetchval("select value from app.settings where key = $1", key) == 2
    assert (
        await admin_db.fetchval("select count(*) from app.audit_log where actor_id = $1", admin.id)
        == 0
    )

    # With the default of two, a third session is refused.
    trainer = await make_trainer(world, admin_db)
    student = await world.student(fee=0)
    s1, s2, s3 = await slots_after(admin_db, trainer, 24 * 60, 3)
    await booked(client, student, trainer, s1)
    await booked(client, student, trainer, s2)
    refused = await book(client, student, trainer, s3)
    assert refused.status_code == 409 and code(refused) == "too_many_upcoming"

    for name, value in ((key, 3), ("counselling_max_per_week", 3)):
        changed = await client.put(
            f"{SETTINGS}/{name}", json={"value": value}, headers=admin.headers
        )
        assert changed.status_code == 200, changed.text
        assert changed.json()["key"] == name and changed.json()["value"] == value
        assert changed.json()["updated_by_name"] == "Meera Admin"

    # The very next booking uses the new numbers, and the student is shown them.
    assert (await book(client, student, trainer, s3)).status_code == 201
    limits = await client.get(f"{API}/counselling/limits", headers=student.headers)
    assert limits.json()["max_upcoming"] == 3 and limits.json()["upcoming"] == 3

    rows = await admin_db.fetch(
        "select details from app.audit_log where actor_id = $1 and action = 'setting.updated' "
        "order by at",
        admin.id,
    )
    assert [json.loads(r["details"]) for r in rows] == [
        {"key": key, "old": 2, "new": 3},
        {"key": "counselling_max_per_week", "old": 2, "new": 3},
    ]
    listed = await client.get(SETTINGS, headers=admin.headers)
    row = next(i for i in listed.json()["items"] if i["key"] == key)
    assert row["value"] == 3 and row["updated_by_name"] == "Meera Admin"
