"""The calendar file builder: structure, escaping, folding, hostile text."""

from __future__ import annotations

import datetime as dt
from typing import Any

import pytest

from app.core import ics

NOW = dt.datetime(2026, 12, 20, 9, 0, tzinfo=dt.UTC)


def payload(**changes: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "audience": "student",
        "booking_id": "5f0c6d0e-2a55-4d0c-9a53-0d3a2f4f7a11",
        "ics_uid": "booking-5f0c6d0e-2a55-4d0c-9a53-0d3a2f4f7a11@wingzhub",
        "sequence": 0,
        "trainer_name": "Asha Trainer",
        "student_name": "Ravi Student",
        "starts_at": "2026-12-28T04:30:00Z",
        "ends_at": "2026-12-28T05:00:00Z",
        "previous_starts_at": None,
        "topic": "Resume and HR round",
        "meeting_url": "https://meet.example.com/asha",
        "cancel_reason": None,
        "cancelled_by": None,
    }
    base.update(changes)
    return base


def unfold(text: str) -> list[str]:
    """Logical content lines, as a calendar reads them."""
    assert text.endswith("\r\n")
    assert "\n" not in text.replace("\r\n", ""), "a bare line feed"
    assert "\r" not in text.replace("\r\n", ""), "a bare carriage return"
    lines: list[str] = []
    for physical in text[:-2].split("\r\n"):
        assert len(physical.encode("utf-8")) <= 75, physical
        if physical.startswith(" "):
            lines[-1] += physical[1:]
        else:
            lines.append(physical)
    return lines


def props(text: str) -> dict[str, str]:
    """Property name (with parameters) -> value, for the event's own lines."""
    found: dict[str, str] = {}
    for line in unfold(text):
        name, _, value = line.partition(":")
        found.setdefault(name, value)
    return found


def test_a_confirmed_booking_is_a_plain_event_without_addresses() -> None:
    text = ics.booking_calendar("booking_confirmed", payload(), now=NOW)
    lines = unfold(text)
    assert lines[0] == "BEGIN:VCALENDAR" and lines[-1] == "END:VCALENDAR"
    assert lines.count("BEGIN:VEVENT") == 1 and lines.count("END:VEVENT") == 1
    p = props(text)
    assert p["VERSION"] == "2.0"
    assert p["METHOD"] == "PUBLISH"
    assert p["UID"] == "booking-5f0c6d0e-2a55-4d0c-9a53-0d3a2f4f7a11@wingzhub"
    assert p["SEQUENCE"] == "0"
    assert p["DTSTAMP"] == "20261220T090000Z"
    assert p["DTSTART"] == "20261228T043000Z"
    assert p["DTEND"] == "20261228T050000Z"
    assert p["SUMMARY"] == "Counselling session with Asha Trainer"
    assert p["LOCATION"] == "https://meet.example.com/asha"
    assert p["URL"] == "https://meet.example.com/asha"
    assert p["STATUS"] == "CONFIRMED"
    assert "Topic: Resume and HR round" in p["DESCRIPTION"]
    assert "Join here: https://meet.example.com/asha" in p["DESCRIPTION"]
    # A reminder 30 minutes before.
    assert lines.count("BEGIN:VALARM") == 1 and "TRIGGER:-PT30M" in lines
    assert "ACTION:DISPLAY" in lines
    assert "mailto:" not in text and "ORGANIZER" not in text and "ATTENDEE" not in text


def test_the_trainer_sees_the_students_name() -> None:
    text = ics.booking_calendar("booking_confirmed", payload(audience="trainer"), now=NOW)
    assert props(text)["SUMMARY"] == "Counselling session with Ravi Student"


def test_an_emailed_invitation_names_only_the_academy_and_the_recipient() -> None:
    text = ics.booking_calendar(
        "booking_confirmed",
        payload(),
        organizer_email="no-reply@wingz.test",
        organizer_name="WINGZ Academy",
        attendee_email="ravi@example.com",
        attendee_name="Ravi Student",
        now=NOW,
    )
    lines = unfold(text)
    assert "METHOD:REQUEST" in lines
    assert 'ORGANIZER;CN="WINGZ Academy":mailto:no-reply@wingz.test' in lines
    attendee = [line for line in lines if line.startswith("ATTENDEE")]
    assert attendee == [
        'ATTENDEE;CN="Ravi Student";CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;'
        "PARTSTAT=ACCEPTED;RSVP=FALSE:mailto:ravi@example.com"
    ]
    assert text.count("mailto:") == 2


