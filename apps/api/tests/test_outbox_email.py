"""Writing the booking mails and handing them to a mail service (no database)."""

from __future__ import annotations

import base64
import json
import smtplib
from email.message import EmailMessage
from types import SimpleNamespace
from typing import Any, ClassVar

import httpx
import pytest
from pydantic import SecretStr

from app.core import outbox
from app.integrations import email as email_module
from app.integrations.email import (
    EmailAttachment,
    EmailConfigError,
    EmailSender,
    EmailSendError,
    ResendSender,
    SmtpSender,
    build_email_sender,
    build_message,
)
from tests.conftest import FakeEmailSender
from tests.helpers_counselling import ics_props
from tests.test_ics import payload

# --- The words ------------------------------------------------------------------------


def test_times_are_written_in_india_time() -> None:
    start = outbox.ics.parse_utc("2026-12-28T04:30:00Z")
    end = outbox.ics.parse_utc("2026-12-28T05:00:00Z")
    assert outbox.format_ist(start) == "Monday 28 December 2026, 10:00 am IST"
    assert (
        outbox.format_ist_range(start, end) == "Monday 28 December 2026, 10:00 am to 10:30 am IST"
    )
    # 18:30Z is midnight in India, on the next day; 06:30Z is noon.
    assert outbox.format_ist(outbox.ics.parse_utc("2026-12-28T18:30:00Z")) == (
        "Tuesday 29 December 2026, 12:00 am IST"
    )
    assert outbox.format_ist(outbox.ics.parse_utc("2026-12-28T06:30:00Z")).endswith("12:00 pm IST")
    assert outbox.format_ist(outbox.ics.parse_utc("2026-12-28T13:35:00Z")).endswith("7:05 pm IST")


def test_confirmation_for_the_student() -> None:
    mail = outbox.render_booking_email(
        "booking_confirmed",
        payload(),
        to_name="Ravi Student",
        to_email="ravi@example.com",
        from_email="no-reply@wingz.test",
        from_name="WINGZ Academy",
    )
    assert mail.subject == "Counselling session booked: Monday 28 December 2026, 10:00 am IST"
    text = mail.text_body
    assert text.startswith("Hello Ravi Student,\n")
    assert "Your counselling session with Asha Trainer is booked." in text
    assert "When: Monday 28 December 2026, 10:00 am to 10:30 am IST" in text
    assert "Trainer: Asha Trainer" in text
    assert "Topic: Resume and HR round" in text
    assert "Meeting link: https://meet.example.com/asha" in text
    assert mail.html_body is not None
    assert '<a href="https://meet.example.com/asha">' in mail.html_body

    (attachment,) = mail.attachments
    assert attachment.filename == "wingz-session.ics"
    assert attachment.content_type == "text/calendar"
    assert dict(attachment.params)["method"] == "REQUEST"
    props = ics_props(attachment.content.decode("utf-8"))
    assert props["METHOD"] == "REQUEST" and props["DTSTART"] == "20261228T043000Z"
    assert props["ORGANIZER"] == "mailto:no-reply@wingz.test"
    assert props["ATTENDEE"] == "mailto:ravi@example.com"


def test_confirmation_for_the_trainer_names_the_student() -> None:
    mail = outbox.render_booking_email(
        "booking_confirmed", payload(audience="trainer"), to_name="Asha Trainer"
    )
    assert "Ravi Student has booked a counselling session with you." in mail.text_body
    assert "Student: Ravi Student" in mail.text_body
    assert "Trainer:" not in mail.text_body
    # With no sending address the file is a plain event with no addresses.
    props = ics_props(mail.attachments[0].content.decode("utf-8"))
    assert props["METHOD"] == "PUBLISH" and "ATTENDEE" not in props


