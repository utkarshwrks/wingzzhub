"""Shared pieces for staff-written content: plain text, https links, pages.

Everything staff type is stored and shown as plain text. Nothing here strips
markup: the web app renders text nodes only, so a tag is shown as the
characters it is made of. What is refused is what plain text never needs:
control characters other than a line break or a tab.
"""

from __future__ import annotations

import re
from typing import Annotated, Literal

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


# The rule of app.external_url_is_safe, so the API and the database agree:
# https, a dotted ASCII host of letters, digits and hyphens, an optional port,
# then anything that is not a space, a control character, a quote, an angle
# bracket or a backslash. No "user@host".
_HTTPS_URL = re.compile(
    r"^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+"
    r"(:[0-9]{1,5})?([/?#][^\s\x00-\x1f\x7f\"<>\\]*)?$",
    re.IGNORECASE,
)
MAX_URL_LENGTH = 500


def https_url(value: str) -> str:
    """Only a plain https link, as the database will also insist."""
    if len(value) > MAX_URL_LENGTH or not value.isascii() or not _HTTPS_URL.fullmatch(value):
        raise ValueError(HTTPS_MESSAGE)
    return "https://" + value[8:]


# Use as: Title = Annotated[str, Field(min_length=1, max_length=200), SingleLine]
SingleLine = AfterValidator(single_line)
PlainText = AfterValidator(plain_text)

HttpsUrl = Annotated[str, Field(min_length=1, max_length=MAX_URL_LENGTH), AfterValidator(https_url)]


def like_pattern(query: str | None) -> str | None:
    """A search term as an ILIKE pattern, with its own wildcards made literal."""
    if not query:
        return None
    escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"
