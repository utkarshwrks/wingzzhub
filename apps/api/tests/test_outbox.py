"""The email outbox, end to end: booking -> queued mail -> sender -> marked."""

from __future__ import annotations

import datetime as dt
import json
from collections.abc import AsyncIterator
from typing import Any

import asyncpg
import httpx
import pytest
from fastapi import FastAPI

from app.core import outbox
from app.integrations.email import EmailAttachment
from scripts import send_outbox
from tests.conftest import Actor, Database, FakeEmailSender, World, make_settings
from tests.helpers_counselling import (
    API,
    booked,
    code,
    ics_props,
    iso,
    make_trainer,
    meeting_link,
    slots_after,
)

pytestmark = pytest.mark.usefixtures("counselling_open")

DAY = 24 * 60
WORKER_KEY = "outbox-worker-key-for-api-tests-0123456789"
HOSTILE_TOPIC = "HR round\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:<b>Free</b> money"


@pytest.fixture(autouse=True)
async def _empty_outbox(admin_db: asyncpg.Pool[Any]) -> AsyncIterator[None]:
    """Each test starts with nothing queued and no worker key, and leaves no key behind."""
    await admin_db.execute("delete from app.email_outbox")
    await admin_db.execute("delete from app.service_keys")
    yield
    await admin_db.execute("delete from app.service_keys")


async def people(world: World, admin_db: asyncpg.Pool[Any]) -> tuple[Actor, Actor, Actor]:
    trainer = await make_trainer(world, admin_db)
    student = await world.user("student", full_name="Ravi Student")
    await world.enroll(student, "spoken-english", fee=0)
    return trainer, student, await world.user("admin")


async def send_now(client: httpx.AsyncClient, admin: Actor, **body: Any) -> dict[str, Any]:
    response = await client.post(f"{API}/admin/outbox/send", json=body, headers=admin.headers)
    assert response.status_code == 200, response.text
    result: dict[str, Any] = response.json()
    return result


async def rows(admin_db: asyncpg.Pool[Any]) -> list[asyncpg.Record]:
    found: list[asyncpg.Record] = await admin_db.fetch(
        "select id, to_user_id, kind, status::text as status, attempts, last_error, "
        "next_attempt_at, sent_at, claimed_at from app.email_outbox order by created_at, id"
    )
    return found


def calendar(attachments: list[EmailAttachment]) -> dict[str, str]:
    (attachment,) = attachments
    assert attachment.filename == "wingz-session.ics"
    assert attachment.content_type == "text/calendar"
    props = ics_props(attachment.content.decode("utf-8"))
    assert dict(attachment.params)["method"] == props["METHOD"]
    return props


# --- The whole path ---------------------------------------------------------------------


