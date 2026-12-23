"""Calendar files (RFC 5545) for counselling sessions.

Pure functions: no database, no network, no clock unless one is passed in.

One session is one calendar event for its whole life. Its UID never changes
(it is built from the first booking of a chain of reschedules) and its
SEQUENCE goes up with every move and with the cancellation, so a calendar
that already holds the event updates or removes it instead of adding another.

Every piece of text that came from a person (topic, names, reason) is escaped
and stripped of control characters before it is written, so no value can end a
line and start a property or a component of its own.

Addresses. A calendar "invitation" (METHOD:REQUEST / METHOD:CANCEL) is what
makes mail clients show an event card and later update or remove the same
event, and that format requires an ORGANIZER and an ATTENDEE. When the caller
passes them, the organizer is the academy's sending address (never a person's)
and the only attendee is the person the file is for, marked as already
accepted with no reply requested. The other party's address is never written.
Without an organizer the file is a plain event (METHOD:PUBLISH) that any
calendar imports; that is what the download route serves.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal

Kind = Literal["booking_confirmed", "booking_rescheduled", "booking_cancelled"]
Audience = Literal["student", "trainer"]

PRODID = "-//WINGZ Academy//WINGZHub Counselling//EN"
MAX_LINE_OCTETS = 75
REMINDER_MINUTES = 30

_UID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9@._-]{0,199}$")
# https://host[:port][/path...]: the host is dot-separated letters, digits and
# hyphens, so there is no room for "user@host", and nothing in the link is
# outside printable ASCII or is a quote, an angle bracket or a backslash. The
# database applies the same rule (app.meeting_url_is_safe).
_HTTPS_URL = re.compile(
    r"https://[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+"
    r"(?::[0-9]{1,5})?(?:[/?#][\x21-\x7e]*)?",
    re.IGNORECASE | re.ASCII,
)
_URL_FORBIDDEN = re.compile(r"[\"<>\\]")
MAX_URL_LENGTH = 500
_EMAIL = re.compile(r"^[^\s\x00-\x1f\x7f\"<>(),;:\\]+@[^\s\x00-\x1f\x7f\"<>(),;:\\@]+$")
# C0 controls except tab and the line breaks (those become an escaped "\n"),
# DEL, and the Unicode line and paragraph separators some clients treat as breaks.
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u0085]")
_LINE_BREAK = re.compile(r"\r\n|\r|\n|\u2028|\u2029")


class CalendarError(ValueError):
    """The facts given cannot be written as a calendar file."""


@dataclass(frozen=True)
class CalendarEvent:
    uid: str
    sequence: int
    starts_at: datetime
    ends_at: datetime
    summary: str
    description: str
    meeting_url: str | None = None
    cancelled: bool = False
    organizer_email: str | None = None
    organizer_name: str | None = None
    attendee_email: str | None = None
    attendee_name: str | None = None

    @property
    def method(self) -> str:
        if not self.organizer_email:
            return "PUBLISH"
        return "CANCEL" if self.cancelled else "REQUEST"


def escape_text(value: str) -> str:
    """A TEXT value: control characters removed, then `\\ ; ,` and line breaks escaped."""
    text = _CONTROL.sub("", value)
    text = text.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,")
    return _LINE_BREAK.sub("\\\\n", text)


def quote_param(value: str) -> str:
    """A quoted parameter value (CN="..."). Quotes and control characters cannot be
    written inside one at all, so they are dropped."""
    text = _LINE_BREAK.sub(" ", _CONTROL.sub("", value)).replace('"', "'")
    return f'"{text.strip()[:120]}"'


def fold(line: str) -> list[str]:
    """Split one content line so that no physical line is longer than 75 octets.

    Continuation lines start with one space, which counts towards their 75.
    A multi-byte UTF-8 character is never cut in half.
    """
    if len(line.encode("utf-8")) <= MAX_LINE_OCTETS:
        return [line]
    pieces: list[str] = []
    current = ""
    used = 0
    limit = MAX_LINE_OCTETS
    for char in line:
        size = len(char.encode("utf-8"))
        if used + size > limit:
            pieces.append(current)
            current = " "
            used = 1
        current += char
        used += size
    pieces.append(current)
    return pieces


def format_utc(moment: datetime) -> str:
    if moment.tzinfo is None:
        raise CalendarError("calendar times must carry a time zone")
    return moment.astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")


def parse_utc(value: Any) -> datetime:
    """An instant as the outbox writes it (2026-12-28T04:30:00Z), or a datetime."""
    if isinstance(value, datetime):
        if value.tzinfo is None:
            raise CalendarError("calendar times must carry a time zone")
        return value.astimezone(UTC)
    if not isinstance(value, str):
        raise CalendarError("a time is missing")
    try:
        return datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=UTC)
    except ValueError as exc:
        raise CalendarError("a time is not in the expected format") from exc


def safe_meeting_url(value: Any) -> str | None:
    """The link if it is a plain https URL, otherwise nothing.

    Plain means the host shown is the host opened: no `user@` part (so not
    `https://meet.google.com@evil.example/`), no backslash (browsers read it
    as `/`), no space or control character, and ASCII only (a host name in
    another script must be given in its `xn--` form).
    """
    if (
        isinstance(value, str)
        and len(value) <= MAX_URL_LENGTH
        and not _URL_FORBIDDEN.search(value)
        and _HTTPS_URL.fullmatch(value)
    ):
        return value
    return None


def _address(value: str, what: str) -> str:
    if not _EMAIL.match(value) or len(value) > 254:
        raise CalendarError(f"the {what} address is not valid")
    return value


def build_calendar(event: CalendarEvent, *, now: datetime | None = None) -> str:
    """The calendar file as text with CRLF line endings."""
    if not _UID.match(event.uid):
        raise CalendarError("the event id is not valid")
    if event.sequence < 0:
        raise CalendarError("the revision number is not valid")
    start, end = format_utc(event.starts_at), format_utc(event.ends_at)
    if event.ends_at <= event.starts_at:
        raise CalendarError("the session must end after it starts")
    link = safe_meeting_url(event.meeting_url)

    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        f"PRODID:{PRODID}",
        "CALSCALE:GREGORIAN",
        f"METHOD:{event.method}",
        "BEGIN:VEVENT",
        f"UID:{event.uid}",
        f"SEQUENCE:{event.sequence}",
        f"DTSTAMP:{format_utc(now or datetime.now(UTC))}",
        f"DTSTART:{start}",
        f"DTEND:{end}",
        f"SUMMARY:{escape_text(event.summary)}",
        f"DESCRIPTION:{escape_text(event.description)}",
    ]
    if link and not event.cancelled:
        lines.append(f"LOCATION:{escape_text(link)}")
        lines.append(f"URL:{link}")
    if event.organizer_email:
        organizer = _address(event.organizer_email, "organizer")
        name = f";CN={quote_param(event.organizer_name)}" if event.organizer_name else ""
        lines.append(f"ORGANIZER{name}:mailto:{organizer}")
        if event.attendee_email:
            attendee = _address(event.attendee_email, "attendee")
            name = f";CN={quote_param(event.attendee_name)}" if event.attendee_name else ""
            lines.append(
                f"ATTENDEE{name};CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;"
                f"PARTSTAT=ACCEPTED;RSVP=FALSE:mailto:{attendee}"
            )
    lines.append(f"STATUS:{'CANCELLED' if event.cancelled else 'CONFIRMED'}")
    lines.append("TRANSP:TRANSPARENT" if event.cancelled else "TRANSP:OPAQUE")
    if not event.cancelled:
        lines += [
            "BEGIN:VALARM",
            "ACTION:DISPLAY",
            f"DESCRIPTION:{escape_text(event.summary)}",
            f"TRIGGER:-PT{REMINDER_MINUTES}M",
            "END:VALARM",
        ]
    lines += ["END:VEVENT", "END:VCALENDAR"]
    return "".join(piece + "\r\n" for line in lines for piece in fold(line))


def _text(payload: dict[str, Any], key: str) -> str:
    value = payload.get(key)
    return value.strip() if isinstance(value, str) else ""


def booking_event(
    kind: str,
    payload: dict[str, Any],
    *,
    organizer_email: str | None = None,
    organizer_name: str | None = None,
    attendee_email: str | None = None,
    attendee_name: str | None = None,
) -> CalendarEvent:
    """The event described by an outbox payload (see app.queue_booking_emails)."""
    if kind not in ("booking_confirmed", "booking_rescheduled", "booking_cancelled"):
        raise CalendarError("unknown kind of booking mail")
    uid = payload.get("ics_uid")
    sequence = payload.get("sequence")
    if not isinstance(uid, str) or isinstance(sequence, bool) or not isinstance(sequence, int):
        raise CalendarError("the event id or revision is missing")

    cancelled = kind == "booking_cancelled"
    for_trainer = payload.get("audience") == "trainer"
    other = _text(payload, "student_name" if for_trainer else "trainer_name") or (
        "your student" if for_trainer else "your trainer"
    )
    summary = f"Counselling session with {other}"
    if cancelled:
        summary = "Cancelled: " + summary

    link = None if cancelled else safe_meeting_url(payload.get("meeting_url"))
    parts = ["WINGZ Academy one-to-one counselling session."]
    if topic := _text(payload, "topic"):
        parts.append(f"Topic: {topic}")
    if link:
        parts.append(f"Join here: {link}")
    if cancelled:
        parts.append("This session has been cancelled.")
        if reason := _text(payload, "cancel_reason"):
            parts.append(f"Reason: {reason}")

    return CalendarEvent(
        uid=uid,
        sequence=sequence,
        starts_at=parse_utc(payload.get("starts_at")),
        ends_at=parse_utc(payload.get("ends_at")),
        summary=summary,
        description="\n".join(parts),
        meeting_url=link,
        cancelled=cancelled,
        organizer_email=organizer_email,
        organizer_name=organizer_name,
        attendee_email=attendee_email if organizer_email else None,
        attendee_name=attendee_name if organizer_email else None,
    )


def booking_calendar(
    kind: str,
    payload: dict[str, Any],
    *,
    organizer_email: str | None = None,
    organizer_name: str | None = None,
    attendee_email: str | None = None,
    attendee_name: str | None = None,
    now: datetime | None = None,
) -> str:
    """The calendar file for one booking mail, or for the download of a booked session."""
    return build_calendar(
        booking_event(
            kind,
            payload,
            organizer_email=organizer_email,
            organizer_name=organizer_name,
            attendee_email=attendee_email,
            attendee_name=attendee_name,
        ),
        now=now,
    )
