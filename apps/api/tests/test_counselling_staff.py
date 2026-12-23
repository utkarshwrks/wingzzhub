"""Counselling as a trainer and as an admin, through the API."""

from __future__ import annotations

import asyncio
import csv
import datetime as dt
import io
import json
import uuid
from typing import Any

import asyncpg
import httpx
import pytest
from fastapi import FastAPI

from tests.conftest import Actor, World, api_routes
from tests.helpers_counselling import (
    API,
    IST,
    book,
    booked,
    code,
    iso,
    make_trainer,
    meeting_link,
    next_weekday,
    slots_after,
    student_on_device,
)

pytestmark = pytest.mark.usefixtures("counselling_open")

DAY = 24 * 60
STAFF = f"{API}/staff/counselling"
ADMIN = f"{API}/admin/counselling"


async def audit_rows(
    admin_db: asyncpg.Pool[Any], actor: Actor, action: str
) -> list[dict[str, Any]]:
    rows = await admin_db.fetch(
        "select entity_id, details from app.audit_log where actor_id = $1 and action = $2 "
        "order by at, id",
        actor.id,
        action,
    )
    return [{"entity_id": r["entity_id"], "details": json.loads(r["details"])} for r in rows]


async def window(
    client: httpx.AsyncClient, actor: Actor, weekday: int, start: str, end: str, minutes: int = 30
) -> httpx.Response:
    return await client.post(
        f"{STAFF}/availability",
        json={"weekday": weekday, "start_time": start, "end_time": end, "slot_minutes": minutes},
        headers=actor.headers,
    )


async def open_starts(
    client: httpx.AsyncClient, student: Actor, trainer: Actor, day: dt.date
) -> list[str]:
    """India wall-clock starts (HH:MM) of the trainer's open slots on one India date."""
    response = await client.get(
        f"{API}/counselling/slots",
        params={"from": day.isoformat(), "to": day.isoformat(), "trainer_id": str(trainer.id)},
        headers=student.headers,
    )
    assert response.status_code == 200, response.text
    return [
        dt.datetime.fromisoformat(s["starts_at"]).astimezone(IST).strftime("%H:%M")
        for s in response.json()["slots"]
    ]


# --- Who may call what ------------------------------------------------------------------


async def test_students_reach_no_staff_or_admin_counselling_route(
    app: FastAPI, client: httpx.AsyncClient, world: World
) -> None:
    prefixes = (STAFF, ADMIN, f"{API}/admin/settings", f"{API}/admin/outbox")
    routes = [r for r in api_routes(app) if r.path.startswith(prefixes)]
    assert len(routes) >= 30
    assert any(r.path.startswith(STAFF) for r in routes)

    for actor in (await student_on_device(world, fee=0), await world.user("user")):
        for route in routes:
            for method in route.methods:
                response = await client.request(
                    method,
                    route.example_path(),
                    json={},
                    headers={**actor.headers, "Idempotency-Key": uuid.uuid4().hex},
                )
                assert response.status_code == 403, f"{method} {route.path}"
                assert code(response) == "forbidden"

    # A trainer is staff, but not an admin.
    trainer = await world.user("trainer")
    for route in routes:
        if route.path.startswith(STAFF):
            continue
        for method in route.methods:
            response = await client.request(
                method, route.example_path(), json={}, headers=trainer.headers
            )
            assert response.status_code == 403, f"{method} {route.path}"

    # And nobody without a token.
    for route in routes:
        for method in route.methods:
            response = await client.request(method, route.example_path(), json={})
            assert response.status_code == 401, f"{method} {route.path}"


# --- Profile ------------------------------------------------------------------------------


