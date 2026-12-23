"""The counselling fixes at the database (migration 20261226000303).

Each test connects as the API's database role, like tests/sql/test_phase3_database.py,
and shows a hole the security review found staying closed without the API's help.
"""

from __future__ import annotations

import asyncio
import datetime as dt
import uuid
from typing import Any

import asyncpg
import pytest

from app.core import ics
from tests.conftest import MIGRATIONS, Actor, AsApi, Database, World
from tests.sql.test_phase3_database import (
    WORKER_KEY,
    _phase3_defaults,  # noqa: F401  (autouse: opens the features, restores settings)
    book,
    make_trainer,
    setting,
    slots_after,
    sqlstate,
    try_book,
)

DAY = 24 * 60
MIGRATION_SQL = (MIGRATIONS / "20261226000303_counselling_fixes.sql").read_text()


async def cancel(as_api: AsApi, student: Actor, booking_id: uuid.UUID) -> None:
    await as_api.run(student, "select app.cancel_booking($1)", booking_id)


async def outbox(admin_db: asyncpg.Pool[Any], *, since: dt.datetime) -> list[asyncpg.Record]:
    rows: list[asyncpg.Record] = await admin_db.fetch(
        "select to_user_id, kind, payload::text as payload from app.email_outbox "
        "where created_at >= $1 order by created_at, id",
        since,
    )
    return rows


# --- M5: booking and cancelling over and over -------------------------------------


async def test_bookings_made_in_a_day_are_counted_even_when_cancelled(
    world: World, admin_db: asyncpg.Pool[Any], as_api: AsApi
) -> None:
    trainer = await make_trainer(world, admin_db)
    student = await world.student(fee=0)
    (slot,) = await slots_after(admin_db, trainer, DAY)
    assert await admin_db.fetchrow(
        "select value, min_value, max_value from app.settings "
        "where key = 'counselling_max_bookings_per_day'"
    ) == (6, 1, 50)

    before = await admin_db.fetchval("select count(*) from app.email_outbox")
    for _ in range(6):
        await cancel(as_api, student, await book(as_api, student, trainer, slot))
    # The seventh booking of the day is refused: the cancelled ones still count.
    assert await try_book(as_api, student, trainer, slot) == "WZ511"
    assert await admin_db.fetchval("select count(*) from app.email_outbox") - before == 24

    # Somebody else is not affected, and yesterday's bookings do not count.
    other = await world.student(fee=0)
    assert await try_book(as_api, other, trainer, slot) is None
    await admin_db.execute(
        "update app.bookings set created_at = now() - interval '25 hours' where student_id = $1",
        student.id,
    )
    (later,) = await slots_after(admin_db, trainer, 2 * DAY)
    assert await try_book(as_api, student, trainer, later) is None


async def test_a_move_counts_as_a_booking_and_a_refused_move_changes_nothing(
    world: World, admin_db: asyncpg.Pool[Any], as_api: AsApi
) -> None:
    await setting(admin_db, "counselling_max_bookings_per_day", 2)
    trainer = await make_trainer(world, admin_db)
    student = await world.student(fee=0)
    first, second, third = await slots_after(admin_db, trainer, DAY, 3)
    booking = await book(as_api, student, trainer, first)
    moved = (
        await as_api.run(student, "select app.reschedule_booking($1, $2) as id", booking, second)
    )[0]["id"]
    assert (
        await sqlstate(as_api.run(student, "select app.reschedule_booking($1, $2)", moved, third))
        == "WZ511"
    )
    assert await admin_db.fetchval(
        "select status::text from app.bookings where id = $1", moved
    ) == ("booked")
    # An admin may raise the limit, inside its range.
    admin = await world.user("admin")
    assert (
        await sqlstate(
            as_api.run(admin, "select app.set_setting('counselling_max_bookings_per_day', 51)")
        )
        == "22023"
    )
    await as_api.run(admin, "select app.set_setting('counselling_max_bookings_per_day', 3)")
    assert (
        await sqlstate(as_api.run(student, "select app.reschedule_booking($1, $2)", moved, third))
        is None
    )


# --- L3: one person, two roles, one instant ------------------------------------------


async def test_a_trainer_cannot_be_trainer_and_student_at_the_same_instant(
    world: World, admin_db: asyncpg.Pool[Any], as_api: AsApi
) -> None:
    one = await make_trainer(world, admin_db)
    two = await make_trainer(world, admin_db)
    student = await world.student(fee=0)
    slot, free = await slots_after(admin_db, one, DAY, 2)
    await book(as_api, student, one, slot)

    # `one` is the trainer of a session then, so cannot be a student then.
    assert await try_book(as_api, one, two, slot) == "WZ504"
    offered = await as_api.run(
        one, "select starts_at from app.open_slots(app.today(), app.today() + 20, $1)", two.id
    )
    assert slot not in {r["starts_at"] for r in offered}
    assert free in {r["starts_at"] for r in offered}

    # The other way round: `two` books a session as a student, and is then not
    # offered, or bookable, as a trainer for that time.
    await book(as_api, two, one, free)
    other = await world.student(fee=0)
    assert await try_book(as_api, other, two, free) == "WZ501"
    offered = await as_api.run(
        other, "select starts_at from app.open_slots(app.today(), app.today() + 20, $1)", two.id
    )
    assert free not in {r["starts_at"] for r in offered}
    assert slot in {r["starts_at"] for r in offered}