async def test_booking_moving_and_cancelling_each_send_their_mails_once(
    client: httpx.AsyncClient,
    world: World,
    admin_db: asyncpg.Pool[Any],
    email_sender: FakeEmailSender,
) -> None:
    trainer, student, admin = await people(world, admin_db)
    s1, s2 = await slots_after(admin_db, trainer, DAY, 2)
    booking = await booked(client, student, trainer, s1, topic=HOSTILE_TOPIC)
    uid = f"booking-{booking['id']}@wingzhub"
    link = meeting_link(trainer)

    # Queued with the booking; the admin sees that mail is waiting, not what it says.
    waiting = await client.get(f"{API}/admin/outbox", headers=admin.headers)
    assert waiting.status_code == 200, waiting.text
    body = waiting.json()
    assert body["sender_configured"] is True
    assert body["counts"] == {"pending": 2, "sending": 0, "sent": 0, "failed": 0}
    assert body["page"] == {"total": 2, "limit": 25, "offset": 0}
    assert {(i["kind"], i["status"], i["attempts"]) for i in body["items"]} == {
        ("booking_confirmed", "pending", 0)
    }
    assert {i["to_name"] for i in body["items"]} == {"Ravi Student", "Asha Trainer"}
    assert set(body["items"][0]) == {
        "id",
        "kind",
        "status",
        "attempts",
        "last_error",
        "to_user_id",
        "to_name",
        "created_at",
        "next_attempt_at",
        "claimed_at",
        "sent_at",
    }
    for private in (student.email, trainer.email, link, "HR round", "payload"):
        assert private not in waiting.text

    result = await send_now(client, admin)
    assert result == {
        "configured": True,
        "claimed": 2,
        "sent": 2,
        "retry_later": 0,
        "gave_up": 0,
        "unmarked": 0,
    }
    assert sorted(m.to_email for m in email_sender.sent) == sorted([student.email, trainer.email])
    (to_student,) = email_sender.to(student.email)
    (to_trainer,) = email_sender.to(trainer.email)

    when = outbox.format_ist(s1)
    assert to_student.to_name == "Ravi Student"
    assert to_student.subject == f"Counselling session booked: {when}"
    assert "Your counselling session with Asha Trainer is booked." in to_student.text_body
    assert (
        f"When: {outbox.format_ist_range(s1, s1 + dt.timedelta(minutes=30))}"
        in to_student.text_body
    )
    assert f"Meeting link: {link}" in to_student.text_body
    assert (
        "Topic: HR round END:VEVENT BEGIN:VEVENT SUMMARY:<b>Free</b> money" in to_student.text_body
    )
    assert to_student.html_body is not None and "<b>" not in to_student.html_body
    assert "Ravi Student has booked a counselling session with you." in to_trainer.text_body
    # Each mail names its reader's own address only: never the other person's.
    for mail, other in ((to_student, trainer), (to_trainer, student)):
        raw = mail.text_body + (mail.html_body or "") + mail.attachments[0].content.decode()
        assert other.email not in raw

    props = calendar(to_student.attachments)
    assert props["METHOD"] == "REQUEST" and props["UID"] == uid and props["SEQUENCE"] == "0"
    assert props["DTSTART"] == s1.strftime("%Y%m%dT%H%M%SZ")
    assert props["ORGANIZER"] == "mailto:no-reply@wingz.test"
    assert props["ATTENDEE"] == f"mailto:{student.email}"
    assert props["URL"] == link
    assert calendar(to_trainer.attachments)["ATTENDEE"] == f"mailto:{trainer.email}"
    assert calendar(to_trainer.attachments)["SUMMARY"] == "Counselling session with Ravi Student"

    # Asking again sends nothing twice.
    assert (await send_now(client, admin))["claimed"] == 0
    assert len(email_sender.sent) == 2
    assert {
        (r["status"], r["attempts"], r["sent_at"] is not None) for r in await rows(admin_db)
    } == {("sent", 1, True)}

    # Moved: the same event, next revision, with what changed.
    moved = await client.post(
        f"{API}/counselling/bookings/{booking['id']}/reschedule",
        json={"starts_at": iso(s2)},
        headers=student.headers,
    )
    assert moved.status_code == 200, moved.text
    assert (await send_now(client, admin))["sent"] == 2
    to_student = email_sender.to(student.email)[-1]
    assert to_student.subject == f"Counselling session moved to {outbox.format_ist(s2)}"
    assert f"Old time: {when}" in to_student.text_body
    assert f"Meeting link: {link}" in to_student.text_body
    props = calendar(to_student.attachments)
    assert (props["METHOD"], props["UID"], props["SEQUENCE"]) == ("REQUEST", uid, "1")
    assert props["DTSTART"] == s2.strftime("%Y%m%dT%H%M%SZ")

    # Cancelled by the trainer: the same event again, removed, and no link anywhere.
    cancelled = await client.post(
        f"{API}/staff/counselling/bookings/{moved.json()['id']}/cancel",
        json={"reason": "I am unwell"},
        headers=trainer.headers,
    )
    assert cancelled.status_code == 200, cancelled.text
    assert (await send_now(client, admin, limit=5))["sent"] == 2
    to_student = email_sender.to(student.email)[-1]
    assert to_student.subject == f"Counselling session cancelled: {outbox.format_ist(s2)}"
    assert "Cancelled by: the trainer" in to_student.text_body
    assert "Reason: I am unwell" in to_student.text_body
    props = calendar(to_student.attachments)
    assert (props["METHOD"], props["UID"], props["SEQUENCE"]) == ("CANCEL", uid, "2")
    assert props["STATUS"] == "CANCELLED"
    raw = (
        to_student.text_body
        + (to_student.html_body or "")
        + to_student.attachments[0].content.decode()
    )
    assert link not in raw

    assert len(email_sender.sent) == 6
    assert [len(email_sender.to(a.email)) for a in (student, trainer)] == [3, 3]
    audited = await admin_db.fetch(
        "select details from app.audit_log where actor_id = $1 and action = 'outbox.send_requested' "
        "order by at",
        admin.id,
    )
    assert [json.loads(r["details"])["sent"] for r in audited] == [2, 0, 2, 2]
    assert student.email not in "".join(r["details"] for r in audited)

    sent = await client.get(
        f"{API}/admin/outbox", params={"status": "sent", "limit": 2}, headers=admin.headers
    )
    assert sent.json()["page"] == {"total": 6, "limit": 2, "offset": 0}
    assert len(sent.json()["items"]) == 2


