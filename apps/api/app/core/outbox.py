"""The email outbox: writing booking mails and sending what is due.

The database queues a mail in the same transaction as the booking that causes
it (app.queue_booking_emails). This module turns a queued row into a message
and hands it to an EmailSender.

How a mail is sent, and why it is done in three steps:

1. claim   one short transaction: app.claim_outbox marks rows 'sending'.
2. send    no transaction is open while the mail server is talked to.
3. mark    one short transaction per mail: sent, or failed with a reason.

The claim is committed before anything is sent, so a crash in step 2 or 3
cannot make the next run send the batch again at once: the rows stay
'sending' and the database offers them again only after 10 minutes, at most
five times in all. A failure goes back to 'pending' with the database's
back-off (5 minutes times the number of tries).

Who may do this is decided by the database: an admin, or a worker that knows
the outbox key. Each transaction here says who it is first, with
set_config(..., true), which lasts for that transaction only.

Nothing personal is logged: the outbox id and the kind of mail, never an
address, a name, a subject or a body.
"""

from __future__ import annotations

import asyncio
import html
import json
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING, Any
from uuid import UUID

import asyncpg

from app.core import ics
from app.integrations.email import EmailAttachment, EmailSender, EmailSendError

logger = logging.getLogger("wingz.outbox")

IST = timezone(timedelta(hours=5, minutes=30), "IST")
CALENDAR_FILENAME = "wingz-session.ics"
# Mails claimed together are sent one after another. The batch must be done
# well inside the 10 minutes after which the database offers a claim again.
BATCH_SIZE = 10
SEND_TIMEOUT_SECONDS = 30.0
MAX_LIMIT = 100

KINDS = ("booking_confirmed", "booking_rescheduled", "booking_cancelled")
_CANCELLED_BY = {"student": "the student", "trainer": "the trainer", "admin": "WINGZ Academy"}


# --- Writing the mail --------------------------------------------------------------


@dataclass(frozen=True)
class RenderedEmail:
    subject: str
    text_body: str
    html_body: str | None
    attachments: list[EmailAttachment]


class RenderError(ValueError):
    """The queued facts cannot be written as a mail."""


def format_ist(moment: datetime) -> str:
    """`Monday 28 December 2026, 10:00 am IST`."""
    local = moment.astimezone(IST)
    return f"{local:%A} {local.day} {local:%B %Y}, {_clock(local)} IST"


def _clock(local: datetime) -> str:
    return f"{local.hour % 12 or 12}:{local.minute:02d} {'am' if local.hour < 12 else 'pm'}"


def format_ist_range(starts_at: datetime, ends_at: datetime) -> str:
    """`Monday 28 December 2026, 10:00 am to 10:30 am IST`."""
    start, end = starts_at.astimezone(IST), ends_at.astimezone(IST)
    if start.date() != end.date():
        return f"{format_ist(starts_at)} to {format_ist(ends_at)}"
    return f"{start:%A} {start.day} {start:%B %Y}, {_clock(start)} to {_clock(end)} IST"


def _one_line(value: Any, limit: int = 500) -> str:
    """Text for one line of a mail: control characters and line breaks become spaces."""
    if not isinstance(value, str):
        return ""
    cleaned = "".join(
        " " if (ord(c) < 32 or ord(c) in (127, 0x85, 0x2028, 0x2029)) else c for c in value
    )
    return " ".join(cleaned.split())[:limit]


@dataclass(frozen=True)
class _Fact:
    label: str
    value: str
    link: bool = False