async def test_two_requests_at_once_cannot_put_a_trainer_in_two_sessions(
    world: World, admin_db: asyncpg.Pool[Any], as_api: AsApi
) -> None:
    await setting(admin_db, "counselling_max_bookings_per_day", 50)
    for _ in range(5):
        one = await make_trainer(world, admin_db)
        two = await make_trainer(world, admin_db)
        student = await world.student(fee=0)
        (slot,) = await slots_after(admin_db, one, DAY)
        results = await asyncio.gather(
            try_book(as_api, student, one, slot), try_book(as_api, one, two, slot)
        )
        # Exactly one wins; the other is told why, whichever of the two it is.
        assert sorted(results, key=str) in ([None, "WZ501"], [None, "WZ504"]), results
        assert (
            await admin_db.fetchval(
                "select count(*) from app.bookings where status = 'booked' "
                "and (trainer_id = $1 or student_id = $1) and starts_at = $2",
                one.id,
                slot,
            )
            == 1
        )


async def test_the_new_internal_functions_are_closed_to_the_api_role(
    world: World, as_api: AsApi
) -> None:
    admin = await world.user("admin")
    for call in (
        "select app.lock_booking_parties(gen_random_uuid(), gen_random_uuid())",
        "select app.queue_booking_email_to(null::app.bookings, 'booking_cancelled', 'trainer')",
    ):
        assert await sqlstate(as_api.run(admin, call)) == "42501"


# --- L4: students who are no longer entitled ----------------------------------------


async def test_the_link_is_withheld_once_counselling_is_no_longer_open_to_the_student(
    world: World, admin_db: asyncpg.Pool[Any], as_api: AsApi
) -> None:
    trainer = await make_trainer(world, admin_db)
    student = await world.student(fee=0)
    (slot,) = await slots_after(admin_db, trainer, DAY)
    booking = await book(as_api, student, trainer, slot)

    async def mine() -> asyncpg.Record:
        return (await as_api.run(student, "select * from app.my_bookings(1, 0, $1)", booking))[0]

    assert (await mine())["meeting_url"] == f"https://meet.example.com/{trainer.id}"
    await admin_db.execute(
        "update app.enrollments set status = 'cancelled' where user_id = $1", student.id
    )
    row = await mine()
    # Still theirs to see and to cancel, but without the link.
    assert row["meeting_url"] is None and row["status"] == "booked" and row["can_change"]
    await cancel(as_api, student, booking)
    assert (await mine())["status"] == "cancelled"


async def test_blocking_an_account_cancels_its_coming_sessions_and_tells_the_trainer(
    world: World, admin_db: asyncpg.Pool[Any], as_api: AsApi
) -> None:
    trainer = await make_trainer(world, admin_db)
    student = await world.student(fee=0)
    other = await world.student(fee=0)
    admin = await world.user("admin")
    coming, started = await slots_after(admin_db, trainer, DAY, 2)
    kept = await book(as_api, student, trainer, started)
    released = await book(as_api, student, trainer, coming)
    # One session is already under way: it is left for the trainer to record.
    await admin_db.execute(
        "alter table app.bookings disable trigger user; "
        "update app.bookings set starts_at = now() - interval '5 minutes', "
        "ends_at = now() + interval '25 minutes' where id = '" + str(kept) + "'; "
        "alter table app.bookings enable trigger user"
    )
    assert await try_book(as_api, other, trainer, coming) == "WZ503"

    since = await admin_db.fetchval("select clock_timestamp()")
    await as_api.run(
        admin,
        "update app.profiles set status = 'blocked', blocked_at = now() where id = $1",
        student.id,
    )
    row = await admin_db.fetchrow(
        "select status::text, cancel_reason, cancelled_by, cancelled_by_kind, cancelled_at "
        "from app.bookings where id = $1",
        released,
    )
    assert row is not None
    assert (row["status"], row["cancel_reason"], row["cancelled_by_kind"]) == (
        "cancelled",
        "Account on hold",
        "admin",
    )
    assert row["cancelled_by"] == admin.id and row["cancelled_at"] is not None
    assert await admin_db.fetchval("select status::text from app.bookings where id = $1", kept) == (
        "booked"
    )

    # Only the trainer is written to, once, and without the meeting link.
    mails = await outbox(admin_db, since=since)
    assert [(m["to_user_id"], m["kind"]) for m in mails] == [(trainer.id, "booking_cancelled")]
    assert '"audience": "trainer"' in mails[0]["payload"]
    assert '"cancel_reason": "Account on hold"' in mails[0]["payload"]
    assert "meet.example.com" not in mails[0]["payload"]

    # The slot is open again, and unblocking does not bring the session back.
    assert await try_book(as_api, other, trainer, coming) is None
    await as_api.run(admin, "update app.profiles set status = 'active' where id = $1", student.id)
    assert await admin_db.fetchval(
        "select status::text from app.bookings where id = $1", released
    ) == ("cancelled")
    # Unblocking queued nothing: the trainer's notice, and the other student's
    # two confirmation mails.
    assert len(await outbox(admin_db, since=since)) == 3