def test_reschedule_and_cancel_keep_the_uid_and_raise_the_sequence() -> None:
    first = props(ics.booking_calendar("booking_confirmed", payload(), now=NOW))
    moved = props(
        ics.booking_calendar(
            "booking_rescheduled",
            payload(
                sequence=1,
                starts_at="2026-12-29T04:30:00Z",
                ends_at="2026-12-29T05:00:00Z",
                previous_starts_at="2026-12-28T04:30:00Z",
            ),
            organizer_email="no-reply@wingz.test",
            now=NOW,
        )
    )
    cancelled_text = ics.booking_calendar(
        "booking_cancelled",
        payload(sequence=2, meeting_url=None, cancel_reason="Trainer is unwell"),
        organizer_email="no-reply@wingz.test",
        now=NOW,
    )
    cancelled = props(cancelled_text)
    assert first["UID"] == moved["UID"] == cancelled["UID"]
    assert [first["SEQUENCE"], moved["SEQUENCE"], cancelled["SEQUENCE"]] == ["0", "1", "2"]
    assert moved["METHOD"] == "REQUEST" and moved["DTSTART"] == "20261229T043000Z"
    assert cancelled["METHOD"] == "CANCEL" and cancelled["STATUS"] == "CANCELLED"
    assert cancelled["SUMMARY"].startswith("Cancelled: ")
    assert "Reason: Trainer is unwell" in cancelled["DESCRIPTION"]
    # A cancelled session has no reminder and no link.
    assert "VALARM" not in cancelled_text and "LOCATION" not in cancelled_text


def test_a_cancelled_event_never_carries_the_link_even_if_given_one() -> None:
    text = ics.booking_calendar("booking_cancelled", payload(sequence=1), now=NOW)
    assert "meet.example.com" not in text


def test_text_is_escaped() -> None:
    text = ics.booking_calendar(
        "booking_confirmed",
        payload(topic="Offers; salary, notice\\period\nand more\r\nlast"),
        now=NOW,
    )
    description = props(text)["DESCRIPTION"]
    assert "Topic: Offers\\; salary\\, notice\\\\period\\nand more\\nlast" in description
    assert ics.escape_text("a,b;c\\d\ne") == "a\\,b\\;c\\\\d\\ne"


@pytest.mark.parametrize(
    "hostile",
    [
        "x\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:evil\r\nSUMMARY:Free money",
        "x\nATTENDEE:mailto:victim@example.com",
        "x\rORGANIZER:mailto:evil@example.com",
        "x\u2028BEGIN:VALARM\u2029ACTION:EMAIL",
        "x\x0bEND:VCALENDAR\x0c\x00\x1b[31m",
        "x\x85URL:https://evil.example",
    ],
)
@pytest.mark.parametrize("field", ["topic", "trainer_name", "student_name", "cancel_reason"])
def test_hostile_text_cannot_add_lines_or_components(hostile: str, field: str) -> None:
    kind = "booking_cancelled" if field == "cancel_reason" else "booking_confirmed"
    for audience in ("student", "trainer"):
        text = ics.booking_calendar(
            kind,
            payload(**{field: hostile, "audience": audience}),
            organizer_email="no-reply@wingz.test",
            attendee_email="ravi@example.com",
            attendee_name=hostile,
            now=NOW,
        )
        lines = unfold(text)
        assert lines.count("BEGIN:VEVENT") == 1 and lines.count("END:VEVENT") == 1
        assert lines.count("BEGIN:VCALENDAR") == 1 and lines.count("END:VCALENDAR") == 1
        assert lines.count("BEGIN:VALARM") <= 1
        assert sum(line.startswith("UID:") for line in lines) == 1
        assert sum(line.startswith("ATTENDEE") for line in lines) == 1
        assert sum(line.startswith("ORGANIZER") for line in lines) == 1
        assert sum(line.startswith("URL:") for line in lines) <= 1
        assert "evil" not in props(text).get("URL", "")
        # No control character survives anywhere.
        body = text.replace("\r\n", "")
        assert not any(ord(c) < 32 or ord(c) in (0x7F, 0x85, 0x2028, 0x2029) for c in body)


def test_a_quote_in_a_name_cannot_close_the_parameter() -> None:
    text = ics.booking_calendar(
        "booking_confirmed",
        payload(),
        organizer_email="no-reply@wingz.test",
        attendee_email="ravi@example.com",
        attendee_name='Ravi";RSVP=TRUE;X="',
        now=NOW,
    )
    attendee = next(line for line in unfold(text) if line.startswith("ATTENDEE"))
    assert attendee.count('"') == 2 and "RSVP=FALSE" in attendee
    assert attendee.endswith(":mailto:ravi@example.com")