async def test_a_trainer_keeps_their_own_profile(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await world.user("trainer", full_name="Chitra Trainer")
    empty = await client.get(f"{STAFF}/profile", headers=trainer.headers)
    assert empty.status_code == 200
    assert empty.json() == {
        "user_id": str(trainer.id),
        "full_name": "Chitra Trainer",
        "bio": "",
        "meeting_url": None,
        "accepts_bookings": False,
        "weekly_windows": 0,
        "updated_at": None,
    }

    needs_link = await client.put(
        f"{STAFF}/profile", json={"bio": "Hi", "accepts_bookings": True}, headers=trainer.headers
    )
    assert needs_link.status_code == 422 and code(needs_link) == "meeting_link_required"
    assert "meeting link" in needs_link.json()["error"]["message"]

    for link in (
        "http://meet.example.com/x",
        "javascript:alert(1)",
        "https://",
        "https://meet.example.com/a b",
        "https://user:pass@meet.example.com/x",
        "ftp://meet.example.com",
        "https://meet.example.com/" + "x" * 500,
        # A link that shows one host and opens another.
        "https://meet.google.com@evil.example/",
        "https://meet.google.com:x@evil.example/abc",
        "https://meet.google.com\\@evil.example/",
        "https://meet.example.com/a\\b",
        "https://m\u0435et.example.com/abc",
        "https://meet.example.com/\u202egpj.exe",
        "https://localhost/abc",
    ):
        response = await client.put(
            f"{STAFF}/profile",
            json={"bio": "", "meeting_url": link, "accepts_bookings": False},
            headers=trainer.headers,
        )
        assert response.status_code == 422, link
        assert link == "https://" or link not in response.text  # values are not echoed back
    for body in (
        {"bio": "x" * 1001},
        {"bio": "ok", "user_id": str(uuid.uuid4())},
        {"bio": "ok", "role": "admin"},
        {"accepts_bookings": "maybe"},
    ):
        response = await client.put(f"{STAFF}/profile", json=body, headers=trainer.headers)
        assert response.status_code == 422, body
    assert (
        await admin_db.fetchval(
            "select count(*) from app.trainer_profiles where user_id = $1", trainer.id
        )
        == 0
    )

    link = "https://meet.example.com/chitra-private-room"
    saved = await client.put(
        f"{STAFF}/profile",
        json={
            "bio": "Mock interviews and HR rounds",
            "meeting_url": link,
            "accepts_bookings": True,
        },
        headers=trainer.headers,
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["meeting_url"] == link and saved.json()["accepts_bookings"] is True
    assert saved.json()["updated_at"] is not None

    # Stopping bookings keeps the link; removing the link while accepting is refused.
    refused = await client.put(
        f"{STAFF}/profile", json={"bio": "x", "accepts_bookings": True}, headers=trainer.headers
    )
    assert refused.status_code == 422 and code(refused) == "meeting_link_required"
    paused = await client.put(
        f"{STAFF}/profile",
        json={"bio": "Mock interviews and HR rounds", "meeting_url": link},
        headers=trainer.headers,
    )
    assert paused.status_code == 200 and paused.json()["accepts_bookings"] is False

    # The audit log has the field names, never the bio or the link.
    rows = await audit_rows(admin_db, trainer, "trainer_profile.updated")
    assert [r["details"]["fields"] for r in rows] == [
        ["accepts_bookings", "bio", "meeting_url"],
        ["accepts_bookings"],
    ]
    assert rows[0]["entity_id"] == trainer.id and rows[0]["details"]["created"] is True
    assert "chitra-private-room" not in json.dumps(rows, default=str)
    assert "Mock interviews" not in json.dumps(rows, default=str)


async def test_a_trainer_cannot_see_or_change_another_trainers_setup(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    asha = await make_trainer(world, admin_db, weekly=False)
    binod = await make_trainer(world, admin_db, weekly=False, name="Binod Trainer")
    admin = await world.user("admin")
    student = await student_on_device(world, fee=0)
    added = await window(client, asha, 1, "10:00", "12:00")
    assert added.status_code == 201, added.text
    window_id = added.json()["id"]
    day = next_weekday(1)
    off = await client.post(
        f"{STAFF}/exceptions",
        json={"on_date": day.isoformat(), "kind": "unavailable", "note": "Family function"},
        headers=asha.headers,
    )
    assert off.status_code == 201, off.text
    exception_id = off.json()["id"]

    # Binod's own view is empty and never holds Asha's link.
    for path in ("profile", "availability", "exceptions", "bookings"):
        response = await client.get(f"{STAFF}/{path}", headers=binod.headers)
        assert response.status_code == 200
        assert meeting_link(asha) not in response.text and "Family function" not in response.text
    assert (await client.get(f"{STAFF}/availability", headers=binod.headers)).json()["items"] == []

    # By id: not found, whatever he sends.
    body = {"weekday": 1, "start_time": "09:00", "end_time": "18:00", "slot_minutes": 30}
    attempts = [
        await client.put(f"{STAFF}/availability/{window_id}", json=body, headers=binod.headers),
        await client.delete(f"{STAFF}/availability/{window_id}", headers=binod.headers),
        await client.put(
            f"{STAFF}/exceptions/{exception_id}",
            json={"on_date": day.isoformat(), "kind": "unavailable"},
            headers=binod.headers,
        ),
        await client.delete(f"{STAFF}/exceptions/{exception_id}", headers=binod.headers),
    ]
    assert [r.status_code for r in attempts] == [404, 404, 404, 404]
    # The admin routes that name a trainer are closed to him.
    for method, path in (
        ("GET", f"{ADMIN}/trainers/{asha.id}/profile"),
        ("PUT", f"{ADMIN}/trainers/{asha.id}/profile"),
        ("POST", f"{ADMIN}/trainers/{asha.id}/availability"),
        ("DELETE", f"{ADMIN}/trainers/{asha.id}/availability/{window_id}"),
        ("POST", f"{ADMIN}/trainers/{asha.id}/exceptions"),
        ("DELETE", f"{ADMIN}/trainers/{asha.id}/exceptions/{exception_id}"),
        ("GET", f"{ADMIN}/trainers"),
    ):
        response = await client.request(method, path, json=body, headers=binod.headers)
        assert response.status_code == 403, path
        assert meeting_link(asha) not in response.text
    # A trainer_id in the body is not a way in either.
    sneaky = await client.post(
        f"{STAFF}/availability", json={**body, "trainer_id": str(asha.id)}, headers=binod.headers
    )
    assert sneaky.status_code == 422
    assert (
        await admin_db.fetchval(
            "select count(*) from app.trainer_availability where trainer_id = $1", asha.id
        )
        == 1
    )
    assert (
        await admin_db.fetchval(
            "select count(*) from app.trainer_availability_exceptions where trainer_id = $1",
            asha.id,
        )
        == 1
    )

    # An admin can do all of it for a trainer, and it is audited under the admin.
    profile = await client.get(f"{ADMIN}/trainers/{asha.id}/profile", headers=admin.headers)
    assert profile.status_code == 200 and profile.json()["meeting_url"] == meeting_link(asha)
    assert profile.json()["weekly_windows"] == 1
    removed = await client.delete(
        f"{ADMIN}/trainers/{asha.id}/exceptions/{exception_id}", headers=admin.headers
    )
    assert removed.status_code == 204
    changed = await client.put(
        f"{ADMIN}/trainers/{asha.id}/availability/{window_id}",
        json={"weekday": 1, "start_time": "10:00", "end_time": "11:00", "slot_minutes": 30},
        headers=admin.headers,
    )
    assert changed.status_code == 200 and changed.json()["slots"] == 2
    assert await open_starts(client, student, asha, day) == ["10:00", "10:30"]
    more = await client.post(
        f"{ADMIN}/trainers/{asha.id}/availability",
        json={"weekday": 1, "start_time": "10:30", "end_time": "11:30", "slot_minutes": 30},
        headers=admin.headers,
    )
    assert more.status_code == 409 and code(more) == "availability_overlap"
    paused = await client.put(
        f"{ADMIN}/trainers/{asha.id}/profile",
        json={"bio": "Interview coach", "meeting_url": meeting_link(asha)},
        headers=admin.headers,
    )
    assert paused.status_code == 200 and paused.json()["accepts_bookings"] is False
    assert await open_starts(client, student, asha, day) == []
    assert len(await audit_rows(admin_db, admin, "availability.updated")) == 1
    assert len(await audit_rows(admin_db, admin, "trainer_profile.updated")) == 1

    listed = await client.get(f"{ADMIN}/trainers", headers=admin.headers)
    assert listed.status_code == 200
    by_id = {t["user_id"]: t for t in listed.json()["items"]}
    assert by_id[str(asha.id)]["bookable"] is False and by_id[str(asha.id)]["weekly_windows"] == 1
    assert by_id[str(binod.id)]["bookable"] is False  # no hours yet
    assert by_id[str(admin.id)]["has_profile"] is False and by_id[str(admin.id)]["role"] == "admin"
    assert str(student.id) not in by_id

    # A student is not a trainer, even to an admin.
    for method, path in (
        ("GET", f"{ADMIN}/trainers/{student.id}/profile"),
        ("PUT", f"{ADMIN}/trainers/{student.id}/profile"),
        ("GET", f"{ADMIN}/trainers/{student.id}/availability"),
        ("POST", f"{ADMIN}/trainers/{student.id}/availability"),
        ("GET", f"{ADMIN}/trainers/{uuid.uuid4()}/exceptions"),
    ):
        response = await client.request(
            method, path, json=body if method == "POST" else {}, headers=admin.headers
        )
        assert response.status_code == 404, path


# --- Weekly hours -------------------------------------------------------------------------


async def test_weekly_hours_are_checked_and_cannot_overlap(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db, weekly=False)
    first = await window(client, trainer, 1, "10:00", "12:00")
    assert first.status_code == 201, first.text
    assert first.json() == {
        "id": first.json()["id"],
        "weekday": 1,
        "start_time": "10:00",
        "end_time": "12:00",
        "slot_minutes": 30,
        "slots": 4,
    }

    overlapping = [
        ("10:00", "12:00"),
        ("11:00", "13:00"),
        ("09:00", "10:30"),
        ("10:30", "11:00"),
        ("09:00", "13:00"),
    ]
    for start, end in overlapping:
        response = await window(client, trainer, 1, start, end)
        assert response.status_code == 409, (start, end)
        assert code(response) == "availability_overlap"
    # Touching is not overlapping; another weekday is another day; midnight is an end.
    assert (await window(client, trainer, 1, "12:00", "13:00")).status_code == 201
    assert (await window(client, trainer, 1, "09:00", "10:00", 60)).status_code == 201
    assert (await window(client, trainer, 2, "10:00", "12:00")).status_code == 201
    late = await window(client, trainer, 7, "22:00", "24:00", 60)
    assert late.status_code == 201 and late.json()["end_time"] == "24:00"
    assert late.json()["slots"] == 2

    invalid: list[tuple[dict[str, Any], str]] = [
        ({"weekday": 3, "start_time": "12:00", "end_time": "10:00"}, "invalid_window"),
        ({"weekday": 3, "start_time": "10:00", "end_time": "10:00"}, "invalid_window"),
        ({"weekday": 3, "start_time": "10:00", "end_time": "10:50"}, "invalid_window"),
        ({"weekday": 3, "start_time": "10:00", "end_time": "10:20"}, "invalid_window"),
        ({"weekday": 0, "start_time": "10:00", "end_time": "11:00"}, "validation_error"),
        ({"weekday": 8, "start_time": "10:00", "end_time": "11:00"}, "validation_error"),
        ({"weekday": 3, "start_time": "25:00", "end_time": "26:00"}, "validation_error"),
        ({"weekday": 3, "start_time": "24:00", "end_time": "24:00"}, "validation_error"),
        ({"weekday": 3, "start_time": "10:00", "end_time": "24:30"}, "validation_error"),
        ({"weekday": 3, "start_time": "10am", "end_time": "11am"}, "validation_error"),
        ({"weekday": 3, "start_time": "10:00:00", "end_time": "11:00"}, "validation_error"),
        (
            {"weekday": 3, "start_time": "10:00", "end_time": "11:00", "slot_minutes": 5},
            "validation_error",
        ),
        (
            {"weekday": 3, "start_time": "10:00", "end_time": "20:00", "slot_minutes": 300},
            "validation_error",
        ),
        (
            {
                "weekday": 3,
                "start_time": "10:00'; drop table app.bookings; --",
                "end_time": "11:00",
            },
            "validation_error",
        ),
        ({"start_time": "10:00", "end_time": "11:00"}, "validation_error"),
    ]
    for body, expected in invalid:
        response = await client.post(f"{STAFF}/availability", json=body, headers=trainer.headers)
        assert response.status_code == 422, body
        assert code(response) == expected, body

    listed = await client.get(f"{STAFF}/availability", headers=trainer.headers)
    assert [(w["weekday"], w["start_time"], w["end_time"]) for w in listed.json()["items"]] == [
        (1, "09:00", "10:00"),
        (1, "10:00", "12:00"),
        (1, "12:00", "13:00"),
        (2, "10:00", "12:00"),
        (7, "22:00", "24:00"),
    ]

    # Changing hours: may keep its own place, may not move onto other hours.
    window_id = first.json()["id"]
    same = await client.put(
        f"{STAFF}/availability/{window_id}",
        json={"weekday": 1, "start_time": "10:00", "end_time": "12:00", "slot_minutes": 60},
        headers=trainer.headers,
    )
    assert same.status_code == 200 and same.json()["slots"] == 2
    onto = await client.put(
        f"{STAFF}/availability/{window_id}",
        json={"weekday": 1, "start_time": "10:00", "end_time": "12:30", "slot_minutes": 30},
        headers=trainer.headers,
    )
    assert onto.status_code == 409 and code(onto) == "availability_overlap"
    moved = await client.put(
        f"{STAFF}/availability/{window_id}",
        json={"weekday": 2, "start_time": "12:00", "end_time": "13:00", "slot_minutes": 30},
        headers=trainer.headers,
    )
    assert moved.status_code == 200 and moved.json()["weekday"] == 2

    deleted = await client.delete(f"{STAFF}/availability/{window_id}", headers=trainer.headers)
    assert deleted.status_code == 204
    again = await client.delete(f"{STAFF}/availability/{window_id}", headers=trainer.headers)
    assert again.status_code == 404
    gone = await client.put(
        f"{STAFF}/availability/{window_id}",
        json={"weekday": 2, "start_time": "12:00", "end_time": "13:00"},
        headers=trainer.headers,
    )
    assert gone.status_code == 404

    added = await audit_rows(admin_db, trainer, "availability.added")
    assert len(added) == 5
    assert added[0]["details"] == {
        "trainer_id": str(trainer.id),
        "weekday": 1,
        "start_time": "10:00",
        "end_time": "12:00",
        "slot_minutes": 30,
    }
    assert len(await audit_rows(admin_db, trainer, "availability.updated")) == 2
    assert len(await audit_rows(admin_db, trainer, "availability.deleted")) == 1


async def test_overlapping_hours_sent_together_make_one_window(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db, weekly=False)
    spans = [("10:00", "12:00"), ("10:30", "12:30"), ("11:00", "13:00"), ("11:30", "12:30")]
    responses = await asyncio.gather(*(window(client, trainer, 4, s, e) for s, e in spans))
    assert sorted(r.status_code for r in responses) == [201, 409, 409, 409]
    assert (
        await admin_db.fetchval(
            "select count(*) from app.trainer_availability where trainer_id = $1", trainer.id
        )
        == 1
    )


# --- Exceptions ---------------------------------------------------------------------------


async def test_time_off_and_extra_hours_change_the_slots_students_see(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db, weekly=False)
    student = await student_on_device(world, fee=0)
    assert (await window(client, trainer, 1, "10:00", "12:00")).status_code == 201
    monday = next_weekday(1)
    tuesday = monday + dt.timedelta(days=1)
    assert await open_starts(client, student, trainer, monday) == [
        "10:00",
        "10:30",
        "11:00",
        "11:30",
    ]
    assert await open_starts(client, student, trainer, tuesday) == []

    # Part of the day off.
    part = await client.post(
        f"{STAFF}/exceptions",
        json={
            "on_date": monday.isoformat(),
            "kind": "unavailable",
            "start_time": "10:15",
            "end_time": "11:00",
            "note": "Doctor",
        },
        headers=trainer.headers,
    )
    assert part.status_code == 201, part.text
    assert part.json() == {
        "id": part.json()["id"],
        "on_date": monday.isoformat(),
        "kind": "unavailable",
        "start_time": "10:15",
        "end_time": "11:00",
        "slot_minutes": None,
        "note": "Doctor",
        "booked_sessions": 0,
    }
    assert await open_starts(client, student, trainer, monday) == ["11:00", "11:30"]

    # Extra hours on a day with no weekly hours, in India time.
    extra = await client.post(
        f"{STAFF}/exceptions",
        json={
            "on_date": tuesday.isoformat(),
            "kind": "extra",
            "start_time": "18:00",
            "end_time": "19:30",
            "slot_minutes": 45,
        },
        headers=trainer.headers,
    )
    assert extra.status_code == 201, extra.text
    assert await open_starts(client, student, trainer, tuesday) == ["18:00", "18:45"]
    slots = await client.get(
        f"{API}/counselling/slots",
        params={
            "from": tuesday.isoformat(),
            "to": tuesday.isoformat(),
            "trainer_id": str(trainer.id),
        },
        headers=student.headers,
    )
    assert slots.json()["slots"][0]["starts_at"] == f"{tuesday.isoformat()}T12:30:00Z"
    assert slots.json()["slots"][0]["ends_at"] == f"{tuesday.isoformat()}T13:15:00Z"

    # A session already booked stays booked when the day is then taken off; the
    # trainer is told how many there are.
    booking = await booked(
        client, student, trainer, dt.datetime.combine(monday, dt.time(11, 0), IST)
    )
    whole = await client.put(
        f"{STAFF}/exceptions/{part.json()['id']}",
        json={"on_date": monday.isoformat(), "kind": "unavailable"},
        headers=trainer.headers,
    )
    assert whole.status_code == 200, whole.text
    assert whole.json()["start_time"] is None and whole.json()["booked_sessions"] == 1
    assert await open_starts(client, student, trainer, monday) == []
    mine = await client.get(f"{API}/counselling/bookings/{booking['id']}", headers=student.headers)
    assert mine.json()["status"] == "booked"

    listed = await client.get(f"{STAFF}/exceptions", headers=trainer.headers)
    assert [(e["on_date"], e["kind"]) for e in listed.json()["items"]] == [
        (monday.isoformat(), "unavailable"),
        (tuesday.isoformat(), "extra"),
    ]
    only = await client.get(
        f"{STAFF}/exceptions", params={"from": tuesday.isoformat()}, headers=trainer.headers
    )
    assert [e["kind"] for e in only.json()["items"]] == ["extra"]

    today = dt.datetime.now(IST).date()
    bad: list[dict[str, Any]] = [
        {"on_date": (today - dt.timedelta(days=2)).isoformat(), "kind": "unavailable"},
        {"on_date": (today + dt.timedelta(days=500)).isoformat(), "kind": "unavailable"},
        {"on_date": monday.isoformat(), "kind": "unavailable", "start_time": "10:00"},
        {
            "on_date": monday.isoformat(),
            "kind": "unavailable",
            "start_time": "11:00",
            "end_time": "10:00",
        },
        {"on_date": monday.isoformat(), "kind": "unavailable", "slot_minutes": 30},
        {"on_date": monday.isoformat(), "kind": "extra"},
        {
            "on_date": monday.isoformat(),
            "kind": "extra",
            "start_time": "10:00",
            "end_time": "11:00",
        },
        {
            "on_date": monday.isoformat(),
            "kind": "extra",
            "start_time": "10:00",
            "end_time": "10:50",
            "slot_minutes": 30,
        },
    ]
    for body in bad:
        response = await client.post(f"{STAFF}/exceptions", json=body, headers=trainer.headers)
        assert response.status_code == 422, body
        assert code(response) == "invalid_exception", body
    for body in (
        {"on_date": monday.isoformat(), "kind": "holiday"},
        {"on_date": "someday", "kind": "unavailable"},
        {"on_date": monday.isoformat(), "kind": "unavailable", "note": "x" * 201},
        {"on_date": monday.isoformat(), "kind": "unavailable", "trainer_id": str(uuid.uuid4())},
    ):
        response = await client.post(f"{STAFF}/exceptions", json=body, headers=trainer.headers)
        assert response.status_code == 422 and code(response) == "validation_error", body

    removed = await client.delete(
        f"{STAFF}/exceptions/{part.json()['id']}", headers=trainer.headers
    )
    assert removed.status_code == 204
    assert await open_starts(client, student, trainer, monday) == ["10:00", "10:30", "11:30"]
    again = await client.delete(f"{STAFF}/exceptions/{part.json()['id']}", headers=trainer.headers)
    assert again.status_code == 404

    # The note is free text: it is not in the audit log.
    rows = await audit_rows(admin_db, trainer, "availability_exception.added")
    assert len(rows) == 2 and "Doctor" not in json.dumps(rows, default=str)
    assert rows[0]["details"] == {
        "trainer_id": str(trainer.id),
        "on_date": monday.isoformat(),
        "kind": "unavailable",
        "whole_day": False,
    }


# --- Bookings -----------------------------------------------------------------------------


async def test_a_trainer_manages_only_the_sessions_booked_with_them(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    asha = await make_trainer(world, admin_db)
    binod = await make_trainer(world, admin_db, name="Binod Trainer")
    student = await world.user("student", full_name="Ravi Student")
    await world.enroll(student, "spoken-english", fee=0)
    await admin_db.execute(
        "update app.profiles set phone = '+919876543210' where id = $1", student.id
    )
    s1, s2, s3 = await slots_after(admin_db, asha, DAY, 3)
    await admin_db.execute(
        "update app.settings set value = 5 where key in "
        "('counselling_max_upcoming', 'counselling_max_per_week')"
    )
    first = await booked(client, student, asha, s1, topic="HR round practice")
    second = await booked(client, student, asha, s2)
    third = await booked(client, student, asha, s3)

    mine = await client.get(f"{STAFF}/bookings", headers=asha.headers)
    assert mine.status_code == 200, mine.text
    assert mine.json()["page"] == {"total": 3, "limit": 25, "offset": 0}
    assert [b["id"] for b in mine.json()["items"]] == [third["id"], second["id"], first["id"]]
    assert mine.json()["items"][2] == {
        "id": first["id"],
        "student_id": str(student.id),
        "student_name": "Ravi Student",
        "starts_at": iso(s1),
        "ends_at": iso(s1 + dt.timedelta(minutes=30)),
        "status": "booked",
        "topic": "HR round practice",
        "cancel_reason": None,
        "cancelled_by": None,
        "reschedule_count": 0,
        "created_at": mine.json()["items"][2]["created_at"],
    }
    # The name only: no way to contact the student.
    assert student.email not in mine.text and "9876543210" not in mine.text
    paged = await client.get(
        f"{STAFF}/bookings", params={"limit": 1, "offset": 5}, headers=asha.headers
    )
    assert paged.json() == {"items": [], "page": {"total": 3, "limit": 1, "offset": 5}}

    # Another trainer: sees nothing, and cannot touch them.
    theirs = await client.get(f"{STAFF}/bookings", headers=binod.headers)
    assert theirs.json() == {"items": [], "page": {"total": 0, "limit": 25, "offset": 0}}
    for path, body in (("cancel", {"reason": "Mine now"}), ("outcome", {"status": "no_show"})):
        response = await client.post(
            f"{STAFF}/bookings/{first['id']}/{path}", json=body, headers=binod.headers
        )
        assert response.status_code == 404, path
        assert code(response) == "not_found"
    assert (
        await admin_db.fetchval(
            "select status::text from app.bookings where id = $1", uuid.UUID(first["id"])
        )
        == "booked"
    )

    # Cancelling needs a reason, and the student is shown it without the link.
    for body in (
        {},
        {"reason": ""},
        {"reason": "   "},
        {"reason": "x" * 501},
        {"reason": "ok", "by": "admin"},
    ):
        response = await client.post(
            f"{STAFF}/bookings/{first['id']}/cancel", json=body, headers=asha.headers
        )
        assert response.status_code == 422, body
    cancelled = await client.post(
        f"{STAFF}/bookings/{first['id']}/cancel",
        json={"reason": "I am unwell today"},
        headers=asha.headers,
    )
    assert cancelled.status_code == 200, cancelled.text
    assert (
        cancelled.json()["status"] == "cancelled" and cancelled.json()["cancelled_by"] == "trainer"
    )
    seen = await client.get(f"{API}/counselling/bookings/{first['id']}", headers=student.headers)
    assert seen.json()["status"] == "cancelled" and seen.json()["cancelled_by"] == "trainer"
    assert (
        seen.json()["cancel_reason"] == "I am unwell today" and seen.json()["meeting_url"] is None
    )
    twice = await client.post(
        f"{STAFF}/bookings/{first['id']}/cancel", json={"reason": "Again"}, headers=asha.headers
    )
    assert twice.status_code == 409 and code(twice) == "booking_state"
    rows = await audit_rows(admin_db, asha, "booking.cancelled_by_staff")
    assert [r["entity_id"] for r in rows] == [uuid.UUID(first["id"])]
    assert "unwell" not in json.dumps(rows[0]["details"])

    # The outcome: not before the session starts, not for a cancelled one, and correctable.
    early = await client.post(
        f"{STAFF}/bookings/{second['id']}/outcome",
        json={"status": "completed"},
        headers=asha.headers,
    )
    assert early.status_code == 409 and code(early) == "session_not_started"
    dead = await client.post(
        f"{STAFF}/bookings/{first['id']}/outcome",
        json={"status": "completed"},
        headers=asha.headers,
    )
    assert dead.status_code == 409 and code(dead) == "booking_state"
    for body in (
        {"status": "booked"},
        {"status": "cancelled"},
        {},
        {"status": "completed", "x": 1},
    ):
        response = await client.post(
            f"{STAFF}/bookings/{second['id']}/outcome", json=body, headers=asha.headers
        )
        assert response.status_code == 422, body
    await admin_db.execute(
        "update app.bookings set starts_at = now() - interval '2 hours', "
        "ends_at = now() - interval '90 minutes' where id = $1",
        uuid.UUID(second["id"]),
    )
    done = await client.post(
        f"{STAFF}/bookings/{second['id']}/outcome",
        json={"status": "completed"},
        headers=asha.headers,
    )
    assert done.status_code == 200 and done.json()["status"] == "completed"
    corrected = await client.post(
        f"{STAFF}/bookings/{second['id']}/outcome", json={"status": "no_show"}, headers=asha.headers
    )
    assert corrected.status_code == 200 and corrected.json()["status"] == "no_show"
    assert [r["details"] for r in await audit_rows(admin_db, asha, "booking.outcome_set")] == [
        {"status": "completed"},
        {"status": "no_show"},
    ]

    # Filters.
    by_status = await client.get(
        f"{STAFF}/bookings", params={"status": "cancelled"}, headers=asha.headers
    )
    assert [b["id"] for b in by_status.json()["items"]] == [first["id"]]
    day = s3.astimezone(IST).date().isoformat()
    by_day = await client.get(
        f"{STAFF}/bookings", params={"from": day, "to": day}, headers=asha.headers
    )
    assert third["id"] in [b["id"] for b in by_day.json()["items"]]
    assert all(
        dt.datetime.fromisoformat(b["starts_at"]).astimezone(IST).date().isoformat() == day
        for b in by_day.json()["items"]
    )
    bad = await client.get(f"{STAFF}/bookings", params={"status": "deleted"}, headers=asha.headers)
    assert bad.status_code == 422

    # A student cannot record an outcome or cancel through the staff route.
    response = await client.post(
        f"{STAFF}/bookings/{third['id']}/outcome",
        json={"status": "completed"},
        headers=student.headers,
    )
    assert response.status_code == 403


async def test_admins_see_and_export_every_booking(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    asha = await make_trainer(world, admin_db)
    binod = await make_trainer(world, admin_db, name="Binod Trainer")
    admin = await world.user("admin")
    ravi = await world.user("student", full_name="=cmd|' /C calc'!A0")
    await world.enroll(ravi, "spoken-english", fee=0)
    await admin_db.execute("update app.profiles set phone = '+919876543210' where id = $1", ravi.id)
    sita = await student_on_device(world, fee=0)
    (a1,) = await slots_after(admin_db, asha, DAY)
    (b1,) = await slots_after(admin_db, binod, 2 * DAY)
    one = await booked(client, ravi, asha, a1, topic='@SUM(1+1)*cmd|" /C calc"!A0')
    two = await booked(client, sita, binod, b1, topic="Plain, with a comma")

    page = await client.get(
        f"{ADMIN}/bookings", params={"trainer_id": str(asha.id)}, headers=admin.headers
    )
    assert page.status_code == 200, page.text
    assert page.json()["page"]["total"] == 1
    item = page.json()["items"][0]
    assert item["id"] == one["id"] and item["student_email"] == ravi.email
    assert item["student_phone"] == "+919876543210" and item["trainer_name"] == "Asha Trainer"
    assert item["starts_at"] == iso(a1)
    # The link is not part of the list, even for an admin.
    assert meeting_link(asha) not in page.text

    by_student = await client.get(
        f"{ADMIN}/bookings", params={"student_id": str(sita.id)}, headers=admin.headers
    )
    assert [b["id"] for b in by_student.json()["items"]] == [two["id"]]
    everything = await client.get(f"{ADMIN}/bookings", params={"limit": 100}, headers=admin.headers)
    assert {one["id"], two["id"]} <= {b["id"] for b in everything.json()["items"]} or (
        everything.json()["page"]["total"] > 100
    )
    none = await client.get(
        f"{ADMIN}/bookings",
        params={"trainer_id": str(asha.id), "status": "no_show"},
        headers=admin.headers,
    )
    assert none.json() == {"items": [], "page": {"total": 0, "limit": 25, "offset": 0}}
    for params in ({"status": "x"}, {"trainer_id": "x"}, {"from": "x"}, {"limit": 101}):
        response = await client.get(f"{ADMIN}/bookings", params=params, headers=admin.headers)
        assert response.status_code == 422, params

    # An admin cancels any booking through the staff route; the student is told who.
    cancelled = await client.post(
        f"{STAFF}/bookings/{two['id']}/cancel",
        json={"reason": "Trainer on leave"},
        headers=admin.headers,
    )
    assert cancelled.status_code == 200 and cancelled.json()["cancelled_by"] == "admin"
    assert len(await audit_rows(admin_db, admin, "booking.cancelled_by_staff")) == 1

    # The export: admins only, and no cell a spreadsheet would run.
    for actor in (asha, ravi):
        response = await client.get(f"{ADMIN}/bookings/export.csv", headers=actor.headers)
        assert response.status_code == 403
        assert ravi.email not in response.text
    export = await client.get(
        f"{ADMIN}/bookings/export.csv", params={"trainer_id": str(asha.id)}, headers=admin.headers
    )
    assert export.status_code == 200, export.text
    assert export.headers["content-type"] == "text/csv; charset=utf-8"
    assert "attachment" in export.headers["content-disposition"]
    assert export.headers["cache-control"] == "no-store"
    rows = list(csv.reader(io.StringIO(export.text)))
    assert rows[0][:5] == ["Date and time (IST)", "Ends (IST)", "Status", "Trainer", "Student"]
    assert len(rows) == 2
    row = dict(zip(rows[0], rows[1], strict=True))
    assert row["Date and time (IST)"] == a1.astimezone(IST).strftime("%Y-%m-%d %H:%M")
    assert row["Student"] == "'=cmd|' /C calc'!A0"
    assert row["Topic"] == '\'@SUM(1+1)*cmd|" /C calc"!A0'
    assert row["Phone"] == "'+919876543210"
    assert row["Email"] == ravi.email and row["Status"] == "booked"
    for cells in rows[1:]:
        assert not any(cell.startswith(("=", "+", "-", "@", "\t", "\r")) for cell in cells)
    exported = await audit_rows(admin_db, admin, "bookings.exported")
    assert exported[-1]["details"] == {"rows": 1}

    whole = await client.get(
        f"{ADMIN}/bookings/export.csv", params={"status": "cancelled"}, headers=admin.headers
    )
    lines = list(csv.reader(io.StringIO(whole.text)))
    mine = [line for line in lines if "Trainer on leave" in line]
    assert len(mine) == 1 and "admin" in mine[0]


async def test_a_blocked_trainer_loses_their_routes(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    student = await student_on_device(world, fee=0)
    (slot,) = await slots_after(admin_db, trainer, DAY)
    await admin_db.execute("update app.profiles set status = 'blocked' where id = $1", trainer.id)
    for path in ("profile", "availability", "exceptions", "bookings"):
        response = await client.get(f"{STAFF}/{path}", headers=trainer.headers)
        assert response.status_code == 403 and code(response) == "account_blocked"
    # And students can no longer book them.
    response = await book(client, student, trainer, slot)
    assert response.status_code == 409 and code(response) == "slot_not_available"