def _compose(
    greeting: str, intro: list[str], facts: list[_Fact], closing: list[str]
) -> tuple[str, str]:
    """The same content as plain text and as HTML. Every value is escaped in the HTML."""
    text = "\n".join(
        [
            greeting,
            "",
            *intro,
            "",
            *(f"{fact.label}: {fact.value}" for fact in facts),
            "",
            *closing,
            "",
            "WINGZ Academy",
            "",
        ]
    )

    def cell(fact: _Fact) -> str:
        value = html.escape(fact.value, quote=True)
        if fact.link:
            value = f'<a href="{value}">{value}</a>'
        return (
            f'<tr><td style="padding:4px 12px 4px 0;color:#555">{html.escape(fact.label)}</td>'
            f'<td style="padding:4px 0">{value}</td></tr>'
        )

    markup = "".join(
        [
            '<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;'
            'font-size:15px;color:#222;line-height:1.5">',
            f"<p>{html.escape(greeting)}</p>",
            *(f"<p>{html.escape(line)}</p>" for line in intro),
            '<table role="presentation" style="border-collapse:collapse">',
            *(cell(fact) for fact in facts),
            "</table>",
            *(f"<p>{html.escape(line)}</p>" for line in closing),
            "<p>WINGZ Academy</p></body></html>",
        ]
    )
    return text, markup


def _wording(
    kind: str, for_trainer: bool, trainer: str, student: str, when: str
) -> tuple[str, list[str], list[str]]:
    """Subject, opening lines and closing lines for one kind of mail."""
    if kind == "booking_confirmed":
        if for_trainer:
            return (
                f"Counselling session booked: {when}",
                [f"{student} has booked a counselling session with you."],
                [
                    "The attached file adds the session to your calendar.",
                    "If you cannot take it, cancel it in WINGZHub so the student is told.",
                ],
            )
        return (
            f"Counselling session booked: {when}",
            [f"Your counselling session with {trainer} is booked."],
            [
                "The attached file adds the session to your calendar.",
                "Join with the meeting link at the time of the session.",
                "To cancel or move it, open Counselling in WINGZHub.",
            ],
        )
    if kind == "booking_rescheduled":
        return (
            f"Counselling session moved to {when}",
            [
                f"{student} has moved their counselling session with you to a new time."
                if for_trainer
                else f"Your counselling session with {trainer} has been moved to a new time."
            ],
            ["The attached file updates the session in your calendar. The old time is free again."],
        )
    closing = ["The attached file removes the session from your calendar."]
    if not for_trainer:
        closing.append("You can book another time in WINGZHub whenever you like.")
    return (
        f"Counselling session cancelled: {when}",
        [
            f"The counselling session with {student} has been cancelled."
            if for_trainer
            else f"Your counselling session with {trainer} has been cancelled."
        ],
        closing,
    )


def render_booking_email(
    kind: str,
    payload: dict[str, Any],
    *,
    to_name: str,
    to_email: str | None = None,
    from_email: str | None = None,
    from_name: str | None = None,
    now: datetime | None = None,
) -> RenderedEmail:
    """The mail for one outbox row, with its calendar file.

    `from_email` is the academy's sending address: it becomes the organizer of
    the calendar event and `to_email` its one attendee (see app/core/ics.py).
    """
    if kind not in KINDS:
        raise RenderError("unknown kind of mail")
    try:
        starts_at = ics.parse_utc(payload.get("starts_at"))
        ends_at = ics.parse_utc(payload.get("ends_at"))
        previous = payload.get("previous_starts_at")
        previous_at = ics.parse_utc(previous) if previous else None
        calendar = ics.booking_calendar(
            kind,
            payload,
            organizer_email=from_email,
            organizer_name=from_name,
            attendee_email=to_email,
            attendee_name=_one_line(to_name, 120) or None,
            now=now,
        )
    except ics.CalendarError as exc:
        raise RenderError(str(exc)) from exc

    for_trainer = payload.get("audience") == "trainer"
    trainer = _one_line(payload.get("trainer_name"), 120) or "your trainer"
    student = _one_line(payload.get("student_name"), 120) or "your student"
    topic = _one_line(payload.get("topic"))
    link = None if kind == "booking_cancelled" else ics.safe_meeting_url(payload.get("meeting_url"))
    when = format_ist_range(starts_at, ends_at)
    greeting = f"Hello {_one_line(to_name, 120) or 'there'},"

    facts = [_Fact("When", when)]
    if kind == "booking_rescheduled" and previous_at is not None:
        facts = [_Fact("New time", when), _Fact("Old time", format_ist(previous_at))]
    facts.append(_Fact("Student", student) if for_trainer else _Fact("Trainer", trainer))
    if topic:
        facts.append(_Fact("Topic", topic))
    if link:
        facts.append(_Fact("Meeting link", link, link=True))

    subject, intro, closing = _wording(kind, for_trainer, trainer, student, format_ist(starts_at))
    if kind == "booking_cancelled":
        if by := _CANCELLED_BY.get(str(payload.get("cancelled_by"))):
            facts.append(_Fact("Cancelled by", by))
        if reason := _one_line(payload.get("cancel_reason")):
            facts.append(_Fact("Reason", reason))

    text_body, html_body = _compose(greeting, intro, facts, closing)
    method = (
        "PUBLISH" if not from_email else ("CANCEL" if kind == "booking_cancelled" else "REQUEST")
    )
    return RenderedEmail(
        subject=subject,
        text_body=text_body,
        html_body=html_body,
        attachments=[
            EmailAttachment(
                filename=CALENDAR_FILENAME,
                content=calendar.encode("utf-8"),
                content_type="text/calendar",
                params=(("method", method), ("charset", "utf-8")),
            )
        ],
    )


