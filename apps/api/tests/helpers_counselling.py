"""Helpers for the counselling tests: trainers, slots and bookings."""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Any

import asyncpg
import httpx

from app.auth.context import hash_device_id
from tests.conftest import Actor, World

API = "/api/v1"
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))


def iso(moment: dt.datetime) -> str:
    """An instant as the API writes it: 2026-12-28T04:30:00Z."""
    return moment.astimezone(dt.UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def idem() -> dict[str, str]:
    return {"Idempotency-Key": uuid.uuid4().hex}


def meeting_link(trainer: Actor) -> str:
    return f"https://meet.example.com/{trainer.id}"


async def use_device(world: World, actor: Actor) -> Actor:
    """Make the device the actor's requests name their current one. Students
    reach the counselling, company and question bank routes only from it."""
    await world.db.execute(
        "insert into app.user_devices (user_id, device_hash, is_current) values ($1, $2, true) "
        "on conflict do nothing",
        actor.id,
        hash_device_id(actor.device_id),
    )
    return actor


async def student_on_device(world: World, *args: Any, **enroll: Any) -> Actor:
    """An enrolled student who is signed in on their registered device."""
    return await use_device(world, await world.student(*args, **enroll))


async def make_trainer(
    world: World,
    admin_db: asyncpg.Pool[Any],
    *,
    accepts: bool = True,
    weekly: bool = True,
    name: str = "Asha Trainer",
    role: str = "trainer",
) -> Actor:
    """A trainer with a meeting link who is free all day, every day, in 30-minute slots."""
    trainer = await world.user(role, full_name=name)
    await admin_db.execute(
        "insert into app.trainer_profiles (user_id, bio, meeting_url, accepts_bookings) "
        "values ($1, 'Interview coach', $2, $3)",
        trainer.id,
        meeting_link(trainer),
        accepts,
    )
    if weekly:
        await admin_db.execute(
            "insert into app.trainer_availability "
            "(trainer_id, weekday, start_time, end_time, slot_minutes) "
            "select $1, d, '00:00', '24:00', 30 from generate_series(1, 7) d",
            trainer.id,
        )
    return trainer


async def slots_after(
    admin_db: asyncpg.Pool[Any], trainer: Actor, minutes: int, count: int = 1
) -> list[dt.datetime]:
    """The first slots of a trainer that start at least `minutes` from now."""
    rows = await admin_db.fetch(
        "select starts_at from app.slot_candidates(app.today(), app.today() + 20, $1) "
        "where starts_at >= now() + make_interval(mins => $2) order by starts_at limit $3",
        trainer.id,
        minutes,
        count,
    )
    assert len(rows) == count
    return [r["starts_at"] for r in rows]


async def book(
    client: httpx.AsyncClient,
    student: Actor,
    trainer: Actor,
    starts_at: dt.datetime,
    *,
    topic: str = "Resume and HR round",
    key: str | None = None,
) -> httpx.Response:
    """Books from the student's current device: it is registered first (the
    sign-in call the web app makes), which changes nothing when it already is."""
    await client.post(f"{API}/me/session", json={}, headers=student.headers)
    return await client.post(
        f"{API}/counselling/bookings",
        json={"trainer_id": str(trainer.id), "starts_at": iso(starts_at), "topic": topic},
        headers={**student.headers, "Idempotency-Key": key or uuid.uuid4().hex},
    )


async def booked(
    client: httpx.AsyncClient,
    student: Actor,
    trainer: Actor,
    starts_at: dt.datetime,
    **kwargs: Any,
) -> dict[str, Any]:
    response = await book(client, student, trainer, starts_at, **kwargs)
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


async def set_setting(admin_db: asyncpg.Pool[Any], key: str, value: int) -> None:
    await admin_db.execute("update app.settings set value = $2 where key = $1", key, value)


def code(response: httpx.Response) -> str:
    value: str = response.json()["error"]["code"]
    return value


def next_weekday(isoweekday: int, *, at_least_days: int = 2) -> dt.date:
    """The first India date on that weekday at least `at_least_days` from today."""
    day = dt.datetime.now(IST).date() + dt.timedelta(days=at_least_days)
    while day.isoweekday() != isoweekday:
        day += dt.timedelta(days=1)
    return day


def ics_props(text: str) -> dict[str, str]:
    """A calendar file's properties (first of each name), after unfolding its lines."""
    assert text.endswith("\r\n")
    lines: list[str] = []
    for physical in text[:-2].split("\r\n"):
        assert len(physical.encode("utf-8")) <= 75
        if physical.startswith(" "):
            lines[-1] += physical[1:]
        else:
            lines.append(physical)
    assert lines[0] == "BEGIN:VCALENDAR" and lines[-1] == "END:VCALENDAR"
    assert lines.count("BEGIN:VEVENT") == 1
    found: dict[str, str] = {}
    for line in lines:
        name, _, value = line.partition(":")
        found.setdefault(name.split(";")[0], value)
    return found