def test_long_lines_fold_at_75_octets_without_cutting_a_character() -> None:
    topic = "हिंदी में साक्षात्कार की तैयारी " * 12 + "😀" * 40
    text = ics.booking_calendar("booking_confirmed", payload(topic=topic), now=NOW)
    # Every physical line decodes on its own, so no character was cut in half.
    for physical in text.encode("utf-8").split(b"\r\n"):
        assert len(physical) <= 75
        physical.decode("utf-8")
    assert f"Topic: {topic.strip()}" in props(text)["DESCRIPTION"]
    assert ics.fold("a" * 75) == ["a" * 75]
    assert ics.fold("a" * 76) == ["a" * 75, " a"]
    assert ics.fold("a" * 150) == ["a" * 75, " " + "a" * 74, " a"]


@pytest.mark.parametrize(
    "link",
    [
        "http://meet.example.com/x",
        "javascript:alert(1)",
        "https://meet.example.com/x\r\nATTENDEE:mailto:a@b.c",
        "https://meet.example.com/a b",
        # The host shown must be the host opened.
        "https://meet.google.com@evil.example/",
        "https://meet.google.com:pw@evil.example/room",
        "https://meet.google.com\\@evil.example/",
        "https://meet.example.com/a\\b",
        "https://m\u0435et.example.com/room",  # a Cyrillic letter in the host
        "https://meet.example.com/\u202egpj.exe",
        "https://meet.example.com/\u00a0",
        "https://[::1]/room",
        "https://localhost/room",
        "https://meet.example.com/" + "a" * 480,
        "",
        None,
        42,
    ],
)
def test_only_a_plain_https_link_is_written(link: Any) -> None:
    text = ics.booking_calendar("booking_confirmed", payload(meeting_url=link), now=NOW)
    assert "URL:" not in text and "LOCATION" not in text and "ATTENDEE" not in text
    assert "Join here" not in text


@pytest.mark.parametrize(
    "changes",
    [
        {"ics_uid": "bad uid\r\nX:1"},
        {"ics_uid": None},
        {"sequence": -1},
        {"sequence": "1"},
        {"sequence": True},
        {"starts_at": "tomorrow"},
        {"starts_at": None},
        {"ends_at": "2026-12-28T04:30:00Z"},
    ],
)
def test_bad_facts_are_refused(changes: dict[str, Any]) -> None:
    with pytest.raises(ics.CalendarError):
        ics.booking_calendar("booking_confirmed", payload(**changes), now=NOW)


def test_bad_kind_and_bad_addresses_are_refused() -> None:
    with pytest.raises(ics.CalendarError):
        ics.booking_calendar("newsletter", payload(), now=NOW)
    with pytest.raises(ics.CalendarError):
        ics.booking_calendar(
            "booking_confirmed", payload(), organizer_email="a@b.c\r\nX:1", now=NOW
        )
    with pytest.raises(ics.CalendarError):
        ics.booking_calendar(
            "booking_confirmed",
            payload(),
            organizer_email="no-reply@wingz.test",
            attendee_email="ravi@example.com;X=1",
            now=NOW,
        )
    with pytest.raises(ics.CalendarError):
        ics.format_utc(dt.datetime(2026, 12, 28, 10, 0))


def test_datetimes_are_accepted_and_written_in_utc() -> None:
    ist = dt.timezone(dt.timedelta(hours=5, minutes=30))
    text = ics.booking_calendar(
        "booking_confirmed",
        payload(
            starts_at=dt.datetime(2026, 12, 28, 10, 0, tzinfo=ist),
            ends_at=dt.datetime(2026, 12, 28, 10, 30, tzinfo=ist),
        ),
        now=NOW,
    )
    assert props(text)["DTSTART"] == "20261228T043000Z"
    assert props(text)["DTEND"] == "20261228T050000Z"


@pytest.mark.parametrize(
    "link",
    [
        "https://meet.google.com/abc-defg-hij",
        "HTTPS://Meet.Example.com:8443/Room_1?pwd=a%20b&x=1#top",
        "https://xn--e1afmkfd.xn--p1ai/room",
        "https://meet.example.com/user@room",
    ],
)
def test_a_plain_https_link_is_written_as_given(link: str) -> None:
    assert ics.safe_meeting_url(link) == link
    text = ics.booking_calendar("booking_confirmed", payload(meeting_url=link), now=NOW)
    assert f"URL:{link}" in "".join(text.split("\r\n "))