def test_a_moved_session_says_what_changed() -> None:
    mail = outbox.render_booking_email(
        "booking_rescheduled",
        payload(
            sequence=1,
            starts_at="2026-12-29T09:00:00Z",
            ends_at="2026-12-29T09:30:00Z",
            previous_starts_at="2026-12-28T04:30:00Z",
        ),
        to_name="Ravi Student",
    )
    assert mail.subject == "Counselling session moved to Tuesday 29 December 2026, 2:30 pm IST"
    assert "New time: Tuesday 29 December 2026, 2:30 pm to 3:00 pm IST" in mail.text_body
    assert "Old time: Monday 28 December 2026, 10:00 am IST" in mail.text_body
    assert "Meeting link: https://meet.example.com/asha" in mail.text_body


def test_a_cancellation_says_who_and_why_and_has_no_link() -> None:
    mail = outbox.render_booking_email(
        "booking_cancelled",
        payload(
            sequence=1,
            cancelled_by="trainer",
            cancel_reason="Trainer is unwell",
            meeting_url="https://meet.example.com/asha",
        ),
        to_name="Ravi Student",
        to_email="ravi@example.com",
        from_email="no-reply@wingz.test",
    )
    assert mail.subject == "Counselling session cancelled: Monday 28 December 2026, 10:00 am IST"
    assert "Your counselling session with Asha Trainer has been cancelled." in mail.text_body
    assert "Cancelled by: the trainer" in mail.text_body
    assert "Reason: Trainer is unwell" in mail.text_body
    assert "meet.example.com" not in mail.text_body
    assert mail.html_body is not None and "meet.example.com" not in mail.html_body
    calendar = mail.attachments[0].content.decode("utf-8")
    assert "meet.example.com" not in calendar
    assert dict(mail.attachments[0].params)["method"] == "CANCEL"
    assert ics_props(calendar)["STATUS"] == "CANCELLED"


def test_every_value_is_escaped_in_the_html_and_flattened_in_the_text() -> None:
    mail = outbox.render_booking_email(
        "booking_cancelled",
        payload(
            topic="<script>alert(1)</script>\nSubject: hello",
            trainer_name='Asha "<b>T</b>" & Co',
            cancel_reason="<img src=x onerror=alert(1)>\r\n\r\nSecond mail",
            cancelled_by="<i>nobody</i>",
        ),
        to_name="Ravi\r\nBcc: victim@example.com <u>",
    )
    assert mail.html_body is not None
    for raw in ("<script>", "<b>", "<img", "<u>", "<i>"):
        assert raw not in mail.html_body
    assert "&lt;script&gt;alert(1)&lt;/script&gt; Subject: hello" in mail.html_body
    assert "Asha &quot;&lt;b&gt;T&lt;/b&gt;&quot; &amp; Co" in mail.html_body
    # In the text, a value stays on its own line: it cannot start a new line of its own.
    assert "Hello Ravi Bcc: victim@example.com <u>,\n" in mail.text_body
    assert "Topic: <script>alert(1)</script> Subject: hello\n" in mail.text_body
    assert "Reason: <img src=x onerror=alert(1)> Second mail\n" in mail.text_body
    assert "Cancelled by" not in mail.text_body  # an unknown value is not repeated
    # The subject holds no text from a person.
    assert mail.subject == "Counselling session cancelled: Monday 28 December 2026, 10:00 am IST"


@pytest.mark.parametrize(
    "link", ["http://x.example", "javascript:alert(1)", 'https://x/"><script>']
)
def test_a_link_that_is_not_plain_https_is_left_out(link: str) -> None:
    mail = outbox.render_booking_email("booking_confirmed", payload(meeting_url=link), to_name="R")
    assert "Meeting link" not in mail.text_body
    assert mail.html_body is not None and "<a " not in mail.html_body


def test_facts_that_cannot_be_written_are_refused() -> None:
    with pytest.raises(outbox.RenderError):
        outbox.render_booking_email("booking_confirmed", payload(starts_at=None), to_name="R")
    with pytest.raises(outbox.RenderError):
        outbox.render_booking_email("password_reset", payload(), to_name="R")


# --- The MIME message ---------------------------------------------------------------


def calendar_attachment() -> EmailAttachment:
    mail = outbox.render_booking_email(
        "booking_confirmed",
        payload(),
        to_name="Ravi",
        to_email="ravi@example.com",
        from_email="no-reply@wingz.test",
    )
    return mail.attachments[0]