# --- L2: the meeting link -----------------------------------------------------------

BAD_LINKS = [
    "https://meet.google.com@evil.example/",
    "https://meet.google.com:pw@evil.example/abc",
    "https://meet.google.com\\@evil.example/",
    "https://meet.google.com\\.evil.example/",
    "https://meet.example.com/a\\b",
    "https://meet.example.com/a b",
    "https://meet.example.com/a\tb",
    "https://meet.example.com/a\nb",
    "https://meet.example.com/\x01",
    "https://meet.example.com/\x7f",
    "https://meet.example.com/\u00a0x",
    "https://meet.example.com/x\u202egpj.exe",
    "https://m\u0435et.example.com/abc",  # a Cyrillic letter in the host
    "https://\u4f8b\u3048.example/abc",
    "https://meet.example.com/\u00e9",
    'https://meet.example.com/"x',
    "https://meet.example.com/<x>",
    "https://localhost/abc",
    "https://-meet.example.com/abc",
    "https://meet..example.com/abc",
    "https://meet.example.com./abc",
    "https://[::1]/abc",
    "https://meet.example.com:port/abc",
    "https://meet.example.com:123456/abc",
    "https:///abc",
    "https://",
    "http://meet.example.com/abc",
    "javascript:alert(1)",
    " https://meet.example.com/abc",
    "https://meet.example.com/abc ",
    "https://meet.example.com/" + "a" * 480,
    "",
]

GOOD_LINKS = [
    "https://meet.google.com/abc-defg-hij",
    "HTTPS://Meet.Example.COM/Room_1",
    "https://zoom.us/j/1234567890?pwd=AbC123&x=%20y#frag",
    "https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0?context=%7b%7d",
    "https://xn--e1afmkfd.xn--p1ai/room",
    "https://meet.example.com:8443/x",
    "https://meet.example.com",
    "https://meet.example.com/user@room",  # "@" after the host names nothing
    "https://meet.example.com/" + "a" * 474,
]


async def test_the_database_and_the_calendar_file_agree_on_what_a_plain_link_is(
    admin_db: asyncpg.Pool[Any],
) -> None:
    for link in BAD_LINKS:
        assert not await admin_db.fetchval("select app.meeting_url_is_safe($1)", link), link
        assert ics.safe_meeting_url(link) is None, link
    for link in GOOD_LINKS:
        assert await admin_db.fetchval("select app.meeting_url_is_safe($1)", link), link
        assert ics.safe_meeting_url(link) == link, link
    assert await admin_db.fetchval("select app.meeting_url_is_safe(null)") is False


async def test_the_table_refuses_a_link_that_hides_its_host(
    world: World, admin_db: asyncpg.Pool[Any], as_api: AsApi
) -> None:
    trainer = await world.user("trainer")
    insert = (
        "insert into app.trainer_profiles (user_id, meeting_url, accepts_bookings) "
        "values ($1, $2, true) on conflict (user_id) do update set meeting_url = excluded.meeting_url"
    )
    for link in (
        "https://meet.google.com@evil.example/",
        "https://meet.google.com\\@evil.example/",
    ):
        with pytest.raises(asyncpg.CheckViolationError) as refused:
            await as_api.run(trainer, insert, trainer.id, link)
        assert refused.value.constraint_name == "trainer_profiles_meeting_https"
    await as_api.run(trainer, insert, trainer.id, "https://meet.google.com/abc-defg-hij")
    with pytest.raises(asyncpg.CheckViolationError):
        await as_api.run(
            trainer,
            "update app.trainer_profiles set meeting_url = $2 where user_id = $1",
            trainer.id,
            "https://meet.google.com:x@evil.example/",
        )


