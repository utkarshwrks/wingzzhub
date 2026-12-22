"""Sending email.

Two ways out, both on free tiers and both from the standard library or a
dependency the API already has:

- `ResendSender`: Resend's HTTP API (decision 33).
- `SmtpSender`: any SMTP server, over TLS.

`build_email_sender` returns None when neither is configured; mail then waits
in the outbox (see app/core/outbox.py).

Rules that hold for every sender:

- A subject, a name or an address that contains a line break or another
  control character is refused before anything is sent, so no value can add a
  header of its own.
- Nothing about a message is logged here: no address, no subject, no body.
  A failure is reported as a short reason (an exception class or a status
  code), never the provider's response text, which can quote the address.
"""

from __future__ import annotations

import asyncio
import base64
import re
import smtplib
import ssl
from dataclasses import dataclass
from email.headerregistry import Address
from email.message import EmailMessage
from email.utils import formataddr, parseaddr
from typing import Any, Protocol, runtime_checkable

import httpx

RESEND_URL = "https://api.resend.com/emails"
SEND_TIMEOUT_SECONDS = 20.0

_CONTROL = re.compile(r"[\x00-\x1f\x7f\u0085\u2028\u2029]")
_ADDRESS = re.compile(r"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9.-]{1,189}$")
_LOCAL_HOSTS = ("localhost", "127.0.0.1", "::1")


class EmailConfigError(Exception):
    """The email settings are present but wrong. The message never holds a secret."""


