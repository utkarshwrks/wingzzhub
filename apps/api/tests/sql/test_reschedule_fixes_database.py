"""Moving a session after the limits were lowered (migration 20261226000305).

Each test connects as the API's database role, like tests/sql/test_phase3_database.py.
A move gives one session back and takes one, so a limit an admin lowered
afterwards must not stop it; everything else about a move is as it was.
"""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Any

import asyncpg

from tests.conftest import MIGRATIONS, Actor, AsApi, World
from tests.sql.test_phase3_database import (
    _phase3_defaults,  # noqa: F401  (autouse: opens the features, restores settings)
    book,
    make_trainer,
    setting,
    slots_after,
    sqlstate,
    try_book,
)

DAY = 24 * 60
WEEK = dt.timedelta(days=7)
MIGRATION_SQL = (MIGRATIONS / "20261226000305_reschedule_and_limits.sql").read_text()
EARLIER_SQL = (MIGRATIONS / "20261226000303_counselling_fixes.sql").read_text()


async def move(
    as_api: AsApi, student: Actor, booking_id: uuid.UUID, starts_at: dt.datetime
) -> str | None:
    """The state code a move is refused with, or None when it is made."""
    return await sqlstate(
        as_api.run(student, "select app.reschedule_booking($1, $2)", booking_id, starts_at)
    )


async def booked_times(admin_db: asyncpg.Pool[Any], student: Actor) -> list[dt.datetime]:
    rows = await admin_db.fetch(
        "select starts_at from app.bookings where student_id = $1 and status = 'booked' "
        "order by starts_at",
        student.id,
    )
    return [r["starts_at"] for r in rows]


async def test_a_student_over_a_lowered_upcoming_limit_can_still_move_a_session(
    world: World, admin_db: asyncpg.Pool[Any], as_api: AsApi
) -> None:
    await setting(admin_db, "counselling_max_upcoming", 3)
    await setting(admin_db, "counselling_max_per_week", 10)
    await setting(admin_db, "counselling_max_bookings_per_day", 50)
    trainer = await make_trainer(world, admin_db)
    student = await world.student(fee=0)
    s1, s2, s3, s4, s5, spare = await slots_after(admin_db, trainer, DAY, 6)
    first = await book(as_api, student, trainer, s1)
    await book(as_api, student, trainer, s2)
    await book(as_api, student, trainer, s3)

    # The admin lowers the limit: the student now holds more than it allows.
    for lowered in (2, 1):
        await setting(admin_db, "counselling_max_upcoming", lowered)
        # One more session is refused ...
        assert await try_book(as_api, student, trainer, spare) == "WZ505"
        # ... but a move adds none, so it is made.
        target = s4 if lowered == 2 else s5
        assert await move(as_api, student, first, target) is None
        first = await admin_db.fetchval(
            "select id from app.bookings where rescheduled_from = $1", first
        )
    assert await booked_times(admin_db, student) == [s2, s3, s5]
    # Exactly at the limit, a move works as it always did.
    await setting(admin_db, "counselling_max_upcoming", 3)
    await setting(admin_db, "counselling_max_reschedules", 5)
    assert await move(as_api, student, first, s1) is None
    assert await try_book(as_api, student, trainer, s4) == "WZ505"


async def test_a_student_over_a_lowered_weekly_limit_can_move_within_the_same_days(
    world: World, admin_db: asyncpg.Pool[Any], as_api: AsApi
) -> None:
    await setting(admin_db, "counselling_max_upcoming", 10)
    await setting(admin_db, "counselling_max_per_week", 3)
    trainer = await make_trainer(world, admin_db)
    student = await world.student(fee=0)
    s1, s2, s3, s4 = await slots_after(admin_db, trainer, DAY, 4)
    first = await book(as_api, student, trainer, s1)
    await book(as_api, student, trainer, s2)
    last = await book(as_api, student, trainer, s3)

    await setting(admin_db, "counselling_max_per_week", 2)
    assert await try_book(as_api, student, trainer, s4) == "WZ506"
    # Later in the same week, and earlier: no 7 days hold more than before.
    assert await move(as_api, student, last, s4) is None
    (day_later,) = await slots_after(admin_db, trainer, 2 * DAY)
    assert await move(as_api, student, first, day_later) is None
    assert await booked_times(admin_db, student) == [s2, s4, day_later]


async def test_a_move_into_another_full_week_is_still_refused(
    world: World, admin_db: asyncpg.Pool[Any], as_api: AsApi
) -> None:
    await setting(admin_db, "counselling_max_upcoming", 10)
    await setting(admin_db, "counselling_max_per_week", 2)
    trainer = await make_trainer(world, admin_db)
    student = await world.student(fee=0)
    (early,) = await slots_after(admin_db, trainer, DAY)
    n1, n2, n3 = await slots_after(admin_db, trainer, 10 * DAY, 3)
    assert n1 - early >= WEEK  # two separate weeks
    booking = await book(as_api, student, trainer, early)
    await book(as_api, student, trainer, n1)
    await book(as_api, student, trainer, n2)

    # The week of n1 and n2 is full: the early session cannot join it, from
    # either side, and stays where it was.
    assert await move(as_api, student, booking, n3) == "WZ506"
    (before,) = await slots_after(admin_db, trainer, 9 * DAY)
    assert before < n1 and n1 - before < WEEK
    assert await move(as_api, student, booking, before) == "WZ506"
    assert await booked_times(admin_db, student) == [early, n1, n2]
    assert await admin_db.fetchval(
        "select status::text from app.bookings where id = $1", booking
    ) == ("booked")

    # With the limit lowered further the same holds, and a move inside the
    # early session's own days is made.
    await setting(admin_db, "counselling_max_per_week", 1)
    assert await move(as_api, student, booking, n3) == "WZ506"
    (next_day,) = await slots_after(admin_db, trainer, 2 * DAY)
    assert await move(as_api, student, booking, next_day) is None
    assert await booked_times(admin_db, student) == [next_day, n1, n2]