def message(**changes: Any) -> EmailMessage:
    values: dict[str, Any] = {
        "from_name": "WINGZ Academy",
        "from_email": "no-reply@wingz.test",
        "to_email": "ravi@example.com",
        "to_name": "Ravi Student",
        "subject": "Counselling session booked",
        "text_body": "Hello Ravi,\n",
        "html_body": "<p>Hello Ravi,</p>",
        "attachments": [calendar_attachment()],
    }
    values.update(changes)
    return build_message(**values)


def test_the_message_has_text_html_an_invitation_and_the_file() -> None:
    built = message()
    assert str(built["From"]) == "WINGZ Academy <no-reply@wingz.test>"
    assert str(built["To"]) == "Ravi Student <ravi@example.com>"
    assert built["Subject"] == "Counselling session booked"
    assert built.get_content_type() == "multipart/mixed"
    alternative, attached = list(built.iter_parts())
    kinds = [part.get_content_type() for part in alternative.iter_parts()]
    assert kinds == ["text/plain", "text/html", "text/calendar"]
    invitation = list(alternative.iter_parts())[2]
    assert invitation.get_param("method") == "REQUEST"
    assert "BEGIN:VEVENT" in invitation.get_content()
    assert attached.get_content_type() == "text/calendar"
    assert attached.get_filename() == "wingz-session.ics"
    assert attached.get_content_disposition() == "attachment"
    raw = attached.get_payload(decode=True)
    assert isinstance(raw, bytes)
    assert ics_props(raw.decode("utf-8"))["UID"].startswith("booking-")


@pytest.mark.parametrize(
    "changes",
    [
        {"subject": "Hello\r\nBcc: victim@example.com"},
        {"subject": "Hello\nX-Injected: 1"},
        {"subject": ""},
        {"to_name": "Ravi\r\nBcc: victim@example.com"},
        {"to_name": "Ravi\x00"},
        {"to_email": "ravi@example.com\r\nBcc: victim@example.com"},
        {"to_email": "ravi@example.com, victim@example.com"},
        {"to_email": "Ravi <ravi@example.com>"},
        {"to_email": "not-an-address"},
        {"to_email": ""},
        {"from_email": "no-reply@wingz.test\nBcc: x@example.com"},
        {"from_name": "WINGZ\rAcademy"},
    ],
)
def test_a_header_cannot_be_injected(changes: dict[str, Any]) -> None:
    with pytest.raises(ValueError, match=r"control character|not a valid|empty or too long"):
        message(**changes)


def test_a_name_with_awkward_characters_is_quoted_not_trusted() -> None:
    built = message(to_name='Ravi "The, Student" <x@evil.example>')
    raw = built.as_string()
    to_lines = [line for line in raw.splitlines() if line.lower().startswith("to:")]
    assert len(to_lines) == 1
    assert built["To"].addresses[0].addr_spec == "ravi@example.com"
    assert len(built["To"].addresses) == 1


# --- SMTP -----------------------------------------------------------------------------


class FakeSmtp:
    instances: ClassVar[list[FakeSmtp]] = []
    fail: Exception | None = None

    def __init__(self, host: str, port: int, **kwargs: Any) -> None:
        self.host, self.port, self.kwargs = host, port, kwargs
        self.steps: list[str] = []
        self.messages: list[EmailMessage] = []
        FakeSmtp.instances.append(self)

    def __enter__(self) -> FakeSmtp:
        return self

    def __exit__(self, *args: object) -> None:
        self.steps.append("quit")

    def starttls(self, context: Any = None) -> None:
        self.steps.append("starttls")

    def login(self, username: str, password: str) -> None:
        self.steps.append(f"login:{username}")

    def send_message(self, message: EmailMessage) -> None:
        if FakeSmtp.fail is not None:
            raise FakeSmtp.fail
        self.steps.append("send")
        self.messages.append(message)


@pytest.fixture
def smtp(monkeypatch: pytest.MonkeyPatch) -> type[FakeSmtp]:
    FakeSmtp.instances = []
    FakeSmtp.fail = None
    monkeypatch.setattr(email_module.smtplib, "SMTP", FakeSmtp)
    monkeypatch.setattr(email_module.smtplib, "SMTP_SSL", FakeSmtp)
    return FakeSmtp