async def test_the_migration_clears_a_bad_link_already_stored_instead_of_stopping(
    world: World, database: Database
) -> None:
    """Run the migration again over a row the old rule let in. Inside one
    transaction that is rolled back, so nothing is left behind."""
    bad = await world.user("trainer")
    good = await world.user("trainer")
    conn = await asyncpg.connect(database.admin_dsn)
    try:
        transaction = conn.transaction()
        await transaction.start()
        try:
            await conn.execute(
                "alter table app.trainer_profiles drop constraint trainer_profiles_meeting_https"
            )
            await conn.execute(
                "insert into app.trainer_profiles (user_id, bio, meeting_url, accepts_bookings) "
                "values ($1, 'kept', 'https://meet.google.com@evil.example/', true), "
                "       ($2, 'kept', 'https://meet.google.com/abc', true)",
                bad.id,
                good.id,
            )
            await conn.execute(MIGRATION_SQL)
            rows = {
                r["user_id"]: (r["bio"], r["meeting_url"], r["accepts_bookings"])
                for r in await conn.fetch(
                    "select user_id, bio, meeting_url, accepts_bookings "
                    "from app.trainer_profiles where user_id = any($1)",
                    [bad.id, good.id],
                )
            }
            assert rows[bad.id] == ("kept", None, False)
            assert rows[good.id] == ("kept", "https://meet.google.com/abc", True)
            assert (
                await conn.fetchval(
                    "select count(*) from pg_constraint where conname = 'trainer_profiles_meeting_https'"
                )
                == 1
            )
        finally:
            await transaction.rollback()
    finally:
        await conn.close()


# --- Outbox retention ---------------------------------------------------------------


async def test_old_sent_and_failed_mails_are_purged_by_the_sender_only(
    world: World, admin_db: asyncpg.Pool[Any], as_api: AsApi, database: Database
) -> None:
    admin = await world.user("admin")
    trainer = await world.user("trainer")
    student = await world.student(fee=0)
    await admin_db.execute("delete from app.email_outbox")

    async def mail(status: str, days_old: int) -> uuid.UUID:
        mail_id: uuid.UUID = await admin_db.fetchval(
            "insert into app.email_outbox (to_user_id, kind, payload, status, created_at, sent_at) "
            "values ($1, 'booking_confirmed', '{}', $2::app.outbox_status, "
            "        now() - make_interval(days => $3), "
            "        case when $2 = 'sent' then now() - make_interval(days => $3) end) returning id",
            student.id,
            status,
            days_old,
        )
        return mail_id

    old_sent, old_failed = await mail("sent", 91), await mail("failed", 200)
    keep = [
        await mail("sent", 89),
        await mail("failed", 10),
        await mail("pending", 400),
        await mail("sending", 400),
    ]

    for actor in (student, trainer, None):
        assert await sqlstate(as_api.run(actor, "select app.purge_old_outbox()")) == "42501"
    for days in (6, 0, -1, 3651, None):
        assert await sqlstate(as_api.run(admin, "select app.purge_old_outbox($1)", days)) == "22023"
    assert await admin_db.fetchval("select count(*) from app.email_outbox") == 6

    assert (await as_api.run(admin, "select app.purge_old_outbox() as n"))[0]["n"] == 2
    left = {r["id"] for r in await admin_db.fetch("select id from app.email_outbox")}
    assert left == set(keep) and not left & {old_sent, old_failed}
    assert (await as_api.run(admin, "select app.purge_old_outbox() as n"))[0]["n"] == 0

    # The worker key works like it does for claiming; 30 days removes one more.
    async def as_worker(key: str) -> int:
        conn = await asyncpg.connect(database.api_dsn)
        try:
            async with conn.transaction():
                await conn.execute("select set_config('app.worker_key', $1, true)", key)
                removed: int = await conn.fetchval("select app.purge_old_outbox(30)")
                return removed
        finally:
            await conn.close()

    await admin_db.execute(
        "insert into app.service_keys (name, key_hash) "
        "values ('outbox', encode(sha256(convert_to($1, 'UTF8')), 'hex')) "
        "on conflict (name) do update set key_hash = excluded.key_hash",
        WORKER_KEY,
    )
    try:
        assert await sqlstate(as_worker(WORKER_KEY + "x")) == "42501"
        assert await as_worker(WORKER_KEY) == 1
    finally:
        await admin_db.execute("delete from app.service_keys")
    assert await admin_db.fetchval("select count(*) from app.email_outbox") == 3


@pytest.mark.parametrize("role", ["anon", "authenticated"])
async def test_browser_roles_get_nothing_from_the_new_functions(
    database: Database, role: str
) -> None:
    conn = await asyncpg.connect(database.admin_dsn)
    try:
        await conn.execute(f"set role {role}")
        for statement in (
            "select app.purge_old_outbox()",
            "select app.meeting_url_is_safe('https://meet.example.com/x')",
        ):
            with pytest.raises(asyncpg.InsufficientPrivilegeError):
                await conn.execute(statement)
    finally:
        await conn.close()