class EmailSendError(Exception):
    """A message could not be sent. `reason` is short and safe to store and show."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True)
class EmailAttachment:
    filename: str
    content: bytes
    # For example "text/calendar". Parameters go in `params`.
    content_type: str = "application/octet-stream"
    params: tuple[tuple[str, str], ...] = ()


@runtime_checkable
class EmailSender(Protocol):
    """Sends one message. Raises EmailSendError (or ValueError for a bad header)."""

    @property
    def from_email(self) -> str:
        """The bare address mail is sent from."""
        ...

    @property
    def from_name(self) -> str: ...

    async def send(
        self,
        to_email: str,
        to_name: str,
        subject: str,
        text_body: str,
        html_body: str | None,
        attachments: list[EmailAttachment],
    ) -> None: ...

    async def aclose(self) -> None: ...


# --- Header safety ---------------------------------------------------------------


def clean_header(value: str, what: str, *, max_length: int = 200) -> str:
    """The value, or ValueError if it could break out of its header."""
    if _CONTROL.search(value):
        raise ValueError(f"the {what} contains a line break or control character")
    text = value.strip()
    if not text or len(text) > max_length:
        raise ValueError(f"the {what} is empty or too long")
    return text


def clean_address(value: str, what: str = "address") -> str:
    text = clean_header(value, what, max_length=254)
    if not _ADDRESS.match(text) or ".." in text:
        raise ValueError(f"the {what} is not a valid email address")
    return text


def clean_name(value: str, what: str = "name") -> str:
    """A display name. Empty is allowed (the address is then used alone)."""
    if _CONTROL.search(value):
        raise ValueError(f"the {what} contains a line break or control character")
    return value.strip()[:120]


def split_from(value: str) -> tuple[str, str]:
    """`WINGZ Academy <no-reply@example.com>` -> (name, address)."""
    if _CONTROL.search(value):
        raise EmailConfigError("the From address contains a control character")
    name, address = parseaddr(value)
    try:
        return clean_name(name), clean_address(address)
    except ValueError as exc:
        raise EmailConfigError("the From address is not valid") from exc


def _mailbox(name: str, address: str) -> Address:
    local, _, domain = address.rpartition("@")
    return Address(display_name=name, username=local, domain=domain)


def build_message(
    *,
    from_name: str,
    from_email: str,
    to_email: str,
    to_name: str,
    subject: str,
    text_body: str,
    html_body: str | None,
    attachments: list[EmailAttachment],
) -> EmailMessage:
    """The MIME message. A calendar attachment is also added as an alternative
    body part, which is where mail clients look for an invitation."""
    message = EmailMessage()
    message["From"] = _mailbox(clean_name(from_name), clean_address(from_email, "From address"))
    message["To"] = _mailbox(clean_name(to_name), clean_address(to_email, "recipient address"))
    message["Subject"] = clean_header(subject, "subject")
    message["Auto-Submitted"] = "auto-generated"
    message.set_content(text_body)
    if html_body is not None:
        message.add_alternative(html_body, subtype="html")
    for item in attachments:
        maintype, _, subtype = item.content_type.partition("/")
        if maintype == "text" and subtype == "calendar":
            message.add_alternative(
                item.content.decode("utf-8"), subtype="calendar", params=dict(item.params)
            )
    for item in attachments:
        maintype, _, subtype = item.content_type.partition("/")
        message.add_attachment(
            item.content,
            maintype=maintype or "application",
            subtype=subtype or "octet-stream",
            filename=clean_header(item.filename, "file name", max_length=100),
            params=dict(item.params),
        )
    return message


# --- Senders -----------------------------------------------------------------------


class SmtpSender:
    """SMTP with TLS: implicit on port 465, STARTTLS otherwise.

    A password is never sent over a connection that is not encrypted, unless
    the server is this machine (a local test server).
    """

    def __init__(
        self,
        *,
        host: str,
        port: int,
        sender: str,
        username: str | None = None,
        password: str | None = None,
        starttls: bool = True,
        timeout: float = SEND_TIMEOUT_SECONDS,
    ) -> None:
        if _CONTROL.search(host) or not host.strip():
            raise EmailConfigError("SMTP_HOST is not valid")
        if not 1 <= port <= 65535:
            raise EmailConfigError("SMTP_PORT is not valid")
        self._host = host.strip()
        self._port = port
        self._from_name, self._from_email = split_from(sender)
        self._username = username or None
        self._password = password or None
        self._implicit_tls = port == 465
        self._starttls = starttls and not self._implicit_tls
        self._timeout = timeout
        if bool(self._username) != bool(self._password):
            raise EmailConfigError("SMTP_USERNAME and SMTP_PASSWORD must be set together")
        encrypted = self._implicit_tls or self._starttls
        if self._username and not encrypted and self._host not in _LOCAL_HOSTS:
            raise EmailConfigError("SMTP with a password needs TLS (port 465 or SMTP_STARTTLS)")

    @property
    def from_email(self) -> str:
        return self._from_email

    @property
    def from_name(self) -> str:
        return self._from_name

    def _deliver(self, message: EmailMessage) -> None:
        context = ssl.create_default_context()
        server: smtplib.SMTP
        if self._implicit_tls:
            server = smtplib.SMTP_SSL(
                self._host, self._port, timeout=self._timeout, context=context
            )
        else:
            server = smtplib.SMTP(self._host, self._port, timeout=self._timeout)
        with server:
            if self._starttls:
                server.starttls(context=context)
            if self._username and self._password:
                server.login(self._username, self._password)
            server.send_message(message)

    async def send(
        self,
        to_email: str,
        to_name: str,
        subject: str,
        text_body: str,
        html_body: str | None,
        attachments: list[EmailAttachment],
    ) -> None:
        message = build_message(
            from_name=self._from_name,
            from_email=self._from_email,
            to_email=to_email,
            to_name=to_name,
            subject=subject,
            text_body=text_body,
            html_body=html_body,
            attachments=attachments,
        )
        try:
            await asyncio.to_thread(self._deliver, message)
        except smtplib.SMTPResponseException as exc:
            # The server's text can quote the recipient, so only its number is kept.
            raise EmailSendError(f"smtp: {type(exc).__name__} {exc.smtp_code}") from None
        except (smtplib.SMTPException, OSError) as exc:
            raise EmailSendError(f"smtp: {type(exc).__name__}") from None

    async def aclose(self) -> None:
        return None


class ResendSender:
    """Resend's HTTP API."""

    def __init__(
        self,
        *,
        api_key: str,
        sender: str,
        client: httpx.AsyncClient | None = None,
        timeout: float = SEND_TIMEOUT_SECONDS,
    ) -> None:
        if not api_key.strip() or _CONTROL.search(api_key):
            raise EmailConfigError("RESEND_API_KEY is not valid")
        self._api_key = api_key.strip()
        self._from_name, self._from_email = split_from(sender)
        self._client = client or httpx.AsyncClient(timeout=timeout)

    @property
    def from_email(self) -> str:
        return self._from_email

    @property
    def from_name(self) -> str:
        return self._from_name

    async def send(
        self,
        to_email: str,
        to_name: str,
        subject: str,
        text_body: str,
        html_body: str | None,
        attachments: list[EmailAttachment],
    ) -> None:
        body: dict[str, Any] = {
            "from": formataddr((self._from_name, self._from_email)),
            "to": [formataddr((clean_name(to_name), clean_address(to_email, "recipient address")))],
            "subject": clean_header(subject, "subject"),
            "text": text_body,
            "headers": {"Auto-Submitted": "auto-generated"},
        }
        if html_body is not None:
            body["html"] = html_body
        if attachments:
            body["attachments"] = [
                {
                    "filename": clean_header(item.filename, "file name", max_length=100),
                    "content": base64.b64encode(item.content).decode("ascii"),
                    "content_type": "; ".join(
                        [item.content_type, *(f"{k}={v}" for k, v in item.params)]
                    ),
                }
                for item in attachments
            ]
        try:
            response = await self._client.post(
                RESEND_URL, json=body, headers={"Authorization": f"Bearer {self._api_key}"}
            )
        except httpx.HTTPError as exc:
            raise EmailSendError(f"resend: {type(exc).__name__}") from None
        if response.status_code >= 300:
            # The response body can quote the recipient; the status says enough.
            raise EmailSendError(f"resend: HTTP {response.status_code}")

    async def aclose(self) -> None:
        await self._client.aclose()


