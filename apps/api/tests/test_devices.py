"""The device check the web app polls, and who can see devices."""

from __future__ import annotations

import httpx

from tests.conftest import World
from tests.helpers_people import API, on_other_device

CHECK = f"{API}/me/device"


async def test_device_check_says_not_current_after_the_account_is_opened_elsewhere(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await world.student()
    laptop, phone = student, on_other_device(student)

    # Not registered yet.
    assert (await client.get(CHECK, headers=laptop.headers)).json() == {"current": False}

    assert await world.register_device(client, laptop) == "ok"
    assert (await client.get(CHECK, headers=laptop.headers)).json() == {"current": True}

    # The same account signs in on a phone.
    assert await world.register_device(client, phone) == "ok"
    assert (await client.get(CHECK, headers=phone.headers)).json() == {"current": True}
    stale = await client.get(CHECK, headers=laptop.headers)
    assert stale.status_code == 200
    assert stale.json() == {"current": False}
    # And paid content agrees with the check.
    lesson = await world.lesson("spoken-english")
    assert (await client.get(f"{API}/lessons/{lesson['lesson']}", headers=laptop.headers)).json()[
        "error"
    ]["code"] == "device_not_current"

    # A third device is over the limit and never becomes current.
    tablet = on_other_device(student)
    assert await world.register_device(client, tablet) == "limit"
    assert (await client.get(CHECK, headers=tablet.headers)).json() == {"current": False}

    # No device id at all.
    bare = await client.get(CHECK, headers={"Authorization": laptop.headers["Authorization"]})
    assert bare.json() == {"current": False}
    short = await client.get(CHECK, headers={**laptop.headers, "X-Device-Id": "short"})
    assert short.status_code == 422


async def test_device_check_does_not_bind_staff_or_general_users(
    client: httpx.AsyncClient, world: World
) -> None:
    for role in ("user", "trainer", "admin"):
        actor = await world.user(role)
        assert (await client.get(CHECK, headers=actor.headers)).json() == {"current": True}, role


async def test_device_check_needs_a_live_session(client: httpx.AsyncClient, world: World) -> None:
    assert (await client.get(CHECK)).status_code == 401
    blocked = await world.user("student", status="blocked")
    response = await client.get(CHECK, headers=blocked.headers)
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "account_blocked"


async def test_student_sees_only_their_own_devices(client: httpx.AsyncClient, world: World) -> None:
    alice = await world.student()
    bob = await world.student()
    await client.post(
        f"{API}/me/session", json={"device_label": "Alice phone"}, headers=alice.headers
    )
    await client.post(f"{API}/me/session", json={"device_label": "Bob phone"}, headers=bob.headers)

    mine = await client.get(
        f"{API}/me/devices", params={"user_id": str(bob.id)}, headers=alice.headers
    )

    assert mine.status_code == 200
    assert [(d["label"], d["is_current"], d["is_this_device"]) for d in mine.json()] == [
        ("Alice phone", True, True)
    ]
    assert "hash" not in mine.text
    assert "Bob" not in mine.text

    # The admin routes for another student's devices are closed to a student.
    for method, path in (
        ("GET", f"{API}/admin/students/{bob.id}/devices"),
        ("DELETE", f"{API}/admin/students/{bob.id}/devices"),
        ("DELETE", f"{API}/admin/students/{bob.id}/devices/{mine.json()[0]['id']}"),
    ):
        assert (await client.request(method, path, headers=alice.headers)).status_code == 403
    assert len((await client.get(f"{API}/me/devices", headers=bob.headers)).json()) == 1
