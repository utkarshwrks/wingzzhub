"""Phase 3 at the database: counselling, question bank, AI practice, outbox.

Like test_rls.py, these connect as the API's database role and do what the
API would never do, to prove the rules hold in the database on their own:
constraints, row-level security and the functions' own checks.
"""

from __future__ import annotations

import asyncio
import datetime as dt
import json
import uuid
from collections.abc import AsyncIterator, Awaitable
from typing import Any

import asyncpg
import pytest
import pytest_asyncio

from tests.conftest import Actor, AsApi, Database, World

FEATURES = ("counselling", "companies", "question_bank", "ai_practice")
WORKER_KEY = "outbox-worker-key-for-tests-0123456789abcdef"


@pytest_asyncio.fixture(autouse=True)
async def _phase3_defaults(admin_db: asyncpg.Pool[Any]) -> AsyncIterator[None]:
    """Open the Phase 3 features to enrolled students for the test, then put
    feature modes and settings back so other test files see the defaults."""
    modes = await admin_db.fetch(
        "select feature_key, mode::text from app.feature_access where feature_key = any($1)",
        list(FEATURES),
    )
    settings = await admin_db.fetch("select key, value from app.settings")
    await admin_db.execute(
        "update app.feature_access set mode = 'enrolled' where feature_key = any($1)",
        list(FEATURES),
    )
    yield
    for row in modes:
        await admin_db.execute(
            "update app.feature_access set mode = $2::app.feature_mode where feature_key = $1",
            row["feature_key"],
            row["mode"],
        )
    for row in settings:
        await admin_db.execute(
            "update app.settings set value = $2 where key = $1", row["key"], row["value"]
        )


async def sqlstate(call: Awaitable[Any]) -> str | None:
    """The SQLSTATE a call fails with, or None when it succeeds."""
    try:
        await call
    except asyncpg.PostgresError as exc:
        return exc.sqlstate
    return None


async def setting(admin_db: asyncpg.Pool[Any], key: str, value: int) -> None:
    await admin_db.execute("update app.settings set value = $2 where key = $1", key, value)