# --- Configuration -----------------------------------------------------------------


def _plain(value: Any) -> str | None:
    """A setting as text. Secrets (pydantic SecretStr) are opened here only."""
    if value is None:
        return None
    reveal = getattr(value, "get_secret_value", None)
    text = reveal() if callable(reveal) else str(value)
    return text.strip() or None


def build_email_sender(settings: Any) -> EmailSender | None:
    """The sender the settings describe, or None when email is not configured.

    Resend is used when RESEND_API_KEY and EMAIL_FROM are set; otherwise SMTP
    when SMTP_HOST and a From address (SMTP_FROM, or EMAIL_FROM) are set.
    Settings that are half filled in raise EmailConfigError.
    """
    email_from = _plain(getattr(settings, "email_from", None))
    resend_key = _plain(getattr(settings, "resend_api_key", None))
    smtp_host = _plain(getattr(settings, "smtp_host", None))
    smtp_from = _plain(getattr(settings, "smtp_from", None)) or email_from

    if resend_key:
        if not email_from:
            raise EmailConfigError("RESEND_API_KEY is set but EMAIL_FROM is not")
        return ResendSender(api_key=resend_key, sender=email_from)
    if smtp_host:
        if not smtp_from:
            raise EmailConfigError("SMTP_HOST is set but SMTP_FROM is not")
        return SmtpSender(
            host=smtp_host,
            port=int(getattr(settings, "smtp_port", 587) or 587),
            sender=smtp_from,
            username=_plain(getattr(settings, "smtp_username", None)),
            password=_plain(getattr(settings, "smtp_password", None)),
            starttls=bool(getattr(settings, "smtp_starttls", True)),
        )
    return None
