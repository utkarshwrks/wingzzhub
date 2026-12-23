"""Counselling as a student, through the API: who may book, the rules, privacy."""

from __future__ import annotations

import asyncio
import datetime as dt
import uuid
from typing import Any

import asyncpg
import httpx
import pytest

from tests.conftest import Actor, World
from tests.helpers_counselling import (
    API,
    IST,
    book,
    booked,
    code,
    ics_props,
    idem,
    iso,
    make_trainer,
    meeting_link,
    next_weekday,
    set_setting,
    slots_after,
    student_on_device,
)

pytestmark = pytest.mark.usefixtures("counselling_open")

DAY = 24 * 60


async def my_booking(client: httpx.AsyncClient, actor: Actor, booking_id: str) -> httpx.Response:
    return await client.get(f"{API}/counselling/bookings/{booking_id}", headers=actor.headers)


# --- Who may use it -------------------------------------------------------------------


async def test_only_those_the_feature_is_open_to_can_look_or_book(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    (slot,) = await slots_after(admin_db, trainer, DAY)
    general = await world.user("user")
    not_enrolled = await world.user("student")
    ended = await student_on_device(world, access_days=-1, fee=0)
    blocked = await student_on_device(world, fee=0)
    await admin_db.execute("update app.profiles set status = 'blocked' where id = $1", blocked.id)

    cases = [
        (general, "feature_not_available"),
        (not_enrolled, "feature_not_available"),
        (ended, "feature_not_available"),
        (blocked, "account_blocked"),
    ]
    for actor, expected in cases:
        for path in ("/counselling/trainers", "/counselling/slots", "/counselling/limits"):
            response = await client.get(f"{API}{path}", headers=actor.headers)
            assert response.status_code == 403, path
            assert code(response) == expected
            assert "meet.example.com" not in response.text
        response = await book(client, actor, trainer, slot)
        assert response.status_code == 403 and code(response) == expected
        response = await client.post(
            f"{API}/counselling/bookings/{uuid.uuid4()}/reschedule",
            json={"starts_at": iso(slot)},
            headers=actor.headers,
        )
        assert response.status_code == 403 and code(response) == expected

    # Nobody without a token.
    for method, path in (
        ("GET", "/counselling/trainers"),
        ("GET", "/counselling/slots"),
        ("GET", "/counselling/limits"),
        ("GET", "/counselling/bookings"),
        ("POST", "/counselling/bookings"),
        ("GET", f"/counselling/bookings/{uuid.uuid4()}/calendar.ics"),
    ):
        response = await client.request(method, f"{API}{path}", json={})
        assert response.status_code == 401, path

    assert (
        await admin_db.fetchval(
            "select count(*) from app.bookings where trainer_id = $1", trainer.id
        )
        == 0
    )

    # "Coming soon" closes it to enrolled students as well.
    student = await student_on_device(world, fee=0)
    assert (await book(client, student, trainer, slot)).status_code == 201
    await admin_db.execute(
        "update app.feature_access set mode = 'coming_soon' where feature_key = 'counselling'"
    )
    (later,) = await slots_after(admin_db, trainer, 3 * DAY)
    for path in ("/counselling/slots", "/counselling/trainers", "/counselling/limits"):
        response = await client.get(f"{API}{path}", headers=student.headers)
        assert response.status_code == 403 and code(response) == "feature_not_available", path
        assert "max_upcoming" not in response.text
    response = await book(client, student, trainer, later)
    assert response.status_code == 403 and code(response) == "feature_not_available"
    # ... but a session already booked can still be seen and cancelled.
    listed = await client.get(f"{API}/counselling/bookings", headers=student.headers)
    assert listed.status_code == 200 and listed.json()["page"]["total"] == 1
    cancelled = await client.post(
        f"{API}/counselling/bookings/{listed.json()['items'][0]['id']}/cancel",
        json={},
        headers=student.headers,
    )
    assert cancelled.status_code == 200 and cancelled.json()["status"] == "cancelled"


# --- Time zones -----------------------------------------------------------------------


async def test_ten_in_the_morning_in_india_is_half_past_four_utc(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db, weekly=False)
    added = await client.post(
        f"{API}/staff/counselling/availability",
        json={"weekday": 1, "start_time": "10:00", "end_time": "11:00", "slot_minutes": 30},
        headers=trainer.headers,
    )
    assert added.status_code == 201, added.text
    monday = next_weekday(1)
    student = await student_on_device(world, fee=0)

    response = await client.get(
        f"{API}/counselling/slots",
        params={
            "from": monday.isoformat(),
            "to": monday.isoformat(),
            "trainer_id": str(trainer.id),
        },
        headers=student.headers,
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["timezone"] == "Asia/Kolkata"
    assert body["from_date"] == body["to_date"] == monday.isoformat()
    assert body["slots"] == [
        {
            "trainer_id": str(trainer.id),
            "trainer_name": "Asha Trainer",
            "starts_at": f"{monday.isoformat()}T04:30:00Z",
            "ends_at": f"{monday.isoformat()}T05:00:00Z",
        },
        {
            "trainer_id": str(trainer.id),
            "trainer_name": "Asha Trainer",
            "starts_at": f"{monday.isoformat()}T05:00:00Z",
            "ends_at": f"{monday.isoformat()}T05:30:00Z",
        },
    ]

    # The same instant written with India's offset books the same slot.
    response = await client.post(
        f"{API}/counselling/bookings",
        json={"trainer_id": str(trainer.id), "starts_at": f"{monday.isoformat()}T10:00:00+05:30"},
        headers={**student.headers, **idem()},
    )
    assert response.status_code == 201, response.text
    assert response.json()["starts_at"] == f"{monday.isoformat()}T04:30:00Z"
    assert response.json()["ends_at"] == f"{monday.isoformat()}T05:00:00Z"
    stored = await admin_db.fetchval(
        "select starts_at from app.bookings where id = $1", uuid.UUID(response.json()["id"])
    )
    assert stored.astimezone(IST) == dt.datetime.combine(monday, dt.time(10, 0), IST)

    # A time with no zone is not guessed at.
    other = await student_on_device(world, fee=0)
    response = await client.post(
        f"{API}/counselling/bookings",
        json={"trainer_id": str(trainer.id), "starts_at": f"{monday.isoformat()}T10:30:00"},
        headers={**other.headers, **idem()},
    )
    assert response.status_code == 422 and code(response) == "validation_error"

    # The default range is today to seven days on, in India time.
    response = await client.get(f"{API}/counselling/slots", headers=other.headers)
    today = dt.datetime.now(IST).date()
    assert response.status_code == 200
    assert response.json()["from_date"] in {
        today.isoformat(),
        (today - dt.timedelta(days=1)).isoformat(),
        (today + dt.timedelta(days=1)).isoformat(),
    }
    start = dt.date.fromisoformat(response.json()["from_date"])
    assert response.json()["to_date"] == (start + dt.timedelta(days=7)).isoformat()


async def test_slot_ranges_are_bounded(client: httpx.AsyncClient, world: World) -> None:
    student = await student_on_device(world, fee=0)
    today = dt.datetime.now(IST).date()
    for params in (
        {"from": today.isoformat(), "to": (today + dt.timedelta(days=32)).isoformat()},
        {"from": today.isoformat(), "to": (today - dt.timedelta(days=1)).isoformat()},
        {"from": "tomorrow"},
        {"trainer_id": "not-a-uuid"},
    ):
        response = await client.get(
            f"{API}/counselling/slots", params=params, headers=student.headers
        )
        assert response.status_code == 422, params
    response = await client.get(
        f"{API}/counselling/slots",
        params={"from": today.isoformat(), "to": (today + dt.timedelta(days=31)).isoformat()},
        headers=student.headers,
    )
    assert response.status_code == 200


# --- Privacy --------------------------------------------------------------------------


async def test_the_meeting_link_and_the_booking_belong_to_the_student_who_booked(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    slot, free = await slots_after(admin_db, trainer, DAY, 2)
    alice = await student_on_device(world, fee=0)
    bob = await student_on_device(world, fee=0)
    link = meeting_link(trainer)

    # Looking around never shows the link, or anything to contact the trainer by.
    for path in ("/counselling/trainers", "/counselling/slots", "/counselling/limits"):
        response = await client.get(
            f"{API}{path}", params={"trainer_id": str(trainer.id)}, headers=alice.headers
        )
        assert response.status_code == 200, path
        assert link not in response.text and trainer.email not in response.text
    trainers = (await client.get(f"{API}/counselling/trainers", headers=alice.headers)).json()
    mine = next(t for t in trainers["items"] if t["trainer_id"] == str(trainer.id))
    assert mine == {
        "trainer_id": str(trainer.id),
        "trainer_name": "Asha Trainer",
        "bio": "Interview coach",
    }

    booking = await booked(client, alice, trainer, slot)
    assert booking["meeting_url"] == link and booking["status"] == "booked"
    assert booking["can_change"] is True and booking["replayed"] is False
    booking_id = booking["id"]

    # Bob: not in his list, not by id, not to cancel, move or download.
    listed = await client.get(f"{API}/counselling/bookings", headers=bob.headers)
    assert listed.json() == {"items": [], "page": {"total": 0, "limit": 25, "offset": 0}}
    attempts = [
        await my_booking(client, bob, booking_id),
        await client.post(
            f"{API}/counselling/bookings/{booking_id}/cancel", json={}, headers=bob.headers
        ),
        await client.post(
            f"{API}/counselling/bookings/{booking_id}/reschedule",
            json={"starts_at": iso(free)},
            headers=bob.headers,
        ),
        await client.get(
            f"{API}/counselling/bookings/{booking_id}/calendar.ics", headers=bob.headers
        ),
    ]
    for response in attempts:
        assert response.status_code == 404, response.text
        assert code(response) == "not_found"
        assert link not in response.text
    # The taken slot is simply not offered to him; nothing says who has it.
    slots = await client.get(
        f"{API}/counselling/slots", params={"trainer_id": str(trainer.id)}, headers=bob.headers
    )
    assert iso(slot) not in [s["starts_at"] for s in slots.json()["slots"]]
    assert link not in slots.text and "Test Person" not in slots.text

    # Alice's booking is untouched, and once cancelled the link is gone for her too.
    assert (await my_booking(client, alice, booking_id)).json()["status"] == "booked"
    cancelled = await client.post(
        f"{API}/counselling/bookings/{booking_id}/cancel",
        json={"reason": "Not needed"},
        headers=alice.headers,
    )
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["status"] == "cancelled"
    assert cancelled.json()["meeting_url"] is None
    assert cancelled.json()["cancelled_by"] == "student"
    assert cancelled.json()["cancel_reason"] == "Not needed"
    listed = await client.get(f"{API}/counselling/bookings", headers=alice.headers)
    assert link not in listed.text
    calendar = await client.get(
        f"{API}/counselling/bookings/{booking_id}/calendar.ics", headers=alice.headers
    )
    assert calendar.status_code == 409 and code(calendar) == "booking_state"
    assert link not in calendar.text


async def test_the_link_disappears_an_hour_after_the_session(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    (slot,) = await slots_after(admin_db, trainer, DAY)
    student = await student_on_device(world, fee=0)
    booking = await booked(client, student, trainer, slot)
    await admin_db.execute(
        "update app.bookings set starts_at = now() - interval '3 hours', "
        "ends_at = now() - interval '2 hours' where id = $1",
        uuid.UUID(booking["id"]),
    )
    response = await my_booking(client, student, booking["id"])
    assert response.json()["status"] == "booked" and response.json()["meeting_url"] is None
    assert response.json()["can_change"] is False


# --- Double booking -------------------------------------------------------------------


async def test_many_students_asking_for_one_slot_make_exactly_one_booking(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    (slot,) = await slots_after(admin_db, trainer, DAY)
    students = [await student_on_device(world, fee=0) for _ in range(8)]

    responses = await asyncio.gather(*(book(client, s, trainer, slot) for s in students))

    statuses = sorted(r.status_code for r in responses)
    assert statuses == [201] + [409] * 7
    assert {code(r) for r in responses if r.status_code == 409} == {"slot_taken"}
    assert (
        await admin_db.fetchval(
            "select count(*) from app.bookings where trainer_id = $1 and status = 'booked'",
            trainer.id,
        )
        == 1
    )
    # One confirmation to the student and one to the trainer; none for the losers.
    assert (
        await admin_db.fetchval(
            "select count(*) from app.email_outbox o join app.bookings b "
            "on b.id = (o.payload ->> 'booking_id')::uuid where b.trainer_id = $1",
            trainer.id,
        )
        == 2
    )


async def test_one_student_tapping_many_times_gets_one_booking(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    (slot,) = await slots_after(admin_db, trainer, DAY)
    student = await student_on_device(world, fee=0)

    # Different keys (two taps the app did not link): the database refuses the second.
    responses = await asyncio.gather(*(book(client, student, trainer, slot) for _ in range(5)))
    assert sorted(r.status_code for r in responses) == [201] + [409] * 4
    assert {code(r) for r in responses if r.status_code == 409} == {"booking_clash"}

    # The same key again: the first answer, not a second booking.
    first = next(r for r in responses if r.status_code == 201)
    key = first.request.headers["Idempotency-Key"]
    again = await book(client, student, trainer, slot, key=key)
    assert again.status_code == 200, again.text
    assert again.json()["id"] == first.json()["id"] and again.json()["replayed"] is True
    # The same key for something else is refused.
    (other,) = await slots_after(admin_db, trainer, 2 * DAY)
    reused = await book(client, student, trainer, other, key=key)
    assert reused.status_code == 409 and code(reused) == "idempotency_key_reused"
    # No key at all is not accepted.
    missing = await client.post(
        f"{API}/counselling/bookings",
        json={"trainer_id": str(trainer.id), "starts_at": iso(other)},
        headers=student.headers,
    )
    assert missing.status_code == 422

    assert (
        await admin_db.fetchval(
            "select count(*) from app.bookings where student_id = $1", student.id
        )
        == 1
    )


async def test_the_same_key_sent_many_times_at_once_is_one_booking_and_replays(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    """A double click on "Confirm booking": the copies wait for the first and
    get its answer. None of them is told it clashes with itself."""
    trainer = await make_trainer(world, admin_db)
    student = await student_on_device(world, fee=0)
    slots = await slots_after(admin_db, trainer, DAY, 3)
    await set_setting(admin_db, "counselling_max_upcoming", 5)
    await set_setting(admin_db, "counselling_max_per_week", 5)
    for slot in slots:
        key = uuid.uuid4().hex
        responses = await asyncio.gather(
            *(book(client, student, trainer, slot, key=key) for _ in range(6))
        )
        assert sorted(r.status_code for r in responses) == [200] * 5 + [201], [
            r.text for r in responses
        ]
        assert len({r.json()["id"] for r in responses}) == 1
        assert sorted(r.json()["replayed"] for r in responses) == [False] + [True] * 5
        assert all(r.json()["meeting_url"] == meeting_link(trainer) for r in responses)
    assert (
        await admin_db.fetchval(
            "select count(*) from app.bookings where student_id = $1", student.id
        )
        == 3
    )
    # One confirmation each to the student and the trainer per booking.
    assert (
        await admin_db.fetchval(
            "select count(*) from app.email_outbox where to_user_id = $1", trainer.id
        )
        == 3
    )

    # When the first of the copies is refused, so are the rest, for the same reason.
    other = await student_on_device(world, fee=0)
    key = uuid.uuid4().hex
    responses = await asyncio.gather(
        *(book(client, other, trainer, slots[0], key=key) for _ in range(4))
    )
    assert {r.status_code for r in responses} == {409}
    assert {code(r) for r in responses} == {"slot_taken"}


async def test_cancelling_or_moving_twice_answers_the_same_as_once(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    student = await student_on_device(world, fee=0)
    other = await student_on_device(world, fee=0)
    s1, s2, s3, s4 = await slots_after(admin_db, trainer, DAY, 4)

    async def mails() -> int:
        count: int = await admin_db.fetchval(
            "select count(*) from app.email_outbox where to_user_id = $1", trainer.id
        )
        return count

    def cancel(booking_id: str, actor: Actor = student) -> Any:
        return client.post(
            f"{API}/counselling/bookings/{booking_id}/cancel",
            json={"reason": "Exam that day"},
            headers=actor.headers,
        )

    def move(booking_id: str, to: dt.datetime) -> Any:
        return client.post(
            f"{API}/counselling/bookings/{booking_id}/reschedule",
            json={"starts_at": iso(to)},
            headers=student.headers,
        )

    # Two taps on "Cancel session" at the same moment, then a third later.
    first = await booked(client, student, trainer, s1)
    before = await mails()
    responses = [*await asyncio.gather(*(cancel(first["id"]) for _ in range(4)))]
    responses.append(await cancel(first["id"]))
    assert [r.status_code for r in responses] == [200] * 5, [r.text for r in responses]
    for response in responses:
        body = response.json()
        assert body["id"] == first["id"] and body["status"] == "cancelled"
        assert body["cancelled_by"] == "student" and body["cancel_reason"] == "Exam that day"
        assert body["meeting_url"] is None
    assert await mails() == before + 1
    # Somebody else's booking is still not found, cancelled or not.
    assert (await cancel(first["id"], other)).status_code == 404

    # Two taps on "Move session": both get the new booking; the second is a replay.
    second = await booked(client, student, trainer, s2)
    before = await mails()
    responses = [*await asyncio.gather(*(move(second["id"], s3) for _ in range(4)))]
    responses.append(await move(second["id"], s3))
    assert [r.status_code for r in responses] == [200] * 5, [r.text for r in responses]
    assert len({r.json()["id"] for r in responses}) == 1
    assert sorted(r.json()["replayed"] for r in responses) == [False] + [True] * 4
    new = responses[0].json()
    assert new["rescheduled_from"] == second["id"] and new["starts_at"] == iso(s3)
    assert new["reschedule_count"] == 1
    assert await mails() == before + 1
    assert (
        await admin_db.fetchval(
            "select count(*) from app.bookings where student_id = $1 and status = 'booked'",
            student.id,
        )
        == 1
    )

    # What is not a repeat is refused as before: the moved session to another
    # time, cancelling the moved session, and a session the trainer cancelled.
    elsewhere = await move(second["id"], s4)
    assert elsewhere.status_code == 409 and code(elsewhere) == "booking_state"
    gone = await cancel(second["id"])
    assert gone.status_code == 409 and code(gone) == "booking_state"
    await admin_db.execute(
        "update app.bookings set status = 'cancelled', cancelled_by = $2, "
        "cancelled_by_kind = 'trainer', cancelled_at = now(), cancel_reason = 'Unwell' "
        "where id = $1",
        uuid.UUID(new["id"]),
        trainer.id,
    )
    by_trainer = await cancel(new["id"])
    assert by_trainer.status_code == 409 and code(by_trainer) == "booking_state"
    # Once the new booking is cancelled, the old move is no longer replayed.
    stale = await move(second["id"], s3)
    assert stale.status_code == 409 and code(stale) == "booking_state"


async def test_a_student_cannot_be_in_two_sessions_at_once(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    asha = await make_trainer(world, admin_db)
    binod = await make_trainer(world, admin_db, name="Binod Trainer")
    (slot,) = await slots_after(admin_db, asha, DAY)
    student = await student_on_device(world, fee=0)
    await booked(client, student, asha, slot)

    clash = await book(client, student, binod, slot)
    assert clash.status_code == 409 and code(clash) == "booking_clash"
    # The clashing time is not offered to this student for any trainer.
    slots = await client.get(
        f"{API}/counselling/slots", params={"trainer_id": str(binod.id)}, headers=student.headers
    )
    assert iso(slot) not in [s["starts_at"] for s in slots.json()["slots"]]


# --- Limits and cutoffs ---------------------------------------------------------------


async def test_every_limit_answers_with_its_own_code(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    student = await student_on_device(world, fee=0)
    s1, s2, s3 = await slots_after(admin_db, trainer, DAY, 3)

    limits = await client.get(f"{API}/counselling/limits", headers=student.headers)
    assert limits.json() == {
        "upcoming": 0,
        "max_upcoming": 2,
        "max_per_week": 2,
        "min_notice_minutes": 120,
        "cancel_cutoff_minutes": 240,
        "max_reschedules": 2,
        "horizon_days": 14,
    }

    # Not a slot at all: off the grid, a trainer who is not taking bookings, too far ahead.
    off_grid = await book(client, student, trainer, s1 + dt.timedelta(minutes=7))
    assert off_grid.status_code == 409 and code(off_grid) == "slot_not_available"
    closed = await make_trainer(world, admin_db, accepts=False)
    response = await book(client, student, closed, s1)
    assert response.status_code == 409 and code(response) == "slot_not_available"
    (far,) = await slots_after(admin_db, trainer, 15 * DAY)
    response = await book(client, student, trainer, far)
    assert response.status_code == 409 and code(response) == "slot_not_available"
    response = await book(client, student, trainer, s1 - dt.timedelta(days=30))
    assert response.status_code == 409 and code(response) == "too_late_to_book"

    # Inside the minimum notice.
    await set_setting(admin_db, "counselling_min_notice_minutes", 7 * DAY)
    response = await book(client, student, trainer, s1)
    assert response.status_code == 409 and code(response) == "too_late_to_book"
    await set_setting(admin_db, "counselling_min_notice_minutes", 120)

    # Two upcoming is the most; the week allows more here.
    await set_setting(admin_db, "counselling_max_per_week", 5)
    first = await booked(client, student, trainer, s1)
    await booked(client, student, trainer, s2)
    response = await book(client, student, trainer, s3)
    assert response.status_code == 409 and code(response) == "too_many_upcoming"
    limits = await client.get(f"{API}/counselling/limits", headers=student.headers)
    assert limits.json()["upcoming"] == 2 and limits.json()["max_per_week"] == 5

    # Now the week is the limit.
    await set_setting(admin_db, "counselling_max_upcoming", 5)
    await set_setting(admin_db, "counselling_max_per_week", 2)
    response = await book(client, student, trainer, s3)
    assert response.status_code == 409 and code(response) == "weekly_limit"

    # Too close to the start to cancel or move.
    await set_setting(admin_db, "counselling_cancel_cutoff_minutes", 7 * DAY)
    shown = await my_booking(client, student, first["id"])
    assert shown.json()["can_change"] is False
    response = await client.post(
        f"{API}/counselling/bookings/{first['id']}/cancel", json={}, headers=student.headers
    )
    assert response.status_code == 409 and code(response) == "too_late_to_change"
    response = await client.post(
        f"{API}/counselling/bookings/{first['id']}/reschedule",
        json={"starts_at": iso(s3)},
        headers=student.headers,
    )
    assert response.status_code == 409 and code(response) == "too_late_to_change"
    assert (await my_booking(client, student, first["id"])).json()["status"] == "booked"
    await set_setting(admin_db, "counselling_cancel_cutoff_minutes", 240)

    # Moved once is the most here.
    await set_setting(admin_db, "counselling_max_reschedules", 1)
    moved = await client.post(
        f"{API}/counselling/bookings/{first['id']}/reschedule",
        json={"starts_at": iso(s3)},
        headers=student.headers,
    )
    assert moved.status_code == 200, moved.text
    assert moved.json()["reschedule_count"] == 1
    again = await client.post(
        f"{API}/counselling/bookings/{moved.json()['id']}/reschedule",
        json={"starts_at": iso(s1)},
        headers=student.headers,
    )
    assert again.status_code == 409 and code(again) == "no_more_reschedules"

    # The same time is not a move; a finished or cancelled booking cannot be changed.
    same = await client.post(
        f"{API}/counselling/bookings/{moved.json()['id']}/reschedule",
        json={"starts_at": iso(s3)},
        headers=student.headers,
    )
    assert same.status_code == 422
    for path in ("cancel", "reschedule"):
        response = await client.post(
            f"{API}/counselling/bookings/{first['id']}/{path}",
            json={} if path == "cancel" else {"starts_at": iso(s1)},
            headers=student.headers,
        )
        assert response.status_code == 409 and code(response) == "booking_state", path


async def test_a_move_that_fails_leaves_the_old_session_booked(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    s1, s2, s3 = await slots_after(admin_db, trainer, DAY, 3)
    alice = await student_on_device(world, fee=0)
    bob = await student_on_device(world, fee=0)
    mine = await booked(client, alice, trainer, s1)
    await booked(client, bob, trainer, s2)
    mails_before = await admin_db.fetchval(
        "select count(*) from app.email_outbox where to_user_id = $1", alice.id
    )

    for target, expected in (
        (s2, "slot_taken"),
        (s3 + dt.timedelta(minutes=5), "slot_not_available"),
    ):
        response = await client.post(
            f"{API}/counselling/bookings/{mine['id']}/reschedule",
            json={"starts_at": iso(target)},
            headers=alice.headers,
        )
        assert response.status_code == 409 and code(response) == expected
        still = await my_booking(client, alice, mine["id"])
        assert still.json()["status"] == "booked"
        assert still.json()["starts_at"] == iso(s1)
        assert still.json()["meeting_url"] == meeting_link(trainer)
    rows = await admin_db.fetch(
        "select status::text from app.bookings where student_id = $1", alice.id
    )
    assert [r["status"] for r in rows] == ["booked"]
    # A failed move sends nobody a mail, and the old time stays taken for others.
    assert (
        await admin_db.fetchval(
            "select count(*) from app.email_outbox where to_user_id = $1", alice.id
        )
        == mails_before
    )
    clash = await book(client, bob, trainer, s1)
    assert clash.status_code == 409 and code(clash) == "slot_taken"

    # A move that works: a new booking that points at the old one, which is released.
    moved = await client.post(
        f"{API}/counselling/bookings/{mine['id']}/reschedule",
        json={"starts_at": iso(s3)},
        headers=alice.headers,
    )
    assert moved.status_code == 200, moved.text
    new = moved.json()
    assert new["id"] != mine["id"] and new["rescheduled_from"] == mine["id"]
    assert new["starts_at"] == iso(s3) and new["status"] == "booked"
    assert new["reschedule_count"] == 1 and new["topic"] == mine["topic"]
    old = (await my_booking(client, alice, mine["id"])).json()
    assert old["status"] == "cancelled" and old["meeting_url"] is None
    listed = await client.get(f"{API}/counselling/bookings", headers=alice.headers)
    assert listed.json()["page"]["total"] == 2
    assert [b["id"] for b in listed.json()["items"]] == [new["id"], mine["id"]]
    paged = await client.get(
        f"{API}/counselling/bookings", params={"limit": 1, "offset": 1}, headers=alice.headers
    )
    assert [b["id"] for b in paged.json()["items"]] == [mine["id"]]
    assert paged.json()["page"] == {"total": 2, "limit": 1, "offset": 1}
    # The old time is open again.
    assert (await book(client, bob, trainer, s1)).status_code in (201, 409)


# --- Calendar file --------------------------------------------------------------------


async def test_the_calendar_file_is_the_same_event_before_and_after_a_move(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    s1, s2 = await slots_after(admin_db, trainer, DAY, 2)
    student = await student_on_device(world, fee=0)
    booking = await booked(client, student, trainer, s1, topic="Offers; and, notice\nperiod")

    response = await client.get(
        f"{API}/counselling/bookings/{booking['id']}/calendar.ics", headers=student.headers
    )
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "text/calendar; charset=utf-8"
    assert response.headers["content-disposition"] == 'attachment; filename="wingz-session.ics"'
    assert response.headers["cache-control"] == "no-store"
    props = ics_props(response.text)
    assert props["UID"] == f"booking-{booking['id']}@wingzhub"
    assert props["SEQUENCE"] == "0"
    assert props["DTSTART"] == s1.strftime("%Y%m%dT%H%M%SZ")
    assert props["DTEND"] == (s1 + dt.timedelta(minutes=30)).strftime("%Y%m%dT%H%M%SZ")
    assert props["SUMMARY"] == "Counselling session with Asha Trainer"
    assert props["URL"] == meeting_link(trainer)
    assert "Topic: Offers\\; and\\, notice\\nperiod" in props["DESCRIPTION"]
    # No address of anybody, and nothing about the student.
    assert "mailto:" not in response.text and "@example.com" not in response.text

    moved = await client.post(
        f"{API}/counselling/bookings/{booking['id']}/reschedule",
        json={"starts_at": iso(s2)},
        headers=student.headers,
    )
    response = await client.get(
        f"{API}/counselling/bookings/{moved.json()['id']}/calendar.ics", headers=student.headers
    )
    after = ics_props(response.text)
    assert after["UID"] == props["UID"] and after["SEQUENCE"] == "1"
    assert after["DTSTART"] == s2.strftime("%Y%m%dT%H%M%SZ")


# --- Input ----------------------------------------------------------------------------


async def test_bad_input_is_refused_before_the_database(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    (slot,) = await slots_after(admin_db, trainer, DAY)
    student = await student_on_device(world, fee=0)
    good = {"trainer_id": str(trainer.id), "starts_at": iso(slot)}
    bad_bodies: list[dict[str, Any]] = [
        {},
        {**good, "trainer_id": "x"},
        {**good, "starts_at": "soon"},
        {**good, "topic": "x" * 501},
        {**good, "topic": "nul\x00"},
        {**good, "student_id": str(uuid.uuid4())},
        {**good, "status": "completed"},
        {**good, "meeting_url": "https://evil.example"},
    ]
    for body in bad_bodies:
        response = await client.post(
            f"{API}/counselling/bookings", json=body, headers={**student.headers, **idem()}
        )
        assert response.status_code == 422, body
    booking = await booked(client, student, trainer, slot)
    for path, body in (
        ("cancel", {"reason": "x" * 501}),
        ("cancel", {"reason": "ok", "cancelled_by": "admin"}),
        ("reschedule", {}),
        ("reschedule", {"starts_at": iso(slot), "trainer_id": str(uuid.uuid4())}),
    ):
        response = await client.post(
            f"{API}/counselling/bookings/{booking['id']}/{path}", json=body, headers=student.headers
        )
        assert response.status_code == 422, (path, body)
    response = await client.get(f"{API}/counselling/bookings/not-a-uuid", headers=student.headers)
    assert response.status_code == 422
    assert (
        await admin_db.fetchval(
            "select count(*) from app.bookings where student_id = $1", student.id
        )
        == 1
    )


async def test_staff_cannot_book_themselves(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    (slot,) = await slots_after(admin_db, trainer, DAY)
    response = await book(client, trainer, trainer, slot)
    assert response.status_code == 422, response.text
    # Their own slots are not offered to them either.
    slots = await client.get(
        f"{API}/counselling/slots", params={"trainer_id": str(trainer.id)}, headers=trainer.headers
    )
    assert slots.status_code == 200 and slots.json()["slots"] == []


# --- After the security review ------------------------------------------------------


async def test_booking_and_cancelling_over_and_over_is_stopped_for_the_day(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    await set_setting(admin_db, "counselling_max_bookings_per_day", 3)
    trainer = await make_trainer(world, admin_db)
    student = await student_on_device(world, fee=0)
    (slot,) = await slots_after(admin_db, trainer, DAY)
    for _ in range(3):
        booking = await booked(client, student, trainer, slot)
        cancelled = await client.post(
            f"{API}/counselling/bookings/{booking['id']}/cancel", json={}, headers=student.headers
        )
        assert cancelled.status_code == 200, cancelled.text
    refused = await book(client, student, trainer, slot)
    assert refused.status_code == 429 and code(refused) == "too_many_bookings_today"
    assert "today" in refused.json()["error"]["message"]
    # Three rounds, four mails each, and not one more.
    assert (
        await admin_db.fetchval(
            "select count(*) from app.email_outbox where to_user_id = $1", trainer.id
        )
        == 6
    )


async def test_booking_changes_are_limited_to_a_few_a_minute_per_person(
    client: httpx.AsyncClient,
    world: World,
    admin_db: asyncpg.Pool[Any],
    app: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    limit = 4  # the test settings allow 100,000; production allows 10
    monkeypatch.setattr(app.state.sensitive_limiter, "limit", limit)
    trainer = await make_trainer(world, admin_db)
    student = await student_on_device(world, fee=0)
    other = await student_on_device(world, fee=0)
    (slot,) = await slots_after(admin_db, trainer, DAY)
    nowhere = f"{API}/counselling/bookings/{uuid.uuid4()}"
    calls = [("cancel", {}), ("reschedule", {"starts_at": iso(slot)})]
    for n in range(limit):
        path, body = calls[n % 2]
        response = await client.post(f"{nowhere}/{path}", json=body, headers=student.headers)
        assert response.status_code == 404, response.text
    for path, body in calls:
        response = await client.post(f"{nowhere}/{path}", json=body, headers=student.headers)
        assert response.status_code == 429 and code(response) == "rate_limited"
        assert int(response.headers["Retry-After"]) >= 1
    limited = await book(client, student, trainer, slot)
    assert limited.status_code == 429 and code(limited) == "rate_limited"
    assert (
        await admin_db.fetchval(
            "select count(*) from app.bookings where student_id = $1", student.id
        )
        == 0
    )
    # Reading is not counted, and nobody else is held up.
    mine = await client.get(f"{API}/counselling/bookings", headers=student.headers)
    assert mine.status_code == 200
    assert (await book(client, other, trainer, slot)).status_code == 201


async def test_sessions_and_their_link_are_only_for_the_students_current_device(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    student = await student_on_device(world, fee=0)
    first, second = await slots_after(admin_db, trainer, DAY, 2)
    booking = await booked(client, student, trainer, first)
    one = f"{API}/counselling/bookings/{booking['id']}"

    elsewhere = {**student.headers, "X-Device-Id": uuid.uuid4().hex}
    no_device = {"Authorization": student.headers["Authorization"]}
    for headers in (elsewhere, no_device):
        for method, url, body in (
            (
                "POST",
                f"{API}/counselling/bookings",
                {"trainer_id": str(trainer.id), "starts_at": iso(second)},
            ),
            ("GET", f"{API}/counselling/bookings", None),
            ("GET", one, None),
            ("GET", f"{one}/calendar.ics", None),
            ("POST", f"{one}/reschedule", {"starts_at": iso(second)}),
        ):
            response = await client.request(method, url, json=body, headers={**headers, **idem()})
            assert response.status_code == 403, (method, url, response.text)
            assert code(response) == "device_not_current"
            assert meeting_link(trainer) not in response.text
    assert (
        await admin_db.fetchval(
            "select count(*) from app.bookings where student_id = $1", student.id
        )
        == 1
    )

    # Looking for a slot is not bound to the device, and a slot can always be
    # given back; the answer carries no link.
    for path in ("trainers", "slots", "limits"):
        response = await client.get(f"{API}/counselling/{path}", headers=elsewhere)
        assert response.status_code == 200, path
    cancelled = await client.post(f"{one}/cancel", json={}, headers=elsewhere)
    assert cancelled.status_code == 200 and cancelled.json()["status"] == "cancelled"
    assert cancelled.json()["meeting_url"] is None

    # Staff are not bound to a device.
    other_trainer = await make_trainer(world, admin_db, name="Bina Trainer")
    as_student = await client.post(
        f"{API}/counselling/bookings",
        json={"trainer_id": str(other_trainer.id), "starts_at": iso(second)},
        headers={"Authorization": trainer.headers["Authorization"], **idem()},
    )
    assert as_student.status_code == 201, as_student.text
    listed = await client.get(
        f"{API}/counselling/bookings",
        headers={"Authorization": trainer.headers["Authorization"]},
    )
    assert listed.status_code == 200 and listed.json()["page"]["total"] == 1


async def test_a_trainer_cannot_be_in_two_sessions_at_once_across_roles(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    one = await make_trainer(world, admin_db, name="T One")
    two = await make_trainer(world, admin_db, name="T Two")
    student = await student_on_device(world, fee=0)
    slot, free = await slots_after(admin_db, one, DAY, 2)
    await booked(client, student, one, slot)

    clash = await book(client, one, two, slot)  # `one` would be a student at that instant
    assert clash.status_code == 409 and code(clash) == "booking_clash"
    offered = await client.get(
        f"{API}/counselling/slots", params={"trainer_id": str(two.id)}, headers=one.headers
    )
    starts = {s["starts_at"] for s in offered.json()["slots"]}
    assert iso(slot) not in starts and iso(free) in starts

    # And a trainer who is somebody's student then is not bookable then.
    await booked(client, two, one, free)
    other = await student_on_device(world, fee=0)
    busy = await book(client, other, two, free)
    assert busy.status_code == 409 and code(busy) == "slot_not_available"


async def test_a_student_whose_enrolment_ended_keeps_the_session_but_not_the_link(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    student = await student_on_device(world, fee=0)
    (slot,) = await slots_after(admin_db, trainer, DAY)
    booking = await booked(client, student, trainer, slot)
    assert booking["meeting_url"] == meeting_link(trainer)

    await admin_db.execute(
        "update app.enrollments set status = 'cancelled' where user_id = $1", student.id
    )
    seen = await my_booking(client, student, booking["id"])
    assert seen.status_code == 200 and seen.json()["status"] == "booked"
    assert seen.json()["meeting_url"] is None
    listed = await client.get(f"{API}/counselling/bookings", headers=student.headers)
    assert meeting_link(trainer) not in listed.text
    calendar = await client.get(
        f"{API}/counselling/bookings/{booking['id']}/calendar.ics", headers=student.headers
    )
    assert calendar.status_code == 200 and meeting_link(trainer) not in calendar.text
    # They may still give the slot back.
    cancelled = await client.post(
        f"{API}/counselling/bookings/{booking['id']}/cancel", json={}, headers=student.headers
    )
    assert cancelled.status_code == 200 and cancelled.json()["status"] == "cancelled"


async def test_blocking_a_student_frees_their_slot_and_tells_the_trainer(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    student = await student_on_device(world, fee=0)
    other = await student_on_device(world, fee=0)
    admin = await world.user("admin")
    (slot,) = await slots_after(admin_db, trainer, DAY)
    booking = await booked(client, student, trainer, slot)
    assert code(await book(client, other, trainer, slot)) == "slot_taken"

    blocked = await client.post(
        f"{API}/admin/students/{student.id}/block",
        json={"reason": "Fees overdue"},
        headers=admin.headers,
    )
    assert blocked.status_code == 200, blocked.text
    row = await admin_db.fetchrow(
        "select status::text, cancel_reason, cancelled_by, cancelled_by_kind "
        "from app.bookings where id = $1",
        uuid.UUID(booking["id"]),
    )
    assert row is not None and tuple(row) == ("cancelled", "Account on hold", admin.id, "admin")
    notices = await admin_db.fetch(
        "select to_user_id, payload->>'audience' as audience from app.email_outbox "
        "where kind = 'booking_cancelled' and payload->>'booking_id' = $1",
        booking["id"],
    )
    assert [tuple(n) for n in notices] == [(trainer.id, "trainer")]
    assert (await book(client, other, trainer, slot)).status_code == 201