async def make_trainer(
    world: World, admin_db: asyncpg.Pool[Any], *, accepts: bool = True, weekly: bool = True
) -> Actor:
    """A trainer who is free all day, every day, in 30-minute slots."""
    trainer = await world.user("trainer", full_name="Asha Trainer")
    await admin_db.execute(
        "insert into app.trainer_profiles (user_id, bio, meeting_url, accepts_bookings) "
        "values ($1, 'Interview coach', $2, $3)",
        trainer.id,
        f"https://meet.example.com/{trainer.id}",
        accepts,
    )
    if weekly:
        await admin_db.execute(
            "insert into app.trainer_availability (trainer_id, weekday, start_time, end_time, slot_minutes) "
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


async def book(as_api: AsApi, student: Actor, trainer: Actor, starts_at: dt.datetime) -> uuid.UUID:
    rows = await as_api.run(
        student, "select app.book_slot($1, $2, 'Resume and HR round') as id", trainer.id, starts_at
    )
    booking_id: uuid.UUID = rows[0]["id"]
    return booking_id


def try_book(
    as_api: AsApi, student: Actor, trainer: Actor, starts_at: dt.datetime
) -> Awaitable[str | None]:
    return sqlstate(as_api.run(student, "select app.book_slot($1, $2)", trainer.id, starts_at))


# --- Schema ---------------------------------------------------------------------


async def test_phase1_placeholders_are_replaced(admin_db: asyncpg.Pool[Any]) -> None:
    tables = {
        r["tablename"]
        for r in await admin_db.fetch("select tablename from pg_tables where schemaname = 'app'")
    }
    assert not tables & {
        "counselling_slots",
        "question_bank_items",
        "question_bank_answers",
        "ai_messages",
    }
    assert {
        "settings",
        "email_outbox",
        "trainer_profiles",
        "trainer_availability",
        "trainer_availability_exceptions",
        "bookings",
        "companies",
        "company_rounds",
        "questions",
        "question_progress",
        "ai_sessions",
        "ai_turns",
        "ai_usage",
        "extempore_topics",
    } <= tables


async def test_no_extension_is_needed(admin_db: asyncpg.Pool[Any]) -> None:
    # pgvector is the one extension the schema uses (the AI search index,
    # migration 20261230000701). Anything else still fails here.
    extensions = {r["extname"] for r in await admin_db.fetch("select extname from pg_extension")}
    assert extensions <= {"plpgsql", "vector"}
    assert (
        await admin_db.fetchval(
            "select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace "
            "where e.extname = 'vector'"
        )
        == "extensions"
    )


@pytest.mark.parametrize("role", ["anon", "authenticated"])
async def test_browser_roles_get_nothing_from_phase3(database: Database, role: str) -> None:
    conn = await asyncpg.connect(database.admin_dsn)
    try:
        await conn.execute(f"set role {role}")
        for statement in (
            "select * from app.bookings",
            "select * from app.questions",
            "select * from app.email_outbox",
            "select * from app.ai_turns",
            "select app.setting_int('ai_max_turns')",
            "select * from app.claim_outbox(1)",
        ):
            with pytest.raises(asyncpg.InsufficientPrivilegeError):
                await conn.execute(statement)
    finally:
        await conn.close()


async def test_api_role_cannot_write_function_only_tables(world: World, as_api: AsApi) -> None:
    admin = await world.user("admin")
    for statement in (
        "insert into app.bookings (series_id, trainer_id, student_id, starts_at, ends_at) "
        "values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), now(), now() + interval '1 hour')",
        "update app.bookings set status = 'completed'",
        "delete from app.bookings",
        "insert into app.email_outbox (to_user_id, kind, payload) values (gen_random_uuid(), 'booking_confirmed', '{}')",
        "update app.email_outbox set status = 'sent'",
        "update app.ai_usage set count = 0",
        "delete from app.ai_usage",
        "insert into app.ai_turns (session_id, position, speaker, content) values (gen_random_uuid(), 1, 'student', 'x')",
        "update app.ai_sessions set feedback = '{}'",
        "update app.settings set value = 50",
        "update app.question_progress set known = true",
        "select * from app.service_keys",
        "insert into app.service_keys values ('outbox', repeat('a', 64))",
    ):
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await as_api.run(admin, statement)


async def test_internal_functions_refuse_the_api_role(world: World, as_api: AsApi) -> None:
    admin = await world.user("admin")
    for call in (
        "select * from app.slot_candidates(app.today(), app.today())",
        "select app.queue_email($1, 'booking_confirmed', '{}')",
        "select app.review_rows('questions', array[$1]::uuid[], 'approved', null)",
        "select app.lock_student_bookings($1)",
        "select app.ai_session_for_caller($1)",
    ):
        args = (admin.id,) if "$1" in call else ()
        assert await sqlstate(as_api.run(admin, call, *args)) == "42501", call


# --- Settings ---------------------------------------------------------------------


async def test_settings_are_admin_only_and_range_checked(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    trainer = await world.user("trainer")
    student = await world.student()
    call = "select app.set_setting($1, $2) as v"

    assert await sqlstate(as_api.run(student, call, "ai_max_turns", 5)) == "42501"
    assert await sqlstate(as_api.run(trainer, call, "ai_max_turns", 5)) == "42501"
    assert (await as_api.run(admin, call, "ai_max_turns", 5))[0]["v"] == 5
    assert (await as_api.run(student, "select app.setting_int('ai_max_turns') as v"))[0]["v"] == 5
    assert await sqlstate(as_api.run(admin, call, "ai_max_turns", 0)) == "22023"
    assert await sqlstate(as_api.run(admin, call, "ai_max_turns", 61)) == "22023"
    assert await sqlstate(as_api.run(admin, call, "no_such_setting", 1)) == "P0002"
    assert await sqlstate(as_api.run(admin, "select app.setting_int('typo')")) == "P0002"
    with pytest.raises(asyncpg.CheckViolationError):
        await admin_db.execute("update app.settings set value = 999 where key = 'ai_max_turns'")

    defaults = {
        r["key"]: r["value"]
        for r in await admin_db.fetch(
            "select key, value from app.settings where key <> 'ai_max_turns'"
        )
    }
    assert defaults == {
        "counselling_max_upcoming": 2,
        "fun_fact_max_rounds_per_day": 30,
        "counselling_max_per_week": 2,
        "counselling_min_notice_minutes": 120,
        "counselling_cancel_cutoff_minutes": 240,
        "counselling_max_reschedules": 2,
        "counselling_horizon_days": 14,
        "counselling_max_bookings_per_day": 6,
        "ai_daily_mock_interview": 3,
        "ai_daily_extempore": 5,
        # The AI foundation (migration 20261230000701): small, for the free plans.
        "ai_index_max_attempts": 5,
        "ai_cap_embedding_student": 20,
        "ai_cap_embedding_academy": 1000,
        "ai_cap_writing_review_student": 2,
        "ai_cap_writing_review_academy": 30,
        "ai_cap_gd_review_student": 6,
        "ai_cap_gd_review_academy": 30,
        "writing_review_min_words": 20,
        "gd_sessions_per_week": 2,
        "jobs_sync_page_budget": 10,
        "jobs_reconfirm_per_run": 40,
        "jobs_max_open": 5000,
        "ai_cap_career_profile_student": 2,
        "ai_cap_career_profile_academy": 40,
        "ai_cap_job_explain_student": 5,
        "ai_cap_job_explain_academy": 40,
        "jobs_match_low": 55,
        "jobs_match_medium": 65,
        "jobs_match_high": 75,
    }


# --- Counselling: slots ---------------------------------------------------------


async def test_slots_follow_india_time_and_exceptions(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db, weekly=False)
    student = await world.student()
    # The Monday after next, so it is inside the 14-day horizon and past the notice.
    monday: dt.date = await admin_db.fetchval(
        "select d from (select app.today() + n as d from generate_series(2, 8) n) days "
        "where extract(isodow from d) = 1"
    )
    await admin_db.execute(
        "insert into app.trainer_availability (trainer_id, weekday, start_time, end_time, slot_minutes) "
        "values ($1, 1, '10:00', '11:45', 30)",
        trainer.id,
    )

    async def starts(day_from: dt.date, day_to: dt.date) -> list[dt.datetime]:
        rows = await as_api.run(
            student, "select * from app.open_slots($1, $2, $3)", day_from, day_to, trainer.id
        )
        assert all(
            set(r.keys()) == {"trainer_id", "trainer_name", "starts_at", "ends_at"} for r in rows
        )
        assert all(r["trainer_name"] == "Asha Trainer" for r in rows)
        return [r["starts_at"] for r in rows]

    def india(hour: int, minute: int, day: dt.date = monday) -> dt.datetime:
        local = dt.datetime.combine(day, dt.time(hour, minute))
        return (local - dt.timedelta(hours=5, minutes=30)).replace(tzinfo=dt.UTC)

    # 10:00-11:45 India in 30-minute slots: 10:00, 10:30, 11:00. 11:30-12:00 does not fit.
    assert await starts(monday, monday) == [india(10, 0), india(10, 30), india(11, 0)]
    # Only Mondays.
    assert await starts(monday + dt.timedelta(days=1), monday + dt.timedelta(days=6)) == []

    # Part of the day off, and extra hours in the evening.
    await admin_db.execute(
        "insert into app.trainer_availability_exceptions (trainer_id, on_date, kind, start_time, end_time) "
        "values ($1, $2, 'unavailable', '10:15', '10:45')",
        trainer.id,
        monday,
    )
    await admin_db.execute(
        "insert into app.trainer_availability_exceptions "
        "(trainer_id, on_date, kind, start_time, end_time, slot_minutes) "
        "values ($1, $2, 'extra', '18:00', '19:00', 60)",
        trainer.id,
        monday,
    )
    assert await starts(monday, monday) == [india(11, 0), india(18, 0)]

    # The whole day off.
    await admin_db.execute(
        "insert into app.trainer_availability_exceptions (trainer_id, on_date, kind) "
        "values ($1, $2, 'unavailable')",
        trainer.id,
        monday,
    )
    assert await starts(monday, monday) == []

    # Range rules.
    today: dt.date = await admin_db.fetchval("select app.today()")
    for bad in ((today, today + dt.timedelta(days=32)), (today, today - dt.timedelta(days=1))):
        assert (
            await sqlstate(as_api.run(student, "select * from app.open_slots($1, $2)", *bad))
            == "22023"
        )


async def test_slots_hide_what_is_taken_too_soon_or_too_far(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    alice = await world.student()
    bob = await world.student()
    today: dt.date = await admin_db.fetchval("select app.today()")
    query = "select starts_at from app.open_slots($1, $2, $3)"

    rows = await as_api.run(alice, query, today, today + dt.timedelta(days=31), trainer.id)
    offered = [r["starts_at"] for r in rows]
    now = dt.datetime.now(dt.UTC)
    assert offered and min(offered) >= now + dt.timedelta(minutes=119)
    assert max(offered) <= now + dt.timedelta(days=14, minutes=1)

    slot = offered[5]
    await book(as_api, alice, trainer, slot)
    after = [
        r["starts_at"]
        for r in await as_api.run(bob, query, today, today + dt.timedelta(days=3), trainer.id)
    ]
    assert slot not in after

    # A trainer who stops taking bookings disappears.
    await admin_db.execute(
        "update app.trainer_profiles set accepts_bookings = false where user_id = $1", trainer.id
    )
    assert await as_api.run(bob, query, today, today + dt.timedelta(days=3), trainer.id) == []
    assert trainer.id not in {
        r["trainer_id"] for r in await as_api.run(bob, "select * from app.booking_trainers()")
    }


# --- Counselling: booking ---------------------------------------------------------


async def test_two_requests_for_one_slot_make_exactly_one_booking(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    students = [await world.student() for _ in range(6)]
    (slot,) = await slots_after(admin_db, trainer, 300)

    results = await asyncio.gather(*(try_book(as_api, s, trainer, slot) for s in students))
    assert sorted(r or "ok" for r in results) == ["WZ503"] * 5 + ["ok"]
    assert (
        await admin_db.fetchval(
            "select count(*) from app.bookings where trainer_id = $1 and starts_at = $2",
            trainer.id,
            slot,
        )
        == 1
    )


async def test_the_constraint_itself_refuses_an_overlap(
    world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    """Even a superuser insert, with no function in the way, cannot double book."""
    trainer = await make_trainer(world, admin_db)
    other = await make_trainer(world, admin_db)
    alice = await world.student()
    bob = await world.student()
    insert = (
        "insert into app.bookings (series_id, trainer_id, student_id, starts_at, ends_at, status, cancelled_at) "
        "values (gen_random_uuid(), $1, $2, now() + make_interval(mins => $3), "
        "now() + make_interval(mins => $4), $5::app.booking_status, "
        "case when $5 = 'cancelled' then now() end)"
    )
    await admin_db.execute(insert, trainer.id, alice.id, 600, 630, "booked")
    with pytest.raises(asyncpg.ExclusionViolationError) as trainer_clash:
        await admin_db.execute(insert, trainer.id, bob.id, 615, 645, "booked")
    assert trainer_clash.value.constraint_name == "bookings_trainer_no_overlap"
    with pytest.raises(asyncpg.ExclusionViolationError) as student_clash:
        await admin_db.execute(insert, other.id, alice.id, 590, 601, "booked")
    assert student_clash.value.constraint_name == "bookings_student_no_overlap"
    # Back to back is fine, and a cancelled booking holds nothing.
    await admin_db.execute(insert, trainer.id, bob.id, 630, 660, "booked")
    await admin_db.execute(insert, trainer.id, bob.id, 600, 630, "cancelled")
    # Not with yourself.
    with pytest.raises(asyncpg.CheckViolationError):
        await admin_db.execute(insert, trainer.id, trainer.id, 900, 930, "booked")


async def test_a_student_cannot_hold_two_sessions_at_once(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    first = await make_trainer(world, admin_db)
    second = await make_trainer(world, admin_db)
    student = await world.student()
    (slot,) = await slots_after(admin_db, first, 300)

    await book(as_api, student, first, slot)
    assert await try_book(as_api, student, second, slot) == "WZ504"
    # The same student in two tabs, two trainers, the same time: one wins.
    other_slot = slot + dt.timedelta(hours=2)
    results = await asyncio.gather(
        try_book(as_api, student, first, other_slot), try_book(as_api, student, second, other_slot)
    )
    assert sorted(r or "ok" for r in results) == ["WZ504", "ok"]


async def test_booking_rules_fire_with_their_own_codes(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    student = await world.student()
    slots = await slots_after(admin_db, trainer, 24 * 60, 500)

    # Not a slot at all; not the trainer's; missing arguments; yourself.
    assert await try_book(as_api, student, trainer, slots[0] + dt.timedelta(minutes=7)) == "WZ501"
    assert await try_book(as_api, student, student, slots[0]) == "22023"
    assert await try_book(as_api, student, await world.user("trainer"), slots[0]) == "WZ501"
    assert (
        await sqlstate(as_api.run(student, "select app.book_slot($1, null)", trainer.id)) == "22023"
    )
    assert (
        await sqlstate(
            as_api.run(student, "select app.book_slot($1, $2, $3)", trainer.id, slots[0], "x" * 501)
        )
        == "22023"
    )
    # Too soon (inside the 2 hours of notice) and too far (beyond 14 days).
    (soon,) = await slots_after(admin_db, trainer, 30)
    assert await try_book(as_api, student, trainer, soon) == "WZ502"
    (far,) = await slots_after(admin_db, trainer, 15 * 24 * 60)
    assert await try_book(as_api, student, trainer, far) == "WZ501"

    # Two upcoming sessions is the default limit.
    await book(as_api, student, trainer, slots[0])
    await book(as_api, student, trainer, slots[2])
    assert await try_book(as_api, student, trainer, slots[4]) == "WZ505"

    # With room for more upcoming sessions, the 7-day limit is what stops it,
    # whichever side of the existing sessions the new one falls.
    await setting(admin_db, "counselling_max_upcoming", 10)
    assert await try_book(as_api, student, trainer, slots[4]) == "WZ506"
    later = [s for s in slots if s >= slots[2] + dt.timedelta(days=6)]
    assert await try_book(as_api, student, trainer, later[0]) == "WZ506"
    after_both = [s for s in slots if s >= slots[2] + dt.timedelta(days=7)]
    assert await try_book(as_api, student, trainer, after_both[0]) is None

    limits = (await as_api.run(student, "select * from app.my_booking_limits()"))[0]
    assert dict(limits) == {
        "upcoming": 3,
        "max_upcoming": 10,
        "max_per_week": 2,
        "min_notice_minutes": 120,
        "cancel_cutoff_minutes": 240,
        "max_reschedules": 2,
        "horizon_days": 14,
    }


async def test_upcoming_limit_holds_under_parallel_requests(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    student = await world.student()
    await setting(admin_db, "counselling_max_per_week", 50)
    slots = await slots_after(admin_db, trainer, 300, 8)
    results = await asyncio.gather(*(try_book(as_api, student, trainer, s) for s in slots))
    assert sorted(r or "ok" for r in results) == ["WZ505"] * 6 + ["ok", "ok"]


async def test_who_may_book_at_all(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    (slot,) = await slots_after(admin_db, trainer, 300)
    today: dt.date = await admin_db.fetchval("select app.today()")

    general = await world.user("user")
    expired = await world.student(access_days=-1)
    blocked = await world.student()
    await admin_db.execute("update app.profiles set status = 'blocked' where id = $1", blocked.id)
    for actor in (general, expired, blocked, None):
        assert (
            await sqlstate(as_api.run(actor, "select app.book_slot($1, $2)", trainer.id, slot))
            == "42501"
        )
        assert (
            await sqlstate(as_api.run(actor, "select * from app.open_slots($1, $1)", today))
            == "42501"
        )
        assert await sqlstate(as_api.run(actor, "select * from app.booking_trainers()")) == "42501"

    # Coming soon: nobody but staff.
    student = await world.student()
    await admin_db.execute(
        "update app.feature_access set mode = 'coming_soon' where feature_key = 'counselling'"
    )
    assert await try_book(as_api, student, trainer, slot) == "42501"


async def test_cancel_and_reschedule_rules(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    student = await world.student()
    other = await world.student()
    await setting(admin_db, "counselling_max_upcoming", 10)
    await setting(admin_db, "counselling_max_per_week", 10)
    cancel = "select app.cancel_booking($1, $2)"
    move = "select app.reschedule_booking($1, $2) as id"

    # Inside the cutoff (4 hours) but outside the notice (2 hours).
    (near,) = await slots_after(admin_db, trainer, 150)
    near_id = await book(as_api, student, trainer, near)
    slots = await slots_after(admin_db, trainer, 24 * 60, 6)
    assert await sqlstate(as_api.run(student, cancel, near_id, "Busy")) == "WZ507"
    assert await sqlstate(as_api.run(student, move, near_id, slots[0])) == "WZ507"

    booking = await book(as_api, student, trainer, slots[0])
    # Somebody else's booking does not exist.
    assert await sqlstate(as_api.run(other, cancel, booking, None)) == "P0002"
    assert await sqlstate(as_api.run(other, move, booking, slots[1])) == "P0002"
    assert await sqlstate(as_api.run(student, cancel, booking, "x" * 501)) == "22023"
    assert await sqlstate(as_api.run(student, move, booking, slots[0])) == "22023"

    # Moving onto a taken slot fails as a whole: the old booking still stands.
    await book(as_api, other, trainer, slots[1])
    assert await sqlstate(as_api.run(student, move, booking, slots[1])) == "WZ503"
    assert (
        await sqlstate(as_api.run(student, move, booking, slots[1] + dt.timedelta(minutes=3)))
        == "WZ501"
    )
    assert (
        await admin_db.fetchval("select status::text from app.bookings where id = $1", booking)
        == "booked"
    )

    # Two moves are allowed, the third is not.
    second = (await as_api.run(student, move, booking, slots[2]))[0]["id"]
    third = (await as_api.run(student, move, second, slots[3]))[0]["id"]
    assert await sqlstate(as_api.run(student, move, third, slots[4])) == "WZ508"
    chain = await admin_db.fetch(
        "select id, status::text, rescheduled_from, reschedule_count, series_id, starts_at "
        "from app.bookings where series_id = $1 order by reschedule_count",
        booking,
    )
    assert [(r["id"], r["status"], r["rescheduled_from"], r["starts_at"]) for r in chain] == [
        (booking, "cancelled", None, slots[0]),
        (second, "cancelled", booking, slots[2]),
        (third, "booked", second, slots[3]),
    ]
    # The slot it left is free again.
    assert await try_book(as_api, other, trainer, slots[0]) is None

    # A moved or cancelled booking cannot be touched again.
    assert await sqlstate(as_api.run(student, cancel, booking, None)) == "WZ509"
    assert await sqlstate(as_api.run(student, move, second, slots[5])) == "WZ509"
    await as_api.run(student, cancel, third, "  Exam that day  ")
    row = await admin_db.fetchrow("select * from app.bookings where id = $1", third)
    assert row is not None
    assert (row["status"], row["cancel_reason"], row["cancelled_by"], row["cancelled_by_kind"]) == (
        "cancelled",
        "Exam that day",
        student.id,
        "student",
    )


async def test_staff_cancel_and_outcome(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    stranger = await make_trainer(world, admin_db)
    admin = await world.user("admin")
    student = await world.student()
    (near, far) = await slots_after(admin_db, trainer, 150, 2)
    first = await book(as_api, student, trainer, near)
    second = await book(as_api, student, trainer, far)
    cancel = "select app.staff_cancel_booking($1, $2)"
    outcome = "select app.set_booking_outcome($1, $2::app.booking_status)"

    assert await sqlstate(as_api.run(student, cancel, first, "No")) == "42501"
    assert await sqlstate(as_api.run(student, outcome, first, "completed")) == "42501"
    # Another trainer cannot see it, let alone change it.
    assert await sqlstate(as_api.run(stranger, cancel, first, "Mine now")) == "P0002"
    assert await sqlstate(as_api.run(stranger, outcome, first, "no_show")) == "P0002"
    assert await sqlstate(as_api.run(trainer, cancel, first, "  ")) == "22023"

    # The trainer may cancel inside the student's cutoff; the student is told why.
    await as_api.run(trainer, cancel, first, "I am unwell")
    assert await sqlstate(as_api.run(trainer, cancel, first, "Again")) == "WZ509"
    assert await sqlstate(as_api.run(trainer, outcome, first, "completed")) == "WZ509"
    by = await admin_db.fetchval("select cancelled_by_kind from app.bookings where id = $1", first)
    assert by == "trainer"

    assert await sqlstate(as_api.run(trainer, outcome, second, "completed")) == "WZ510"
    assert await sqlstate(as_api.run(trainer, outcome, second, "cancelled")) == "22023"
    await admin_db.execute(
        "update app.bookings set starts_at = now() - interval '40 minutes', "
        "ends_at = now() - interval '10 minutes' where id = $1",
        second,
    )
    await as_api.run(trainer, outcome, second, "no_show")
    await as_api.run(admin, outcome, second, "completed")
    row = await admin_db.fetchrow(
        "select status::text, outcome_by from app.bookings where id = $1", second
    )
    assert row is not None and tuple(row.values()) == ("completed", admin.id)
    assert await sqlstate(as_api.run(admin, cancel, second, "Too late")) == "WZ509"


# --- Counselling: who sees what -------------------------------------------------


async def test_bookings_and_the_meeting_link_are_private(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    stranger = await make_trainer(world, admin_db)
    admin = await world.user("admin")
    alice = await world.student()
    bob = await world.student()
    await setting(admin_db, "counselling_max_per_week", 10)
    slots = await slots_after(admin_db, trainer, 24 * 60, 3)
    alice_booking = await book(as_api, alice, trainer, slots[0])
    bob_booking = await book(as_api, bob, trainer, slots[1])
    link = f"https://meet.example.com/{trainer.id}"

    # A student who has booked nothing cannot get the link from anywhere.
    carol = await world.student()
    assert await as_api.run(carol, "select * from app.trainer_profiles") == []
    assert await as_api.run(carol, "select * from app.trainer_availability") == []
    assert await as_api.run(carol, "select * from app.bookings") == []
    assert await as_api.run(carol, "select * from app.my_bookings()") == []
    listed = await as_api.run(carol, "select * from app.booking_trainers()")
    assert link not in json.dumps([dict(r) for r in listed], default=str)

    # Alice sees her booking, with the link, and nothing of Bob's.
    assert {r["id"] for r in await as_api.run(alice, "select id from app.bookings")} == {
        alice_booking
    }
    mine = await as_api.run(alice, "select * from app.my_bookings()")
    assert [(r["id"], r["meeting_url"], r["can_change"]) for r in mine] == [
        (alice_booking, link, True)
    ]
    assert await as_api.run(alice, "select * from app.my_bookings(50, 0, $1)", bob_booking) == []
    assert await as_api.run(alice, "select * from app.trainer_profiles") == []

    # Once it is cancelled, the link is gone.
    await as_api.run(alice, "select app.cancel_booking($1)", alice_booking)
    mine = await as_api.run(alice, "select * from app.my_bookings()")
    assert [(r["status"], r["meeting_url"], r["can_change"]) for r in mine] == [
        ("cancelled", None, False)
    ]

    # The trainer sees names, never an email or a phone; another trainer sees nothing.
    rows = await as_api.run(trainer, "select * from app.trainer_bookings()")
    assert {r["id"] for r in rows} == {alice_booking, bob_booking}
    assert rows[0]["total_count"] == 2
    assert not {"student_email", "student_phone", "email", "phone"} & set(rows[0].keys())
    assert {r["student_name"] for r in rows} == {"Test Person"}
    assert [
        r["id"]
        for r in await as_api.run(
            trainer, "select * from app.trainer_bookings(p_status => 'booked')"
        )
    ] == [bob_booking]
    assert await as_api.run(stranger, "select * from app.trainer_bookings()") == []
    assert await as_api.run(stranger, "select * from app.bookings") == []
    assert await sqlstate(as_api.run(alice, "select * from app.trainer_bookings()")) == "42501"
    # A trainer reads their own profile only.
    assert [
        r["user_id"] for r in await as_api.run(stranger, "select user_id from app.trainer_profiles")
    ] == [stranger.id]

    # Admins see everything, filtered and paged.
    for actor in (alice, trainer):
        assert await sqlstate(as_api.run(actor, "select * from app.admin_bookings()")) == "42501"
    rows = await as_api.run(admin, "select * from app.admin_bookings(p_trainer => $1)", trainer.id)
    assert [r["id"] for r in rows] == [bob_booking, alice_booking]
    assert rows[0]["student_email"] == bob.email and rows[0]["total_count"] == 2
    rows = await as_api.run(
        admin,
        "select * from app.admin_bookings(p_trainer => $1, p_student => $2, p_status => 'cancelled', "
        "p_from => $3, p_to => $4, p_limit => 1)",
        trainer.id,
        alice.id,
        slots[0],
        slots[0] + dt.timedelta(minutes=1),
    )
    assert [r["id"] for r in rows] == [alice_booking]
    assert (
        await sqlstate(as_api.run(admin, "select * from app.admin_bookings(p_limit => 101)"))
        == "22023"
    )


async def test_trainer_manages_only_their_own_availability(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await world.user("trainer")
    other = await make_trainer(world, admin_db)
    student = await world.student()
    insert_profile = (
        "insert into app.trainer_profiles (user_id, meeting_url, accepts_bookings) "
        "values ($1, $2, true) returning user_id"
    )
    insert_hours = (
        "insert into app.trainer_availability (trainer_id, weekday, start_time, end_time) "
        "values ($1, 2, '09:00', '12:00') returning id"
    )

    assert (
        len(await as_api.run(trainer, insert_profile, trainer.id, "https://meet.example.com/me"))
        == 1
    )
    assert len(await as_api.run(trainer, insert_hours, trainer.id)) == 1
    for actor, target in ((trainer, other.id), (student, student.id), (student, other.id)):
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await as_api.run(actor, insert_hours, target)
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(student, insert_profile, student.id, "https://meet.example.com/x")
    # Somebody else's rows are not there to update.
    assert (
        await as_api.run(
            trainer,
            "update app.trainer_profiles set bio = 'x' where user_id = $1 returning 1",
            other.id,
        )
        == []
    )
    assert (
        await as_api.run(
            trainer,
            "delete from app.trainer_availability where trainer_id = $1 returning 1",
            other.id,
        )
        == []
    )

    # The link must be https, and bookings need a link.
    for bad in ("http://meet.example.com/a", "javascript:alert(1)", "https://a b", ""):
        with pytest.raises(asyncpg.CheckViolationError):
            await as_api.run(
                trainer,
                "update app.trainer_profiles set meeting_url = $2 where user_id = $1",
                trainer.id,
                bad,
            )
    with pytest.raises(asyncpg.CheckViolationError):
        await as_api.run(
            trainer,
            "update app.trainer_profiles set meeting_url = null where user_id = $1",
            trainer.id,
        )
    with pytest.raises(asyncpg.CheckViolationError):
        await as_api.run(
            trainer,
            "insert into app.trainer_availability (trainer_id, weekday, start_time, end_time, slot_minutes) "
            "values ($1, 3, '09:00', '09:20', 30)",
            trainer.id,
        )


# --- Email outbox -----------------------------------------------------------------


async def test_outbox_is_written_with_the_booking_and_closed_to_students(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any], database: Database
) -> None:
    await admin_db.execute("delete from app.email_outbox")
    trainer = await make_trainer(world, admin_db)
    admin = await world.user("admin")
    student = await world.student()
    slots = await slots_after(admin_db, trainer, 24 * 60, 2)
    booking = await book(as_api, student, trainer, slots[0])

    rows = await admin_db.fetch("select * from app.email_outbox order by payload ->> 'audience'")
    assert [(r["to_user_id"], r["kind"], r["status"]) for r in rows] == [
        (student.id, "booking_confirmed", "pending"),
        (trainer.id, "booking_confirmed", "pending"),
    ]
    payload = json.loads(rows[0]["payload"])
    assert payload == {
        "audience": "student",
        "booking_id": str(booking),
        "ics_uid": f"booking-{booking}@wingzhub",
        "sequence": 0,
        "trainer_name": "Asha Trainer",
        "student_name": "Test Person",
        "starts_at": slots[0].strftime("%Y-%m-%dT%H:%M:%SZ"),
        "ends_at": (slots[0] + dt.timedelta(minutes=30)).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "previous_starts_at": None,
        "topic": "Resume and HR round",
        "meeting_url": f"https://meet.example.com/{trainer.id}",
        "cancel_reason": None,
        "cancelled_by": None,
    }
    assert student.email not in rows[0]["payload"] and trainer.email not in rows[1]["payload"]

    # A booking that fails leaves no mail behind.
    assert await try_book(as_api, student, trainer, slots[0]) == "WZ504"
    assert await admin_db.fetchval("select count(*) from app.email_outbox") == 2

    # Students and trainers: no rows, no functions.
    for actor in (student, trainer, None):
        assert await as_api.run(actor, "select * from app.email_outbox") == []
        assert await sqlstate(as_api.run(actor, "select * from app.claim_outbox()")) == "42501"
        assert (
            await sqlstate(as_api.run(actor, "select app.mark_outbox_sent($1)", rows[0]["id"]))
            == "42501"
        )
        assert (
            await sqlstate(
                as_api.run(actor, "select app.mark_outbox_failed($1, 'x')", rows[0]["id"])
            )
            == "42501"
        )

    # Moving and cancelling queue their own mails, with the calendar revision.
    moved = (
        await as_api.run(student, "select app.reschedule_booking($1, $2) as id", booking, slots[1])
    )[0]["id"]
    await as_api.run(student, "select app.cancel_booking($1, 'Not needed')", moved)
    kinds = await admin_db.fetch(
        "select kind, payload ->> 'sequence' as seq, payload ->> 'ics_uid' as uid, "
        "payload ->> 'meeting_url' as link, payload ->> 'previous_starts_at' as previous "
        "from app.email_outbox where payload ->> 'audience' = 'student' order by created_at"
    )
    assert [(r["kind"], r["seq"], r["link"] is not None) for r in kinds] == [
        ("booking_confirmed", "0", True),
        ("booking_rescheduled", "1", True),
        ("booking_cancelled", "2", False),
    ]
    assert {r["uid"] for r in kinds} == {f"booking-{booking}@wingzhub"}
    assert kinds[1]["previous"] == slots[0].strftime("%Y-%m-%dT%H:%M:%SZ")

    # An admin claims: each mail once, with the address read at claim time.
    assert await sqlstate(as_api.run(admin, "select * from app.claim_outbox(0)")) == "22023"
    first, second = await asyncio.gather(
        as_api.run(admin, "select * from app.claim_outbox(4)"),
        as_api.run(admin, "select * from app.claim_outbox(4)"),
    )
    claimed = [r["id"] for r in first] + [r["id"] for r in second]
    assert len(claimed) == 6 and len(set(claimed)) == 6
    assert {r["to_email"] for r in first + second} == {student.email, trainer.email}
    assert await as_api.run(admin, "select * from app.claim_outbox()") == []

    await as_api.run(admin, "select app.mark_outbox_sent($1)", claimed[0])
    assert (
        await sqlstate(as_api.run(admin, "select app.mark_outbox_sent($1)", claimed[0])) == "P0002"
    )
    status = (
        await as_api.run(
            admin, "select app.mark_outbox_failed($1, $2) as s", claimed[1], "smtp " + "x" * 600
        )
    )[0]["s"]
    assert status == "pending"
    row = await admin_db.fetchrow("select * from app.email_outbox where id = $1", claimed[1])
    assert (
        row is not None
        and len(row["last_error"]) == 500
        and row["next_attempt_at"] > row["created_at"]
    )
    # Not due yet, so not offered again.
    assert await as_api.run(admin, "select * from app.claim_outbox()") == []

    # After five tries a mail is failed for good.
    await admin_db.execute(
        "update app.email_outbox set attempts = 4, next_attempt_at = now() where id = $1",
        claimed[1],
    )
    again = await as_api.run(admin, "select id, attempts from app.claim_outbox()")
    assert [(r["id"], r["attempts"]) for r in again] == [(claimed[1], 5)]
    assert (
        await as_api.run(admin, "select app.mark_outbox_failed($1, 'still down') as s", claimed[1])
    )[0]["s"] == "failed"

    # A sender that died: its mails come back after 10 minutes.
    await admin_db.execute(
        "update app.email_outbox set claimed_at = now() - interval '11 minutes' where id = $1",
        claimed[2],
    )
    assert [r["id"] for r in await as_api.run(admin, "select id from app.claim_outbox()")] == [
        claimed[2]
    ]

    # The worker key: a background sender with no signed-in person.
    await admin_db.execute(
        "update app.email_outbox set status = 'pending', next_attempt_at = now() where id = $1",
        claimed[3],
    )

    async def as_worker(key: str | None) -> list[asyncpg.Record]:
        conn = await asyncpg.connect(database.api_dsn)
        try:
            async with conn.transaction():
                if key is not None:
                    await conn.execute("select set_config('app.worker_key', $1, true)", key)
                rows: list[asyncpg.Record] = await conn.fetch("select id from app.claim_outbox()")
                return rows
        finally:
            await conn.close()

    assert await sqlstate(as_worker(WORKER_KEY)) == "42501"  # no key registered yet
    await admin_db.execute(
        "insert into app.service_keys (name, key_hash) "
        "values ('outbox', encode(sha256(convert_to($1, 'UTF8')), 'hex')) "
        "on conflict (name) do update set key_hash = excluded.key_hash",
        WORKER_KEY,
    )
    try:
        assert await sqlstate(as_worker(None)) == "42501"
        assert await sqlstate(as_worker(WORKER_KEY + "x")) == "42501"
        assert await sqlstate(as_worker("short")) == "42501"
        assert [r["id"] for r in await as_worker(WORKER_KEY)] == [claimed[3]]
    finally:
        await admin_db.execute("delete from app.service_keys")

    # A mail to an account that is no longer active is not sent.
    await admin_db.execute(
        "update app.email_outbox set status = 'pending', next_attempt_at = now() where id = $1",
        claimed[4],
    )
    await admin_db.execute("update app.profiles set status = 'blocked' where id = $1", student.id)
    await admin_db.execute("update app.profiles set status = 'blocked' where id = $1", trainer.id)
    assert await as_api.run(admin, "select * from app.claim_outbox()") == []
    assert (
        await admin_db.fetchval(
            "select status::text from app.email_outbox where id = $1", claimed[4]
        )
        == "failed"
    )


# --- Question bank ------------------------------------------------------------------


def bank_payload(tag: str) -> dict[str, Any]:
    slug = f"acme-{tag}"
    return {
        "companies": [
            {
                "slug": slug,
                "name": "Acme Technologies",
                "about": "A services company.",
                "hiring_process": "An online test, then two interviews.",
                "tips": ["Practise speed.", "Revise the basics."],
                "source_url": "https://careers.example.com/acme",
                "checked_on": "2026-12-20",
                "rounds": [
                    {
                        "position": 1,
                        "name": "Online test",
                        "description": "Aptitude and verbal.",
                        "format": "Online, proctored",
                        "duration_minutes": 90,
                        "sections": [
                            {"name": "Numerical ability", "questions": 26, "minutes": 40},
                            {"name": "Verbal ability", "questions": 24, "minutes": 30},
                        ],
                        "source_url": "https://careers.example.com/acme/process",
                        "checked_on": "2026-12-20",
                    },
                    {"name": "HR interview", "description": "A conversation."},
                ],
            }
        ],
        "questions": [
            {
                "company_slug": slug,
                "round_name": "online test",
                "topic": "Percentages",
                "kind": "aptitude",
                "difficulty": "easy",
                "year_reported": 2024,
                "source_url": "https://forum.example.com/acme-2024",
                "source_name": "Example forum",
                "prompt": f"What is 20% of 150? ({tag})",
                "options": ["20", "30", "40", "50"],
                "correct_index": 1,
                "answer": "30",
                "working": "150 x 20 / 100 = 30.",
                "verified": True,
            },
            {
                "company_slug": slug,
                "round_name": "HR interview",
                "topic": "Introduction",
                "kind": "hr",
                "difficulty": "medium",
                "year_reported": 2025,
                "source_url": "https://forum.example.com/acme-hr",
                "source_name": "Example forum",
                "prompt": f"Tell me about yourself. ({tag})",
                "options": None,
                "correct_index": None,
                "answer": "Give a short summary of your studies, a project and why this role.",
                "working": "",
                "verified": False,
            },
            {
                "company_slug": None,
                "topic": "Time and work",
                "kind": "aptitude",
                "difficulty": "medium",
                "source_url": "https://forum.example.com/general",
                "prompt": f"A does a job in 10 days and B in 15. Together? ({tag})",
                "options": ["5 days", "6 days", "8 days"],
                "correct_index": 1,
                "answer": "6 days",
                "working": "1/10 + 1/15 = 1/6.",
                "verified": True,
            },
        ],
    }


async def do_import(as_api: AsApi, admin: Actor, payload: dict[str, Any]) -> dict[str, Any]:
    rows = await as_api.run(
        admin, "select app.import_question_bank($1::jsonb) as r", json.dumps(payload)
    )
    result: dict[str, Any] = json.loads(rows[0]["r"])
    return result


async def bank_ids(admin_db: asyncpg.Pool[Any], tag: str) -> dict[str, Any]:
    company = await admin_db.fetchval("select id from app.companies where slug = $1", f"acme-{tag}")
    rounds = await admin_db.fetch(
        "select id from app.company_rounds where company_id = $1 order by position", company
    )
    questions = await admin_db.fetch(
        "select id from app.questions where prompt like $1 order by topic", f"%({tag})"
    )
    return {
        "company": company,
        "rounds": [r["id"] for r in rounds],
        # Introduction (hr), Percentages (aptitude), Time and work (general)
        "questions": [q["id"] for q in questions],
    }


async def test_import_is_all_drafts_and_invisible_until_approved(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    tag = uuid.uuid4().hex[:8]
    admin = await world.user("admin")
    trainer = await world.user("trainer")
    student = await world.student()

    for actor in (student, trainer, None):
        assert (
            await sqlstate(
                as_api.run(
                    actor,
                    "select app.import_question_bank($1::jsonb)",
                    json.dumps(bank_payload(tag)),
                )
            )
            == "42501"
        )
    result = await do_import(as_api, admin, bank_payload(tag))
    assert result == {
        "companies": {"inserted": 1, "updated": 0, "unchanged": 0, "protected": 0, "skipped": 0},
        "rounds": {"inserted": 2, "updated": 0, "unchanged": 0, "protected": 0, "skipped": 0},
        "questions": {
            "inserted": 3,
            "updated": 0,
            "unchanged": 0,
            "protected": 0,
            "skipped": 0,
            "round_not_found": 0,
        },
        "problems": [],
    }
    ids = await bank_ids(admin_db, tag)
    hr, percent, general = ids["questions"]
    statuses = await admin_db.fetch(
        "select status::text from app.companies where id = $1 union all "
        "select status::text from app.company_rounds where company_id = $1 union all "
        "select status::text from app.questions where id = any($2)",
        ids["company"],
        ids["questions"],
    )
    assert {r["status"] for r in statuses} == {"draft"}
    stored = await admin_db.fetchrow(
        "select * from app.company_rounds where id = $1", ids["rounds"][1]
    )
    assert stored is not None
    # A round with no source of its own takes its company's.
    assert (stored["source_url"], str(stored["checked_on"]), stored["position"]) == (
        "https://careers.example.com/acme",
        "2026-12-20",
        2,
    )
    assert await admin_db.fetchval(
        "select tips from app.companies where id = $1", ids["company"]
    ) == ("Practise speed.\nRevise the basics.")
    assert (
        await admin_db.fetchval("select round_id from app.questions where id = $1", percent)
        == ids["rounds"][0]
    )

    async def visible(actor: Actor) -> tuple[int, int, int]:
        c = await as_api.run(actor, "select 1 from app.companies where id = $1", ids["company"])
        r = await as_api.run(
            actor, "select 1 from app.company_rounds where company_id = $1", ids["company"]
        )
        q = await as_api.run(
            actor, "select 1 from app.questions where id = any($1)", ids["questions"]
        )
        return len(c), len(r), len(q)

    async def listed(actor: Actor) -> set[uuid.UUID]:
        rows = await as_api.run(actor, "select id from app.list_questions(p_limit => 50)")
        return {r["id"] for r in rows} & set(ids["questions"])

    # Staff see the drafts; a student sees nothing at all, however they ask.
    assert await visible(trainer) == (1, 2, 3)
    assert await visible(student) == (0, 0, 0)
    assert await listed(student) == set()
    assert await as_api.run(student, "select 1 from app.questions where status = 'draft'") == []
    assert await as_api.run(student, "select 1 from app.companies where status <> 'approved'") == []
    assert (
        await as_api.run(student, "select 1 from app.company_rounds where status <> 'approved'")
        == []
    )
    for question in ids["questions"]:
        assert (
            await sqlstate(as_api.run(student, "select * from app.question_answer($1)", question))
            == "P0002"
        )
        assert (
            await sqlstate(
                as_api.run(student, "select app.set_question_progress($1, true)", question)
            )
            == "P0002"
        )

    # A student cannot approve, by function or by hand.
    assert (
        await sqlstate(
            as_api.run(student, "select app.review_questions($1, 'approved')", ids["questions"])
        )
        == "42501"
    )
    assert (
        await sqlstate(
            as_api.run(student, "select app.review_companies($1, 'approved')", [ids["company"]])
        )
        == "42501"
    )
    assert (
        await sqlstate(
            as_api.run(student, "select app.review_rounds($1, 'approved')", ids["rounds"])
        )
        == "42501"
    )
    assert (
        await as_api.run(
            student,
            "update app.questions set status = 'approved' where id = any($1) returning 1",
            ids["questions"],
        )
        == []
    )
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(
            student,
            "insert into app.questions (topic, kind, source_url, prompt, status) "
            "values ('x', 'hr', 'https://example.com', 'Sneaky?', 'approved')",
        )
    # Not even staff can set the status by hand: it goes through the review functions.
    for column, value in (
        ("status", "'approved'"),
        ("reviewed_by", "created_by"),
        ("reviewed_at", "now()"),
    ):
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await as_api.run(
                trainer, f"update app.questions set {column} = {value} where id = $1", hr
            )
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(
            admin, "update app.companies set status = 'approved' where id = $1", ids["company"]
        )
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(
            trainer, "update app.questions set content_hash = repeat('0', 64) where id = $1", hr
        )

    # Questions approved, company still a draft: only the general question shows.
    assert (
        await as_api.run(
            trainer, "select app.review_questions($1, 'approved', 'Checked') as n", ids["questions"]
        )
    )[0]["n"] == 3
    assert await visible(student) == (0, 0, 1)
    assert await listed(student) == {general}

    # Company approved, rounds not: the company and its questions show, no rounds.
    await as_api.run(trainer, "select app.review_companies($1, 'approved')", [ids["company"]])
    assert await visible(student) == (1, 0, 3)
    rows = await as_api.run(
        student,
        "select id, round_name, company_name from app.list_questions(p_company => $1)",
        ids["company"],
    )
    assert {(r["id"], r["round_name"], r["company_name"]) for r in rows} == {
        (hr, None, "Acme Technologies"),
        (percent, None, "Acme Technologies"),
    }
    await as_api.run(admin, "select app.review_rounds($1, 'approved')", ids["rounds"][:1])
    assert await visible(student) == (1, 1, 3)

    # The reviewer is stamped by the database.
    row = await admin_db.fetchrow("select * from app.questions where id = $1", hr)
    assert row is not None
    assert (row["status"], row["reviewed_by"], row["review_note"]) == (
        "approved",
        trainer.id,
        "Checked",
    )
    assert row["reviewed_at"] is not None and row["edited_at"] is None

    # Rejected or sent back: gone again for students.
    await as_api.run(
        trainer, "select app.review_questions($1, 'rejected', 'Cannot verify')", [percent]
    )
    await as_api.run(trainer, "select app.review_questions($1, 'draft')", [hr])
    assert await listed(student) == {general}
    # The company itself rejected: its rounds and questions go with it.
    await as_api.run(trainer, "select app.review_questions($1, 'approved')", [hr, percent])
    await as_api.run(
        admin, "select app.review_companies($1, 'rejected', 'Wrong company')", [ids["company"]]
    )
    assert await visible(student) == (0, 0, 1)
    assert (
        await sqlstate(as_api.run(student, "select * from app.question_answer($1)", hr)) == "P0002"
    )

    # Review argument rules.
    review = "select app.review_questions($1::uuid[], $2::app.review_status, $3)"
    assert await sqlstate(as_api.run(trainer, review, [], "approved", None)) == "22023"
    assert await sqlstate(as_api.run(trainer, review, [hr, hr], "approved", None)) == "22023"
    assert await sqlstate(as_api.run(trainer, review, [hr], None, None)) == "22023"
    assert await sqlstate(as_api.run(trainer, review, [hr], "approved", "x" * 1001)) == "22023"
    assert (
        await sqlstate(
            as_api.run(trainer, review, [uuid.uuid4() for _ in range(201)], "approved", None)
        )
        == "22023"
    )
    # All or nothing.
    assert (
        await sqlstate(as_api.run(trainer, review, [general, uuid.uuid4()], "rejected", None))
        == "P0002"
    )
    assert (
        await admin_db.fetchval("select status::text from app.questions where id = $1", general)
        == "approved"
    )


async def test_features_gate_the_bank_separately(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    tag = uuid.uuid4().hex[:8]
    admin = await world.user("admin")
    student = await world.student()
    general = await world.user("user")
    await do_import(as_api, admin, bank_payload(tag))
    ids = await bank_ids(admin_db, tag)
    await as_api.run(admin, "select app.review_companies($1, 'approved')", [ids["company"]])
    await as_api.run(admin, "select app.review_rounds($1, 'approved')", ids["rounds"])
    await as_api.run(admin, "select app.review_questions($1, 'approved')", ids["questions"])

    async def counts(actor: Actor) -> tuple[int, int, int]:
        c = await as_api.run(actor, "select 1 from app.companies where id = $1", ids["company"])
        r = await as_api.run(
            actor, "select 1 from app.company_rounds where company_id = $1", ids["company"]
        )
        q = await as_api.run(
            actor, "select 1 from app.questions where id = any($1)", ids["questions"]
        )
        return len(c), len(r), len(q)

    assert await counts(student) == (1, 2, 3)
    assert await counts(general) == (0, 0, 0)  # enrolled only
    assert await sqlstate(as_api.run(general, "select * from app.list_questions()")) == "42501"

    await admin_db.execute(
        "update app.feature_access set mode = 'coming_soon' where feature_key = 'companies'"
    )
    assert await counts(student) == (0, 0, 3)
    # The question list still names the company of a question.
    rows = await as_api.run(
        student, "select company_slug from app.list_questions(p_company => $1)", ids["company"]
    )
    assert {r["company_slug"] for r in rows} == {f"acme-{tag}"}
    await admin_db.execute(
        "update app.feature_access set mode = 'coming_soon' where feature_key = 'question_bank'"
    )
    assert await counts(student) == (0, 0, 0)
    assert await sqlstate(as_api.run(student, "select * from app.list_questions()")) == "42501"
    assert (
        await sqlstate(
            as_api.run(student, "select * from app.question_answer($1)", ids["questions"][0])
        )
        == "42501"
    )


async def test_import_is_idempotent_and_never_undoes_a_review(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    tag = uuid.uuid4().hex[:8]
    admin = await world.user("admin")
    trainer = await world.user("trainer")
    payload = bank_payload(tag)
    await do_import(as_api, admin, payload)
    ids = await bank_ids(admin_db, tag)
    hr, percent, general = ids["questions"]

    # The same file again: nothing happens.
    before = await admin_db.fetch(
        "select id, updated_at from app.questions where id = any($1)", ids["questions"]
    )
    again = await do_import(as_api, admin, payload)
    assert again["companies"] == {
        "inserted": 0,
        "updated": 0,
        "unchanged": 1,
        "protected": 0,
        "skipped": 0,
    }
    assert again["rounds"] == {
        "inserted": 0,
        "updated": 0,
        "unchanged": 2,
        "protected": 0,
        "skipped": 0,
    }
    assert again["questions"]["unchanged"] == 3 and again["questions"]["inserted"] == 0
    after = await admin_db.fetch(
        "select id, updated_at from app.questions where id = any($1)", ids["questions"]
    )
    assert {tuple(r.values()) for r in before} == {tuple(r.values()) for r in after}
    # An untouched draft follows the file.
    payload["questions"][2]["working"] = "Rates add: 1/10 + 1/15 = 1/6, so 6 days."
    payload["companies"][0]["rounds"][0]["duration_minutes"] = 100
    changed = await do_import(as_api, admin, payload)
    assert changed["questions"]["updated"] == 1 and changed["rounds"]["updated"] == 1
    assert (
        await admin_db.fetchval("select edited_at from app.questions where id = $1", general)
        is None
    )

    # A reviewer rejects one question, edits another, approves the company.
    await as_api.run(
        trainer, "select app.review_questions($1, 'rejected', 'Not from this company')", [percent]
    )
    await as_api.run(
        trainer,
        "update app.questions set model_answer = 'Keep it to one minute.' where id = $1",
        hr,
    )
    await as_api.run(trainer, "select app.review_companies($1, 'approved')", [ids["company"]])
    await as_api.run(
        trainer,
        "update app.company_rounds set description = 'Edited by a trainer.' where id = $1",
        ids["rounds"][1],
    )
    edited = await admin_db.fetchrow(
        "select edited_by, edited_at, status::text from app.questions where id = $1", hr
    )
    assert edited is not None and edited["edited_by"] == trainer.id and edited["status"] == "draft"

    # The file changes all of them. None of the reviewed rows moves.
    payload["companies"][0]["about"] = "Rewritten by the importer."
    payload["companies"][0]["rounds"][1]["description"] = "Rewritten by the importer."
    payload["questions"][0]["answer"] = "Rewritten by the importer."
    payload["questions"][1]["answer"] = "Rewritten by the importer."
    final = await do_import(as_api, admin, payload)
    assert final["companies"]["protected"] == 1
    assert final["rounds"] == {
        "inserted": 0,
        "updated": 0,
        "unchanged": 1,
        "protected": 1,
        "skipped": 0,
    }
    assert final["questions"] == {
        "inserted": 0,
        "updated": 0,
        "unchanged": 1,
        "protected": 2,
        "skipped": 0,
        "round_not_found": 0,
    }
    rows = {
        r["id"]: r
        for r in await admin_db.fetch(
            "select id, status::text, model_answer, review_note from app.questions where id = any($1)",
            ids["questions"],
        )
    }
    assert (rows[percent]["status"], rows[percent]["model_answer"]) == ("rejected", "30")
    assert rows[percent]["review_note"] == "Not from this company"
    assert (rows[hr]["status"], rows[hr]["model_answer"]) == ("draft", "Keep it to one minute.")
    company = await admin_db.fetchrow(
        "select status::text, about from app.companies where id = $1", ids["company"]
    )
    assert company is not None and tuple(company.values()) == ("approved", "A services company.")
    assert (
        await admin_db.fetchval(
            "select description from app.company_rounds where id = $1", ids["rounds"][1]
        )
        == "Edited by a trainer."
    )
    # Different spacing and capitals are still the same (rejected) question.
    spaced = {
        "questions": [{**payload["questions"][0], "prompt": f"  what IS 20% of   150?\n({tag}) "}]
    }
    assert (await do_import(as_api, admin, spaced))["questions"]["protected"] == 1
    assert (
        await admin_db.fetchval(
            "select count(*) from app.questions where prompt like $1", f"%({tag})%"
        )
        == 3
    )


async def test_import_skips_what_it_cannot_trace_or_trust(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    tag = uuid.uuid4().hex[:8]
    admin = await world.user("admin")
    good = bank_payload(tag)
    base = good["questions"][0]

    def variant(n: int, **changes: Any) -> dict[str, Any]:
        return {**base, "prompt": f"Variant {n}? ({tag})", **changes}

    payload = {
        "companies": [
            good["companies"][0],
            {"slug": f"nosource-{tag}", "name": "No Source", "checked_on": "2026-12-20"},
            {
                "slug": f"http-{tag}",
                "name": "Plain",
                "source_url": "http://example.com",
                "checked_on": "2026-12-20",
            },
            {
                "slug": "Bad Slug!",
                "name": "Bad",
                "source_url": "https://example.com",
                "checked_on": "2026-12-20",
            },
            {"slug": f"nodate-{tag}", "name": "No Date", "source_url": "https://example.com"},
            {
                "slug": f"rounds-{tag}",
                "name": "Rounds",
                "source_url": "https://example.com/r",
                "checked_on": "2026-12-21",
                "rounds": [
                    {"name": "Fine"},
                    {"name": "Bad sections", "sections": [{"questions": 5}]},
                    {"name": "Bad date", "checked_on": "not a date"},
                    {"description": "No name"},
                ],
            },
        ],
        "questions": [
            base,
            variant(1, source_url=None),
            variant(2, source_url="   "),
            variant(3, source_url="ftp://example.com/x"),
            variant(4, company_slug=f"unknown-{tag}"),
            variant(5, correct_index=4),
            variant(6, options=["only one"], correct_index=0),
            variant(7, kind="riddle"),
            variant(8, difficulty="impossible"),
            variant(9, year_reported="last year"),
            variant(10, topic=""),
            {**base, "prompt": "   "},
            variant(11, round_name="No such round"),
            "not an object",
        ],
    }
    result = await do_import(as_api, admin, payload)
    assert result["companies"] == {
        "inserted": 2,
        "updated": 0,
        "unchanged": 0,
        "protected": 0,
        "skipped": 4,
    }
    assert result["rounds"] == {
        "inserted": 3,
        "updated": 0,
        "unchanged": 0,
        "protected": 0,
        "skipped": 3,
    }
    assert result["questions"] == {
        "inserted": 2,
        "updated": 0,
        "unchanged": 0,
        "protected": 0,
        "skipped": 12,
        "round_not_found": 1,
    }
    reasons = {(p["type"], p["ref"].split(" (")[0]): p["reason"] for p in result["problems"]}
    assert reasons[("company", f"nosource-{tag}")] == "no source url"
    assert reasons[("company", f"http-{tag}")] == "breaks the rule companies_source_https"
    assert reasons[("company", f"nodate-{tag}")] == "missing checked_on"
    assert (
        reasons[("round", f"rounds-{tag} / Bad sections")]
        == "breaks the rule company_rounds_sections_shape"
    )
    assert reasons[("round", f"rounds-{tag} / ")] == "no name"
    assert reasons[("question", "#2 Variant 1?")] == "no source url"
    assert reasons[("question", "#3 Variant 2?")] == "no source url"
    assert reasons[("question", "#4 Variant 3?")] == "breaks the rule questions_source_https"
    assert reasons[("question", "#5 Variant 4?")] == f"unknown company unknown-{tag}"
    assert (
        reasons[("question", "#6 Variant 5?")] == "breaks the rule questions_correct_is_an_option"
    )
    assert reasons[("question", "#7 Variant 6?")] == "breaks the rule questions_options_shape"
    assert reasons[("question", "#12 ")] == "no prompt"
    assert len(result["problems"]) == 19
    # Nothing without a source got in, and the good rows are all there.
    assert (
        await admin_db.fetchval(
            "select count(*) from app.questions where prompt like $1 and source_url !~ '^https://'",
            f"%({tag})",
        )
        == 0
    )
    assert (
        await admin_db.fetchval(
            "select count(*) from app.questions where prompt like $1", f"%({tag})"
        )
        == 2
    )
    for table in ("companies", "company_rounds", "questions"):
        with pytest.raises(asyncpg.NotNullViolationError):
            await admin_db.execute(f"update app.{table} set source_url = null")

    # Shape and size limits of the call itself.
    call = "select app.import_question_bank($1::jsonb)"
    for bad in ("[]", '"x"', '{"companies": {}}', '{"questions": 5}'):
        assert await sqlstate(as_api.run(admin, call, bad)) == "22023"
    assert (
        await sqlstate(as_api.run(admin, call, json.dumps({"questions": [{}] * 5001}))) == "22023"
    )
    assert (await do_import(as_api, admin, {}))["problems"] == []


async def test_staff_writes_are_always_drafts(world: World, as_api: AsApi) -> None:
    trainer = await world.user("trainer")
    admin = await world.user("admin")
    rows = await as_api.run(
        trainer,
        "insert into app.questions (topic, kind, source_url, prompt, status, reviewed_by, reviewed_at, created_by) "
        "values ('Tenses', 'verbal', 'https://example.com/q', $1, 'approved', $2, now(), $3) "
        "returning status::text, reviewed_by, reviewed_at, created_by, content_hash",
        f"Choose the correct tense. {uuid.uuid4().hex}",
        trainer.id,
        admin.id,
    )
    assert (
        rows[0]["status"],
        rows[0]["reviewed_by"],
        rows[0]["reviewed_at"],
        rows[0]["created_by"],
    ) == (
        "draft",
        None,
        None,
        trainer.id,
    )
    assert len(rows[0]["content_hash"]) == 64
    slug = f"direct-{uuid.uuid4().hex[:8]}"
    company = await as_api.run(
        admin,
        "insert into app.companies (slug, name, source_url, checked_on, status) "
        "values ($1, 'Direct', 'https://example.com', app.today(), 'approved') returning id, status::text",
        slug,
    )
    assert company[0]["status"] == "draft"
    # A trainer may edit but only an admin may delete.
    assert (
        await as_api.run(
            trainer, "delete from app.companies where id = $1 returning 1", company[0]["id"]
        )
        == []
    )
    assert (
        len(
            await as_api.run(
                admin, "delete from app.companies where id = $1 returning 1", company[0]["id"]
            )
        )
        == 1
    )
    # The correct answer must be one of the options.
    with pytest.raises(asyncpg.CheckViolationError):
        await as_api.run(
            trainer,
            "insert into app.questions (topic, kind, source_url, prompt, options, correct_index) "
            "values ('x', 'aptitude', 'https://example.com', $1, '[\"a\", \"b\"]', 2)",
            f"Out of range {uuid.uuid4().hex}",
        )


async def test_answers_are_revealed_one_at_a_time_and_progress_is_private(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    tag = uuid.uuid4().hex[:8]
    admin = await world.user("admin")
    alice = await world.student()
    bob = await world.student()
    await do_import(as_api, admin, bank_payload(tag))
    ids = await bank_ids(admin_db, tag)
    hr, percent, general = ids["questions"]
    await as_api.run(admin, "select app.review_companies($1, 'approved')", [ids["company"]])
    await as_api.run(admin, "select app.review_rounds($1, 'approved')", ids["rounds"])
    await as_api.run(admin, "select app.review_questions($1, 'approved')", ids["questions"])

    rows = await as_api.run(
        alice, "select * from app.list_questions(p_company => $1)", ids["company"]
    )
    assert {r["id"] for r in rows} == {hr, percent}
    for row in rows:
        assert not {"correct_index", "model_answer", "working", "answer"} & set(row.keys())
        assert row["has_answer"] and not row["revealed"] and not row["known"]
    by_id = {r["id"]: r for r in rows}
    assert by_id[percent]["round_name"] == "Online test" and by_id[percent]["verified"]
    assert json.loads(by_id[percent]["options"]) == ["20", "30", "40", "50"]

    # Filters and paging.
    async def ids_of(**filters: Any) -> list[uuid.UUID]:
        names = ", ".join(f"{k} => ${i + 1}" for i, k in enumerate(filters))
        found = await as_api.run(
            alice, f"select id from app.list_questions({names})", *filters.values()
        )
        return [r["id"] for r in found if r["id"] in ids["questions"]]

    assert await ids_of(p_company=ids["company"], p_kind="hr") == [hr]
    assert await ids_of(p_company=ids["company"], p_difficulty="easy") == [percent]
    assert await ids_of(p_round=ids["rounds"][0]) == [percent]
    assert await ids_of(p_company=ids["company"], p_topic=" percentages ") == [percent]
    assert general in await ids_of(p_general_only=True, p_limit=50)
    first = await ids_of(p_company=ids["company"], p_limit=1)
    second = await ids_of(p_company=ids["company"], p_limit=1, p_after=first[0])
    assert sorted(first + second) == sorted([hr, percent]) and first[0] < second[0]
    assert await ids_of(p_company=ids["company"], p_after=second[0]) == []
    assert (
        await sqlstate(as_api.run(alice, "select * from app.list_questions(p_limit => 51)"))
        == "22023"
    )

    answer = (await as_api.run(alice, "select * from app.question_answer($1)", percent))[0]
    assert dict(answer) == {
        "correct_index": 1,
        "model_answer": "30",
        "working": "150 x 20 / 100 = 30.",
        "verified": True,
    }
    await as_api.run(alice, "select * from app.question_answer($1)", percent)
    await as_api.run(alice, "select app.set_question_progress($1, true, null)", percent)
    await as_api.run(alice, "select app.set_question_progress($1, null, true)", hr)
    mine = {
        r["question_id"]: (r["known"], r["bookmarked"], r["revealed_count"])
        for r in await as_api.run(alice, "select * from app.question_progress")
    }
    assert mine == {percent: (True, False, 2), hr: (False, True, 0)}
    assert await ids_of(p_bookmarked_only=True) == [hr]
    assert await as_api.run(bob, "select * from app.question_progress") == []
    assert (
        await as_api.run(bob, "select * from app.list_questions(p_bookmarked_only => true)") == []
    )
    assert (
        len(
            await as_api.run(
                admin, "select 1 from app.question_progress where user_id = $1", alice.id
            )
        )
        == 2
    )


# --- AI practice ----------------------------------------------------------------------


async def start_interview(as_api: AsApi, actor: Actor, **extra: Any) -> uuid.UUID:
    names = "".join(f", {k} => ${i + 1}" for i, k in enumerate(extra))
    rows = await as_api.run(
        actor,
        f"select app.start_ai_session('mock_interview', p_role => 'Software engineer'{names}) as id",
        *extra.values(),
    )
    session_id: uuid.UUID = rows[0]["id"]
    return session_id


async def test_daily_ai_limit_holds_under_parallel_claims(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await world.student()
    claim = "select app.claim_ai_use($1::app.ai_kind)"

    results = await asyncio.gather(
        *(sqlstate(as_api.run(student, claim, "mock_interview")) for _ in range(12))
    )
    assert sorted(r or "ok" for r in results) == ["WZ701"] * 9 + ["ok"] * 3
    # The other kind has its own count.
    results = await asyncio.gather(
        *(sqlstate(as_api.run(student, claim, "extempore")) for _ in range(8))
    )
    assert sorted(r or "ok" for r in results) == ["WZ701"] * 3 + ["ok"] * 5
    usage = await as_api.run(student, "select * from app.ai_usage_today()")
    assert [tuple(r.values()) for r in usage] == [("mock_interview", 3, 3), ("extempore", 5, 5)]
    stored = await admin_db.fetch(
        "select day, count from app.ai_usage where user_id = $1", student.id
    )
    assert {r["day"] for r in stored} == {await admin_db.fetchval("select app.today()")}

    # Starting sessions in parallel is limited in the same way.
    other = await world.student()
    results = await asyncio.gather(*(sqlstate(start_interview(as_api, other)) for _ in range(7)))
    assert sorted(r or "ok" for r in results) == ["WZ701"] * 4 + ["ok"] * 3
    sessions = await admin_db.fetch(
        "select status::text from app.ai_sessions where user_id = $1", other.id
    )
    assert sorted(r["status"] for r in sessions) == ["abandoned", "abandoned", "active"]

    # A limit of zero closes the tool; yesterday's use does not count today; staff are not limited.
    await setting(admin_db, "ai_daily_extempore", 0)
    fresh = await world.student()
    assert await sqlstate(as_api.run(fresh, claim, "extempore")) == "WZ701"
    await admin_db.execute("update app.ai_usage set day = day - 1 where user_id = $1", student.id)
    assert await sqlstate(as_api.run(student, claim, "mock_interview")) is None
    trainer = await world.user("trainer")
    for _ in range(5):
        assert await sqlstate(as_api.run(trainer, claim, "mock_interview")) is None
    assert await sqlstate(as_api.run(student, claim, None)) == "22023"


async def test_ai_practice_is_closed_until_switched_on(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    await admin_db.execute(
        "update app.feature_access set mode = 'coming_soon' where feature_key = 'ai_practice'"
    )
    student = await world.student()
    blocked = await world.student()
    await admin_db.execute("update app.profiles set status = 'blocked' where id = $1", blocked.id)
    for actor in (student, blocked, None):
        for call in (
            "select app.start_ai_session('mock_interview', p_role => 'Analyst')",
            "select app.claim_ai_use('extempore')",
            "select * from app.random_extempore_topic()",
        ):
            assert await sqlstate(as_api.run(actor, call)) == "42501", call
    assert (
        await admin_db.fetchval("select count(*) from app.ai_usage where user_id = $1", student.id)
        == 0
    )
    # Staff can try it before launch.
    admin = await world.user("admin")
    assert await start_interview(as_api, admin)


async def test_ai_session_lifecycle_and_limits(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await world.student()
    await setting(admin_db, "ai_max_turns", 2)
    turn = "select app.add_ai_turn($1, $2::app.ai_speaker, $3, $4, $5) as n"
    finish = "select app.finish_ai_session($1, $2::jsonb)"
    feedback = json.dumps({"content": {"score": 4, "comment": "Clear."}, "overall": "Good."})

    session = await start_interview(
        as_api, student, p_company_name="Acme", p_provider="gemini", p_model="gemini-flash"
    )
    assert (
        await as_api.run(
            student, turn, session, "interviewer", "Tell me about yourself.", None, None
        )
    )[0]["n"] == 1
    # Nothing to assess yet.
    assert await sqlstate(as_api.run(student, finish, session, feedback)) == "WZ704"
    assert (
        await as_api.run(
            student, turn, session, "student", "  I am a final year   student. ", 12, None
        )
    )[0]["n"] == 2
    await as_api.run(student, turn, session, "interviewer", "Why this role?", None, None)
    await as_api.run(
        student, turn, session, "student", "Because I enjoy solving problems.", None, 5
    )
    # Two answers is the limit set above; the interviewer gets one turn more.
    assert (
        await sqlstate(as_api.run(student, turn, session, "student", "One more.", None, None))
        == "WZ703"
    )
    await as_api.run(student, turn, session, "interviewer", "Thank you.", None, None)
    assert (
        await sqlstate(as_api.run(student, turn, session, "interviewer", "And again.", None, None))
        == "WZ703"
    )

    # Argument rules.
    for bad in (
        (session, "student", "", None, None),
        (session, "student", "x" * 4001, None, None),
        (session, None, "Hello", None, None),
        (session, "student", "Hello", -1, None),
        (session, "student", "Hello", 3601, None),
        (session, "student", "Hello", None, 4001),
    ):
        assert await sqlstate(as_api.run(student, turn, *bad)) == "22023"
    for bad_feedback in ("[]", '"text"', json.dumps({"x": "y" * 20001})):
        assert await sqlstate(as_api.run(student, finish, session, bad_feedback)) == "22023"

    await as_api.run(
        student, "select app.finish_ai_session($1, $2::jsonb, 'groq', 'llama')", session, feedback
    )
    assert await sqlstate(as_api.run(student, finish, session, feedback)) == "WZ702"
    assert (
        await sqlstate(as_api.run(student, turn, session, "student", "Late.", None, None))
        == "WZ702"
    )
    assert (await as_api.run(student, "select app.abandon_ai_session($1, true) as r", session))[0][
        "r"
    ] is False

    turns = await as_api.run(
        student, "select * from app.ai_turns where session_id = $1 order by position", session
    )
    assert [
        (t["position"], t["speaker"], t["content"], t["duration_seconds"], t["word_count"])
        for t in turns
    ] == [
        (1, "interviewer", "Tell me about yourself.", None, None),
        (2, "student", "I am a final year   student.", 12, 6),
        (3, "interviewer", "Why this role?", None, None),
        (4, "student", "Because I enjoy solving problems.", None, 5),
        (5, "interviewer", "Thank you.", None, None),
    ]
    mine = await as_api.run(student, "select * from app.my_ai_sessions()")
    assert len(mine) == 1
    row = dict(mine[0])
    assert (row["id"], row["kind"], row["role_title"], row["company_name"], row["status"]) == (
        session,
        "mock_interview",
        "Software engineer",
        "Acme",
        "finished",
    )
    assert (row["turn_count"], row["student_turns"]) == (5, 2) and json.loads(
        row["feedback"]
    ) == json.loads(feedback)
    stored = await admin_db.fetchrow(
        "select provider, model from app.ai_sessions where id = $1", session
    )
    assert stored is not None and tuple(stored.values()) == ("groq", "llama")

    # Starting again closes a session left open; an old session cannot be continued.
    second = await start_interview(as_api, student)
    third = await start_interview(as_api, student)
    assert (
        await admin_db.fetchval("select status::text from app.ai_sessions where id = $1", second)
        == "abandoned"
    )
    await admin_db.execute(
        "update app.ai_sessions set started_at = now() - interval '4 hours' where id = $1", third
    )
    assert (
        await sqlstate(as_api.run(student, turn, third, "student", "Still there?", None, None))
        == "WZ702"
    )
    assert await sqlstate(start_interview(as_api, student)) == "WZ701"

    # Start rules.
    start = "select app.start_ai_session($1::app.ai_kind, $2, $3, $4, $5, $6, $7)"
    fresh = await world.student()
    topic = (await as_api.run(fresh, "select * from app.random_extempore_topic()"))[0]
    for bad in (
        ("mock_interview", None, None, None, None, None, None),
        ("mock_interview", "x" * 121, None, None, None, None, None),
        ("mock_interview", "Analyst", None, "x" * 121, None, None, None),
        ("mock_interview", "Analyst", None, None, topic["id"], None, None),
        ("mock_interview", "Analyst", None, None, None, "Not A Provider", None),
        ("mock_interview", "Analyst", None, None, None, None, "m" * 81),
        ("extempore", None, None, None, None, None, None),
        ("extempore", "Analyst", None, None, topic["id"], None, None),
        (None, "Analyst", None, None, None, None, None),
    ):
        assert await sqlstate(as_api.run(fresh, start, *bad)) == "22023", bad
    for missing in (
        ("mock_interview", "Analyst", uuid.uuid4(), None, None, None, None),
        ("extempore", None, None, None, uuid.uuid4(), None, None),
    ):
        assert await sqlstate(as_api.run(fresh, start, *missing)) == "P0002"
    assert (
        await admin_db.fetchval("select count(*) from app.ai_usage where user_id = $1", fresh.id)
        == 0
    )


async def test_ai_company_must_be_approved_and_refund_rules(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    tag = uuid.uuid4().hex[:8]
    admin = await world.user("admin")
    student = await world.student()
    await do_import(as_api, admin, bank_payload(tag))
    company = (await bank_ids(admin_db, tag))["company"]

    assert await sqlstate(start_interview(as_api, student, p_company=company)) == "P0002"
    await as_api.run(admin, "select app.review_companies($1, 'approved')", [company])
    assert (
        await sqlstate(start_interview(as_api, student, p_company=company, p_company_name="Also"))
        == "22023"
    )
    session = await start_interview(as_api, student, p_company=company)
    row = await admin_db.fetchrow(
        "select company_id, company_name from app.ai_sessions where id = $1", session
    )
    assert row is not None and tuple(row.values()) == (company, "Acme Technologies")

    async def used() -> int:
        return int(
            await admin_db.fetchval(
                "select coalesce(sum(count), 0) from app.ai_usage where user_id = $1", student.id
            )
        )

    # The provider was busy before the student said anything: the use comes back.
    assert await used() == 1
    assert (await as_api.run(student, "select app.abandon_ai_session($1, true) as r", session))[0][
        "r"
    ] is True
    assert await used() == 0
    # Once the student has answered, it does not.
    session = await start_interview(as_api, student)
    await as_api.run(student, "select app.add_ai_turn($1, 'student', 'My answer.')", session)
    assert (await as_api.run(student, "select app.abandon_ai_session($1, true) as r", session))[0][
        "r"
    ] is False
    assert await used() == 1
    # Without asking, nothing comes back; twice is harmless.
    session = await start_interview(as_api, student)
    assert (await as_api.run(student, "select app.abandon_ai_session($1) as r", session))[0][
        "r"
    ] is False
    assert (await as_api.run(student, "select app.abandon_ai_session($1, true) as r", session))[0][
        "r"
    ] is False
    assert await used() == 2


async def test_ai_sessions_are_private(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    alice = await world.student()
    bob = await world.student()
    trainer = await world.user("trainer")
    admin = await world.user("admin")
    session = await start_interview(as_api, alice)
    await as_api.run(alice, "select app.add_ai_turn($1, 'student', 'Something personal.')", session)

    for actor in (bob, trainer, None):
        assert await as_api.run(actor, "select * from app.ai_sessions where id = $1", session) == []
        assert (
            await as_api.run(actor, "select * from app.ai_turns where session_id = $1", session)
            == []
        )
        assert (
            await as_api.run(actor, "select * from app.ai_usage where user_id = $1", alice.id) == []
        )
    assert await as_api.run(bob, "select * from app.my_ai_sessions()") == []
    for call in (
        "select app.add_ai_turn($1, 'student', 'Injected.')",
        "select app.add_ai_turn($1, 'interviewer', 'Injected.')",
        "select app.finish_ai_session($1, '{}'::jsonb)",
        "select app.abandon_ai_session($1, true)",
    ):
        assert await sqlstate(as_api.run(bob, call, session)) == "P0002", call
        assert await sqlstate(as_api.run(trainer, call, session)) == "P0002", call
    assert (
        await admin_db.fetchval("select turn_count from app.ai_sessions where id = $1", session)
        == 1
    )

    # The owner and admins can read.
    assert (
        len(await as_api.run(alice, "select * from app.ai_turns where session_id = $1", session))
        == 1
    )
    assert (
        len(await as_api.run(admin, "select * from app.ai_turns where session_id = $1", session))
        == 1
    )
    assert len(await as_api.run(admin, "select * from app.ai_sessions where id = $1", session)) == 1
    # A blocked student's own rows are closed to them too.
    await admin_db.execute("update app.profiles set status = 'blocked' where id = $1", alice.id)
    assert await as_api.run(alice, "select * from app.ai_sessions") == []
    assert await as_api.run(alice, "select * from app.ai_turns") == []

    # Nothing personal is kept in these tables.
    for table in ("ai_sessions", "ai_turns", "ai_usage"):
        columns = {
            r["column_name"]
            for r in await admin_db.fetch(
                "select column_name from information_schema.columns where table_schema = 'app' and table_name = $1",
                table,
            )
        }
        assert not columns & {"full_name", "name", "email", "phone", "student_name"}, table


async def test_extempore_topics(world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]) -> None:
    student = await world.student()
    trainer = await world.user("trainer")
    assert (
        await admin_db.fetchval("select count(*) from app.extempore_topics where is_active") >= 40
    )
    assert (
        await admin_db.fetchval("select count(distinct difficulty) from app.extempore_topics") == 3
    )

    # Students get one topic at a time from the function; the table is closed to them.
    assert await as_api.run(student, "select * from app.extempore_topics") == []
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(
            student, "insert into app.extempore_topics (topic) values ('My own topic here')"
        )
    assert len(await as_api.run(trainer, "select * from app.extempore_topics")) >= 40
    hard = (await as_api.run(student, "select * from app.random_extempore_topic('hard')"))[0]
    assert hard["difficulty"] == "hard" and len(hard["topic"]) >= 5

    # A session copies the topic text; the last five topics are not offered again.
    seen: set[uuid.UUID] = set()
    for _ in range(5):
        topic = (await as_api.run(student, "select * from app.random_extempore_topic()"))[0]
        assert topic["id"] not in seen
        seen.add(topic["id"])
        session = (
            await as_api.run(
                student,
                "select app.start_ai_session('extempore', p_topic => $1) as id",
                topic["id"],
            )
        )[0]["id"]
        stored = await admin_db.fetchrow(
            "select topic, topic_id, role_title from app.ai_sessions where id = $1", session
        )
        assert stored is not None and tuple(stored.values()) == (topic["topic"], topic["id"], None)
    for _ in range(20):
        again = (await as_api.run(student, "select id from app.random_extempore_topic()"))[0]
        assert again["id"] not in seen

    # A hidden topic cannot be used, and with none left there is a clear answer.
    await admin_db.execute(
        "update app.extempore_topics set is_active = false where id = $1", hard["id"]
    )
    try:
        assert (
            await sqlstate(
                as_api.run(
                    await world.student(),
                    "select app.start_ai_session('extempore', p_topic => $1)",
                    hard["id"],
                )
            )
            == "P0002"
        )
        async with admin_db.acquire() as conn, conn.transaction():
            await conn.execute("update app.extempore_topics set is_active = false")
            await conn.execute("select set_config('app.user_id', $1, true)", str(student.id))
            await conn.execute("set local role wingz_api")
            with pytest.raises(asyncpg.PostgresError) as none_left:
                async with conn.transaction():
                    await conn.fetch("select * from app.random_extempore_topic()")
            assert none_left.value.sqlstate == "P0002"
            await conn.execute("reset role")
            raise _Rollback
    except _Rollback:
        pass
    finally:
        await admin_db.execute(
            "update app.extempore_topics set is_active = true where id = $1", hard["id"]
        )


class _Rollback(Exception):
    """Raised on purpose to undo a transaction that switched every topic off."""