# --- Sending -----------------------------------------------------------------------


@dataclass(frozen=True)
class OutboxActor:
    """A signed-in admin on whose behalf the outbox is sent (already checked by the route)."""

    user_id: UUID
    session_id: UUID


@dataclass
class OutboxResult:
    # False: no sender is configured, nothing was claimed, mail stays pending.
    configured: bool = True
    claimed: int = 0
    sent: int = 0
    # Could not be sent; the database will offer it again later.
    retry_later: int = 0
    # Could not be sent and will not be tried again.
    gave_up: int = 0
    # Sent or failed, but the result could not be written down. The database
    # offers such a mail again after 10 minutes.
    unmarked: int = 0

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


if TYPE_CHECKING:
    Database = asyncpg.Pool[Any] | asyncpg.Connection[Any]


@asynccontextmanager
async def _transaction(
    db: Database, worker_key: str | None, actor: OutboxActor | None
) -> AsyncIterator[Any]:
    """One committed transaction that has told the database who is sending."""

    async def identify(conn: Any) -> None:
        if actor is not None:
            await conn.execute(
                "select set_config('app.user_id', $1, true), "
                "set_config('app.session_id', $2, true)",
                str(actor.user_id),
                str(actor.session_id),
            )
        elif worker_key:
            await conn.execute("select set_config('app.worker_key', $1, true)", worker_key)

    if isinstance(db, asyncpg.Pool):
        async with db.acquire() as conn, conn.transaction():
            await identify(conn)
            yield conn
        return
    if db.is_in_transaction():
        # Inside somebody else's transaction a claim would not be committed
        # before the mail goes out, which is the one thing this module promises.
        raise RuntimeError("send_pending needs a connection that is not inside a transaction")
    async with db.transaction():
        await identify(db)
        yield db


def _payload(value: Any) -> dict[str, Any]:
    decoded = json.loads(value) if isinstance(value, str) else value
    if not isinstance(decoded, dict):
        raise RenderError("the queued mail has no facts")
    return decoded


def _reason(exc: BaseException) -> str:
    if isinstance(exc, EmailSendError):
        return exc.reason
    if isinstance(exc, RenderError):
        return f"could not write the mail: {exc}"
    if isinstance(exc, TimeoutError):
        return "the mail server took too long"
    if isinstance(exc, ValueError):
        # Raised by the header checks; their messages name the field only.
        return f"refused: {exc}"
    return f"error: {type(exc).__name__}"


