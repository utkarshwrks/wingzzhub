"""Shared pieces for staff-written content: plain text, https links, pages.

Everything staff type is stored and shown as plain text. Nothing here strips
markup: the web app renders text nodes only, so a tag is shown as the
characters it is made of. What is refused is what plain text never needs:
control characters other than a line break or a tab.
"""

from __future__ import annotations

from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import AfterValidator, Field

Level = Literal["basic", "intermediate", "advanced"]

HTTPS_MESSAGE = "Enter a link that starts with https://"


def plain_text(value: str) -> str:
    """Refuse control characters; line breaks and tabs are kept."""
    for char in value:
        code = ord(char)
        if (code < 32 and char not in "\n\t") or code == 127 or 0x80 <= code <= 0x9F:
            raise ValueError("text must not contain control characters")
    return value.replace("\r\n", "\n")


def single_line(value: str) -> str:
    """Plain text with no line breaks, for titles and other one-line fields."""
    if "\n" in value or "\r" in value or "\t" in value:
        raise ValueError("this field is a single line")
    return plain_text(value)


def https_url(value: str) -> str:
    """Only a plain https link: a dotted host, no user part, no spaces."""
    if any(c.isspace() or ord(c) < 32 or c == "\\" for c in value):
        raise ValueError(HTTPS_MESSAGE)
    try:
        parts = urlsplit(value)
        host = parts.hostname
    except ValueError as exc:
        raise ValueError(HTTPS_MESSAGE) from exc
    if (
        parts.scheme.lower() != "https"
        or not host
        or "." not in host
        or parts.username is not None
        or parts.password is not None
        or not host.isascii()
    ):
        raise ValueError(HTTPS_MESSAGE)
    return "https://" + value[value.index("://") + 3 :]


# Use as: Title = Annotated[str, Field(min_length=1, max_length=200), SingleLine]
SingleLine = AfterValidator(single_line)
PlainText = AfterValidator(plain_text)

HttpsUrl = Annotated[str, Field(min_length=1, max_length=2000), AfterValidator(https_url)]


def like_pattern(query: str | None) -> str | None:
    """A search term as an ILIKE pattern, with its own wildcards made literal."""
    if not query:
        return None
    escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"