async def test_the_other_rules_of_a_move_are_unchanged(
    world: World, admin_db: asyncpg.Pool[Any], as_api: AsApi
) -> None:
    await setting(admin_db, "counselling_max_upcoming", 5)
    await setting(admin_db, "counselling_max_per_week", 5)
    trainer = await make_trainer(world, admin_db)
    student = await world.student(fee=0)
    other = await world.student(fee=0)
    s1, s2, s3, s4 = await slots_after(admin_db, trainer, DAY, 4)
    mine = await book(as_api, student, trainer, s1)
    await book(as_api, student, trainer, s2)
    await book(as_api, other, trainer, s3)
    # Over a lowered limit from here on: none of these is excused by that.
    await setting(admin_db, "counselling_max_upcoming", 1)

    assert await move(as_api, student, mine, s3) == "WZ503"  # somebody else's slot
    assert await move(as_api, student, mine, s2) == "WZ504"  # their own other session
    assert await move(as_api, student, mine, s1) == "22023"  # the time it already has
    assert await move(as_api, student, mine, s4 + dt.timedelta(minutes=7)) == "WZ501"
    assert await move(as_api, other, mine, s4) == "P0002"  # not theirs

    await setting(admin_db, "counselling_min_notice_minutes", 7 * DAY)
    assert await move(as_api, student, mine, s4) == "WZ502"
    await setting(admin_db, "counselling_min_notice_minutes", 120)

    await setting(admin_db, "counselling_cancel_cutoff_minutes", 7 * DAY)
    assert await move(as_api, student, mine, s4) == "WZ507"
    await setting(admin_db, "counselling_cancel_cutoff_minutes", 240)

    await setting(admin_db, "counselling_max_reschedules", 0)
    assert await move(as_api, student, mine, s4) == "WZ508"
    await setting(admin_db, "counselling_max_reschedules", 2)

    # Bookings made in a day: two were made, a move would be the third.
    await setting(admin_db, "counselling_max_bookings_per_day", 2)
    assert await move(as_api, student, mine, s4) == "WZ511"
    await setting(admin_db, "counselling_max_bookings_per_day", 6)

    # Nothing changed through all of that, and no mail was queued for a move.
    assert await booked_times(admin_db, student) == [s1, s2]
    assert (
        await admin_db.fetchval(
            "select count(*) from app.email_outbox "
            "where kind = 'booking_rescheduled' and to_user_id = $1",
            student.id,
        )
        == 0
    )
    assert await move(as_api, student, mine, s4) is None
    assert await move(as_api, student, mine, s1) == "WZ509"  # the old one is released
    assert await booked_times(admin_db, student) == [s2, s4]


async def test_a_new_booking_is_judged_exactly_as_before(
    world: World, admin_db: asyncpg.Pool[Any], as_api: AsApi
) -> None:
    await setting(admin_db, "counselling_max_upcoming", 2)
    await setting(admin_db, "counselling_max_per_week", 5)
    trainer = await make_trainer(world, admin_db)
    student = await world.student(fee=0)
    s1, s2, s3 = await slots_after(admin_db, trainer, DAY, 3)
    await book(as_api, student, trainer, s1)
    await book(as_api, student, trainer, s2)
    assert await try_book(as_api, student, trainer, s3) == "WZ505"
    await setting(admin_db, "counselling_max_upcoming", 5)
    await setting(admin_db, "counselling_max_per_week", 2)
    assert await try_book(as_api, student, trainer, s3) == "WZ506"
    await setting(admin_db, "counselling_max_per_week", 3)
    assert await try_book(as_api, student, trainer, s3) is None


async def test_the_migration_replaces_only_the_internal_function(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    # One function is redefined, with the arguments it had; the function a
    # student calls, its locks and its checks are the ones from before.
    assert MIGRATION_SQL.count("create or replace function") == 1
    signature = (
        "create or replace function app.place_booking(\n"
        "  p_student uuid, p_trainer uuid, p_starts_at timestamptz, p_topic text,\n"
        "  p_previous app.bookings default null\n"
        ") returns app.bookings\n"
        "language plpgsql set search_path = ''"
    )
    assert signature in MIGRATION_SQL and signature in EARLIER_SQL
    assert "revoke all on all functions in schema app from public;" in MIGRATION_SQL
    assert (
        await admin_db.fetchval(
            "select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace "
            "where n.nspname = 'app' and p.proname = 'place_booking'"
        )
        == 1
    )
    # Still closed to the API's role when called directly.
    admin = await world.user("admin")
    call = "select app.place_booking(gen_random_uuid(), gen_random_uuid(), now(), '')"
    assert await sqlstate(as_api.run(admin, call)) == "42501"