async def test_with_no_mail_service_the_mail_waits(
    app: FastAPI, client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    assert getattr(app.state, "email_sender", None) is None
    trainer, student, admin = await people(world, admin_db)
    (slot,) = await slots_after(admin_db, trainer, DAY)
    await booked(client, student, trainer, slot)

    result = await send_now(client, admin)
    assert result == {
        "configured": False,
        "claimed": 0,
        "sent": 0,
        "retry_later": 0,
        "gave_up": 0,
        "unmarked": 0,
    }
    assert [(r["status"], r["attempts"], r["claimed_at"]) for r in await rows(admin_db)] == [
        ("pending", 0, None),
        ("pending", 0, None),
    ]
    listed = await client.get(f"{API}/admin/outbox", headers=admin.headers)
    assert listed.json()["sender_configured"] is False
    assert listed.json()["counts"]["pending"] == 2
    assert await outbox.send_pending(app.state.pool, None, WORKER_KEY) == outbox.OutboxResult(
        configured=False
    )


async def test_a_failed_send_is_kept_and_tried_again_later(
    client: httpx.AsyncClient,
    world: World,
    admin_db: asyncpg.Pool[Any],
    email_sender: FakeEmailSender,
) -> None:
    trainer, student, admin = await people(world, admin_db)
    s1, s2 = await slots_after(admin_db, trainer, DAY, 2)
    await booked(client, student, trainer, s1)

    email_sender.fail_next = 1
    result = await send_now(client, admin)
    assert (result["claimed"], result["sent"], result["retry_later"], result["gave_up"]) == (
        2,
        1,
        1,
        0,
    )
    assert len(email_sender.sent) == 1
    by_status = {r["status"]: r for r in await rows(admin_db)}
    assert set(by_status) == {"sent", "pending"}
    failed = by_status["pending"]
    assert failed["attempts"] == 1 and failed["last_error"] == "fake: HTTP 503"
    assert failed["next_attempt_at"] > dt.datetime.now(dt.UTC) + dt.timedelta(minutes=4)

    # Not due yet: nothing is claimed, nothing goes out twice.
    assert (await send_now(client, admin))["claimed"] == 0
    assert len(email_sender.sent) == 1

    # When it is due it goes out, once.
    await admin_db.execute(
        "update app.email_outbox set next_attempt_at = now() where id = $1", failed["id"]
    )
    result = await send_now(client, admin)
    assert (result["claimed"], result["sent"]) == (1, 1)
    assert sorted(m.to_email for m in email_sender.sent) == sorted([student.email, trainer.email])
    assert {(r["status"], r["last_error"]) for r in await rows(admin_db)} == {("sent", None)}

    # After the fifth failure a mail is given up on and shown as failed.
    await admin_db.execute("update app.settings set value = 5 where key like 'counselling_max%'")
    await booked(client, student, trainer, s2)
    await admin_db.execute("update app.email_outbox set attempts = 4 where status = 'pending'")
    email_sender.fail_next = 2
    result = await send_now(client, admin)
    assert (result["claimed"], result["sent"], result["retry_later"], result["gave_up"]) == (
        2,
        0,
        0,
        2,
    )
    assert (await send_now(client, admin))["claimed"] == 0
    listed = await client.get(
        f"{API}/admin/outbox", params={"status": "failed"}, headers=admin.headers
    )
    assert listed.json()["page"]["total"] == 2
    assert {(i["attempts"], i["last_error"]) for i in listed.json()["items"]} == {
        (5, "fake: HTTP 503")
    }
    assert student.email not in listed.text and trainer.email not in listed.text
    assert len(email_sender.sent) == 2


async def test_a_mail_that_cannot_be_written_or_addressed_fails_without_stopping_the_rest(
    client: httpx.AsyncClient,
    world: World,
    admin_db: asyncpg.Pool[Any],
    email_sender: FakeEmailSender,
) -> None:
    trainer, student, admin = await people(world, admin_db)
    (slot,) = await slots_after(admin_db, trainer, DAY)
    await booked(client, student, trainer, slot)
    # The student's row loses a fact the calendar needs.
    await admin_db.execute(
        "update app.email_outbox set payload = payload - 'ics_uid' where to_user_id = $1",
        student.id,
    )
    result = await send_now(client, admin)
    assert (result["claimed"], result["sent"], result["retry_later"]) == (2, 1, 1)
    assert [m.to_email for m in email_sender.sent] == [trainer.email]
    broken = next(r for r in await rows(admin_db) if r["to_user_id"] == student.id)
    assert broken["status"] == "pending"
    assert broken["last_error"] == "could not write the mail: the event id or revision is missing"

    # A blocked account is not written to at all. Blocking also cancels the
    # student's coming session, which queues one notice to the trainer.
    await admin_db.execute("update app.profiles set status = 'blocked' where id = $1", student.id)
    await admin_db.execute("update app.email_outbox set next_attempt_at = now()")
    assert (await send_now(client, admin))["claimed"] == 1
    broken = next(r for r in await rows(admin_db) if r["to_user_id"] == student.id)
    assert broken["status"] == "failed"
    assert broken["last_error"] == "the recipient is not an active account"
    assert [m.to_email for m in email_sender.sent] == [trainer.email, trainer.email]


# --- Who may send -------------------------------------------------------------------------


async def test_only_admins_reach_the_outbox(
    client: httpx.AsyncClient,
    world: World,
    admin_db: asyncpg.Pool[Any],
    email_sender: FakeEmailSender,
) -> None:
    trainer, student, _ = await people(world, admin_db)
    (slot,) = await slots_after(admin_db, trainer, DAY)
    await booked(client, student, trainer, slot)
    for actor in (student, trainer, await world.user("user")):
        listed = await client.get(f"{API}/admin/outbox", headers=actor.headers)
        assert listed.status_code == 403 and code(listed) == "forbidden"
        sent = await client.post(f"{API}/admin/outbox/send", json={}, headers=actor.headers)
        assert sent.status_code == 403 and code(sent) == "forbidden"
    assert (await client.post(f"{API}/admin/outbox/send", json={})).status_code == 401
    assert email_sender.sent == []
    assert {r["status"] for r in await rows(admin_db)} == {"pending"}

    admin = await world.user("admin")
    for body in ({"limit": 0}, {"limit": 21}, {"limit": "many"}, {"limit": 5, "to": "x@y.z"}):
        response = await client.post(f"{API}/admin/outbox/send", json=body, headers=admin.headers)
        assert response.status_code == 422, body
    for params in ({"status": "queued"}, {"limit": 0}, {"offset": -1}):
        response = await client.get(f"{API}/admin/outbox", params=params, headers=admin.headers)
        assert response.status_code == 422, params
    assert email_sender.sent == []


class Crash(BaseException):
    """The process dying in the middle of a send."""


class CrashingSender(FakeEmailSender):
    async def send(self, *args: Any, **kwargs: Any) -> None:
        raise Crash


async def test_the_worker_key_and_a_crash_in_the_middle(
    app: FastAPI,
    client: httpx.AsyncClient,
    world: World,
    admin_db: asyncpg.Pool[Any],
    database: Database,
) -> None:
    trainer, student, _ = await people(world, admin_db)
    (slot,) = await slots_after(admin_db, trainer, DAY)
    await booked(client, student, trainer, slot)
    pool = app.state.pool
    fake = FakeEmailSender()

    # Nobody: refused before the database is asked.
    with pytest.raises(ValueError, match="worker key or an admin"):
        await outbox.send_pending(pool, fake)
    with pytest.raises(ValueError, match="limit"):
        await outbox.send_pending(pool, fake, WORKER_KEY, 101)
    # A key the database does not know: refused by the database.
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await outbox.send_pending(pool, fake, WORKER_KEY)
    await admin_db.execute(
        "insert into app.service_keys (name, key_hash) "
        "values ('outbox', encode(sha256(convert_to($1, 'UTF8')), 'hex'))",
        WORKER_KEY,
    )
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await outbox.send_pending(pool, fake, WORKER_KEY + "-wrong")
    assert fake.sent == [] and {r["status"] for r in await rows(admin_db)} == {"pending"}

    # The process dies while sending: the claim was already committed, so the
    # next run does not send the batch again.
    with pytest.raises(Crash):
        await outbox.send_pending(pool, CrashingSender(), WORKER_KEY)
    assert [(r["status"], r["attempts"]) for r in await rows(admin_db)] == [
        ("sending", 1),
        ("sending", 1),
    ]
    assert (await outbox.send_pending(pool, fake, WORKER_KEY)).claimed == 0
    assert fake.sent == []

    # Ten minutes later the database offers them again, and they go out once.
    await admin_db.execute("update app.email_outbox set claimed_at = now() - interval '11 minutes'")
    result = await outbox.send_pending(pool, fake, WORKER_KEY)
    assert result == outbox.OutboxResult(configured=True, claimed=2, sent=2)
    assert sorted(m.to_email for m in fake.sent) == sorted([student.email, trainer.email])
    assert {(r["status"], r["attempts"]) for r in await rows(admin_db)} == {("sent", 2)}
    assert (await outbox.send_pending(pool, fake, WORKER_KEY)).claimed == 0

    # A single connection works too, but never from inside a transaction.
    await admin_db.execute(
        "update app.email_outbox set status = 'pending', next_attempt_at = now()"
    )
    conn = await asyncpg.connect(database.api_dsn)
    try:
        async with conn.transaction():
            with pytest.raises(RuntimeError, match="not inside a transaction"):
                await outbox.send_pending(conn, fake, WORKER_KEY)
        assert (await outbox.send_pending(conn, fake, WORKER_KEY, 1)).sent == 1
        # The key was set for those transactions only: it does not linger.
        assert await conn.fetchval("select current_setting('app.worker_key', true)") in (None, "")
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await conn.fetch("select * from app.claim_outbox(1)")
    finally:
        await conn.close()


async def test_many_mails_are_sent_in_small_batches(
    app: FastAPI, client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await make_trainer(world, admin_db)
    slots = await slots_after(admin_db, trainer, DAY, 8)
    for slot in slots:
        await booked(client, await world.student(fee=0), trainer, slot)
    await admin_db.execute(
        "insert into app.service_keys (name, key_hash) "
        "values ('outbox', encode(sha256(convert_to($1, 'UTF8')), 'hex'))",
        WORKER_KEY,
    )
    fake = FakeEmailSender()
    first = await outbox.send_pending(app.state.pool, fake, WORKER_KEY, 13)
    assert (first.claimed, first.sent) == (13, 13)
    rest = await outbox.send_pending(app.state.pool, fake, WORKER_KEY, 100)
    assert (rest.claimed, rest.sent) == (3, 3)
    assert len(fake.sent) == 16
    assert len({(m.to_email, m.attachments[0].content) for m in fake.sent}) == 16


# --- The scheduled job --------------------------------------------------------------------


async def test_the_job_prints_numbers_only_and_fails_loudly_when_not_set_up(
    client: httpx.AsyncClient,
    world: World,
    admin_db: asyncpg.Pool[Any],
    database: Database,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    trainer, student, _ = await people(world, admin_db)
    (slot,) = await slots_after(admin_db, trainer, DAY)
    await booked(client, student, trainer, slot)
    monkeypatch.setattr(send_outbox, "get_settings", lambda: make_settings(database))
    for name in ("RESEND_API_KEY", "EMAIL_FROM", "SMTP_HOST", "SMTP_FROM", "OUTBOX_WORKER_KEY"):
        monkeypatch.delenv(name, raising=False)

    assert await send_outbox.run(10) == 2
    assert "Email is not configured" in capsys.readouterr().out

    monkeypatch.setenv("RESEND_API_KEY", "re_test_key")
    assert await send_outbox.run(10) == 2
    assert "EMAIL_FROM" in capsys.readouterr().out

    fake = FakeEmailSender()
    monkeypatch.setattr(send_outbox, "build_email_sender", lambda settings: fake)
    assert await send_outbox.run(10) == 2
    assert "OUTBOX_WORKER_KEY" in capsys.readouterr().out
    monkeypatch.setenv("OUTBOX_WORKER_KEY", "short")
    assert await send_outbox.run(10) == 2
    assert "OUTBOX_WORKER_KEY" in capsys.readouterr().out

    monkeypatch.setenv("OUTBOX_WORKER_KEY", WORKER_KEY)
    assert await send_outbox.run(10) == 2
    assert "did not accept" in capsys.readouterr().out
    assert fake.sent == [] and fake.closed is True

    await admin_db.execute(
        "insert into app.service_keys (name, key_hash) "
        "values ('outbox', encode(sha256(convert_to($1, 'UTF8')), 'hex'))",
        WORKER_KEY,
    )
    assert await send_outbox.run(10) == 0
    printed = capsys.readouterr().out
    assert json.loads(printed) == {
        "claimed": 2,
        "configured": True,
        "gave_up": 0,
        "retry_later": 0,
        "sent": 2,
        "unmarked": 0,
    }
    for private in ("@", "Ravi", "Asha", WORKER_KEY, "meet.example"):
        assert private not in printed
    assert len(fake.sent) == 2