async def test_smtp_uses_starttls_then_logs_in_then_sends(smtp: type[FakeSmtp]) -> None:
    sender = SmtpSender(
        host="smtp.example.com",
        port=587,
        sender="WINGZ Academy <no-reply@wingz.test>",
        username="user",
        password="secret",
    )
    assert isinstance(sender, EmailSender)
    assert (sender.from_name, sender.from_email) == ("WINGZ Academy", "no-reply@wingz.test")
    await sender.send("ravi@example.com", "Ravi", "Hi", "Hello\n", None, [calendar_attachment()])
    (server,) = smtp.instances
    assert (server.host, server.port) == ("smtp.example.com", 587)
    assert server.steps == ["starttls", "login:user", "send", "quit"]
    assert str(server.messages[0]["To"]) == "Ravi <ravi@example.com>"


async def test_smtp_on_465_is_tls_from_the_start(smtp: type[FakeSmtp]) -> None:
    sender = SmtpSender(
        host="smtp.example.com", port=465, sender="no-reply@wingz.test", username="u", password="p"
    )
    await sender.send("ravi@example.com", "", "Hi", "Hello\n", None, [])
    (server,) = smtp.instances
    assert server.steps == ["login:u", "send", "quit"] and "context" in server.kwargs


async def test_smtp_failures_carry_no_address(smtp: type[FakeSmtp]) -> None:
    sender = SmtpSender(host="smtp.example.com", port=587, sender="no-reply@wingz.test")
    smtp.fail = smtplib.SMTPRecipientsRefused({"ravi@example.com": (550, b"no such user")})
    with pytest.raises(EmailSendError) as refused:
        await sender.send("ravi@example.com", "Ravi", "Hi", "Hello\n", None, [])
    assert refused.value.reason == "smtp: SMTPRecipientsRefused"
    smtp.fail = smtplib.SMTPDataError(554, b"rejected mail to ravi@example.com")
    with pytest.raises(EmailSendError) as rejected:
        await sender.send("ravi@example.com", "Ravi", "Hi", "Hello\n", None, [])
    assert rejected.value.reason == "smtp: SMTPDataError 554"
    smtp.fail = ConnectionRefusedError("down")
    with pytest.raises(EmailSendError) as down:
        await sender.send("ravi@example.com", "Ravi", "Hi", "Hello\n", None, [])
    assert down.value.reason == "smtp: ConnectionRefusedError"
    # A bad header never reaches the server at all.
    smtp.fail = None
    smtp.instances.clear()
    with pytest.raises(ValueError, match="control character"):
        await sender.send("ravi@example.com", "Ravi", "Hi\r\nBcc: x@y.z", "Hello\n", None, [])
    assert smtp.instances == []


def test_smtp_settings_that_would_leak_a_password_are_refused() -> None:
    with pytest.raises(EmailConfigError, match="TLS"):
        SmtpSender(
            host="smtp.example.com",
            port=25,
            sender="no-reply@wingz.test",
            username="u",
            password="p",
            starttls=False,
        )
    with pytest.raises(EmailConfigError, match="together"):
        SmtpSender(host="smtp.example.com", port=587, sender="no-reply@wingz.test", username="u")
    with pytest.raises(EmailConfigError, match="From"):
        SmtpSender(host="smtp.example.com", port=587, sender="not an address")
    with pytest.raises(EmailConfigError, match="From"):
        SmtpSender(host="smtp.example.com", port=587, sender="a@b.c\r\nBcc: x@y.z")
    # A local test server may be used without TLS.
    SmtpSender(
        host="localhost", port=1025, sender="a@b.test", username="u", password="p", starttls=False
    )


# --- Resend ---------------------------------------------------------------------------


def resend(handler: Any) -> ResendSender:
    return ResendSender(
        api_key="re_test_key",
        sender="WINGZ Academy <no-reply@wingz.test>",
        client=httpx.AsyncClient(transport=httpx.MockTransport(handler)),
    )