async def _send_one(row: Any, sender: EmailSender) -> None:
    if not row["to_email"]:
        raise RenderError("the recipient has no email address")
    mail = render_booking_email(
        row["kind"],
        _payload(row["payload"]),
        to_name=row["to_name"] or "",
        to_email=row["to_email"],
        from_email=getattr(sender, "from_email", None),
        from_name=getattr(sender, "from_name", None),
    )
    await asyncio.wait_for(
        sender.send(
            row["to_email"],
            row["to_name"] or "",
            mail.subject,
            mail.text_body,
            mail.html_body,
            mail.attachments,
        ),
        timeout=SEND_TIMEOUT_SECONDS,
    )


async def _send_and_mark(
    db: Database,
    worker_key: str | None,
    actor: OutboxActor | None,
    sender: EmailSender,
    row: Any,
    result: OutboxResult,
) -> None:
    """Send one claimed mail and write down how it went, in its own transaction."""
    extra = {"outbox_id": str(row["id"]), "kind": row["kind"]}
    failure: str | None = None
    try:
        await _send_one(row, sender)
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        failure = _reason(exc)

    try:
        async with _transaction(db, worker_key, actor) as conn:
            if failure is None:
                await conn.execute("select app.mark_outbox_sent($1)", row["id"])
                status = "sent"
            else:
                status = await conn.fetchval(
                    "select app.mark_outbox_failed($1, $2)::text", row["id"], failure
                )
    except (asyncpg.PostgresError, OSError) as exc:
        result.unmarked += 1
        logger.error(
            "outbox_mark_failed",
            extra={"event": "outbox_mark_failed", "error": type(exc).__name__, **extra},
        )
        return

    if status == "sent":
        result.sent += 1
        logger.info("outbox_sent", extra={"event": "outbox_sent", **extra})
        return
    if status == "failed":
        result.gave_up += 1
    else:
        result.retry_later += 1
    logger.warning(
        "outbox_send_failed", extra={"event": "outbox_send_failed", "reason": failure, **extra}
    )


async def send_pending(
    db: Database,
    sender: EmailSender | None,
    worker_key: str | None = None,
    limit: int = 20,
    *,
    actor: OutboxActor | None = None,
) -> OutboxResult:
    """Send up to `limit` mails that are due. Returns what happened, in numbers.

    Pass `worker_key` for a background job, or `actor` for an admin's request.
    With no sender nothing is claimed and the mails stay pending.
    """
    if sender is None:
        return OutboxResult(configured=False)
    if not 1 <= limit <= MAX_LIMIT:
        raise ValueError("limit must be between 1 and 100")
    if actor is None and not worker_key:
        raise ValueError("a worker key or an admin is needed to send the outbox")

    result = OutboxResult()
    while result.claimed < limit:
        batch = min(BATCH_SIZE, limit - result.claimed)
        async with _transaction(db, worker_key, actor) as conn:
            rows = await conn.fetch(
                "select id, kind, payload, to_email, to_name from app.claim_outbox($1)", batch
            )
        if not rows:
            break
        result.claimed += len(rows)

        for row in rows:
            await _send_and_mark(db, worker_key, actor, sender, row, result)
        if len(rows) < batch:
            break
    return result


async def run_loop(
    pool: asyncpg.Pool[Any],
    sender: EmailSender,
    worker_key: str,
    interval_seconds: float = 60.0,
    limit: int = 20,
) -> None:
    """Send what is due every `interval_seconds`, until cancelled."""
    while True:
        try:
            await send_pending(pool, sender, worker_key, limit)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.error(
                "outbox_loop_failed",
                extra={"event": "outbox_loop_failed", "error": type(exc).__name__},
            )
        await asyncio.sleep(interval_seconds)


async def purge_old(db: Database, worker_key: str | None, actor: OutboxActor | None = None) -> int:
    """Delete sent and failed mail older than the database's retention. Returns how many."""
    async with _transaction(db, worker_key, actor) as conn:
        return int(await conn.fetchval("select app.purge_old_outbox()") or 0)