async def test_resend_gets_the_message_and_the_file() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"id": "abc"})

    sender = resend(handler)
    assert isinstance(sender, EmailSender)
    await sender.send(
        "ravi@example.com", "Ravi Student", "Hi", "Hello\n", "<p>Hello</p>", [calendar_attachment()]
    )
    await sender.aclose()
    (request,) = seen
    assert str(request.url) == "https://api.resend.com/emails"
    assert request.headers["Authorization"] == "Bearer re_test_key"
    body = json.loads(request.content)
    assert body["from"] == "WINGZ Academy <no-reply@wingz.test>"
    assert body["to"] == ["Ravi Student <ravi@example.com>"]
    assert body["subject"] == "Hi" and body["text"] == "Hello\n" and body["html"] == "<p>Hello</p>"
    (attachment,) = body["attachments"]
    assert attachment["filename"] == "wingz-session.ics"
    assert attachment["content_type"] == "text/calendar; method=REQUEST; charset=utf-8"
    assert b"BEGIN:VCALENDAR" in base64.b64decode(attachment["content"])


async def test_resend_failures_carry_no_address_and_no_response_text() -> None:
    def refuse(request: httpx.Request) -> httpx.Response:
        return httpx.Response(422, json={"message": "Invalid `to`: ravi@example.com"})

    sender = resend(refuse)
    with pytest.raises(EmailSendError) as refused:
        await sender.send("ravi@example.com", "Ravi", "Hi", "Hello\n", None, [])
    assert refused.value.reason == "resend: HTTP 422"

    def broken(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("timed out talking about ravi@example.com")

    sender = resend(broken)
    with pytest.raises(EmailSendError) as down:
        await sender.send("ravi@example.com", "Ravi", "Hi", "Hello\n", None, [])
    assert down.value.reason == "resend: ConnectTimeout"

    with pytest.raises(ValueError, match="control character"):
        await sender.send("ravi@example.com", "Ravi\nBcc: x@y.z", "Hi", "Hello\n", None, [])
    with pytest.raises(ValueError, match="not a valid"):
        await sender.send("ravi@example.com,x@y.z", "Ravi", "Hi", "Hello\n", None, [])


# --- Configuration ----------------------------------------------------------------------


async def test_the_sender_follows_the_settings() -> None:
    assert build_email_sender(SimpleNamespace()) is None
    assert build_email_sender(SimpleNamespace(email_from="a@b.test", smtp_host="")) is None

    by_api = build_email_sender(
        SimpleNamespace(resend_api_key=SecretStr("re_key"), email_from="WINGZ <a@b.test>")
    )
    assert isinstance(by_api, ResendSender) and by_api.from_email == "a@b.test"
    await by_api.aclose()

    by_smtp = build_email_sender(
        SimpleNamespace(
            smtp_host="smtp.example.com",
            smtp_port=465,
            smtp_username="u",
            smtp_password=SecretStr("p"),
            smtp_from="WINGZ <c@d.test>",
            smtp_starttls=True,
        )
    )
    assert isinstance(by_smtp, SmtpSender) and by_smtp.from_email == "c@d.test"
    # SMTP falls back to EMAIL_FROM.
    fallback = build_email_sender(
        SimpleNamespace(smtp_host="smtp.example.com", email_from="e@f.test")
    )
    assert isinstance(fallback, SmtpSender) and fallback.from_email == "e@f.test"

    with pytest.raises(EmailConfigError, match="EMAIL_FROM"):
        build_email_sender(SimpleNamespace(resend_api_key="re_key"))
    with pytest.raises(EmailConfigError, match="SMTP_FROM"):
        build_email_sender(SimpleNamespace(smtp_host="smtp.example.com"))
    with pytest.raises(EmailConfigError) as wrong:
        build_email_sender(SimpleNamespace(resend_api_key="re_secret_key", email_from="nope"))
    assert "re_secret_key" not in str(wrong.value)


def test_the_fake_used_by_the_api_tests_is_a_sender() -> None:
    assert isinstance(FakeEmailSender(), EmailSender)
