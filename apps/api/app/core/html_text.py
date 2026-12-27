"""HTML from a job source, as plain text.

Source HTML is never stored and never rendered. This reads it with the
standard library's tolerant parser, keeps the words, turns block tags into
line breaks and list items into dashes, and drops scripts, styles and every
attribute (so no link, image or handler survives). The result is plain text
that the web app shows as text.
"""

from __future__ import annotations

import re
from html.parser import HTMLParser

MAX_INPUT_CHARS = 200_000

_SKIP = frozenset(
    {"script", "style", "template", "noscript", "svg", "iframe", "object", "head", "title",
     "math", "select", "textarea", "button"}
)  # fmt: skip
_BLOCK = frozenset(
    {"p", "div", "section", "article", "header", "footer", "ul", "ol", "table", "tr", "h1", "h2",
     "h3", "h4", "h5", "h6", "blockquote", "pre", "hr", "dl", "dt", "dd"}
)  # fmt: skip
_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]")
_SPACES = re.compile(r"[ \t\u00a0]+")
_BLANK_LINES = re.compile(r"\n{3,}")


class _Text(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self._skipping = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in _SKIP:
            self._skipping += 1
        elif self._skipping:
            return
        elif tag == "br":
            self.parts.append("\n")
        elif tag == "li":
            self.parts.append("\n- ")
        elif tag in _BLOCK:
            self.parts.append("\n\n")

    def handle_endtag(self, tag: str) -> None:
        if tag in _SKIP:
            self._skipping = max(0, self._skipping - 1)
        elif not self._skipping and tag in _BLOCK:
            self.parts.append("\n\n")

    def handle_data(self, data: str) -> None:
        if not self._skipping:
            self.parts.append(data)


def html_to_text(html: object, max_chars: int) -> str:
    """Plain text of `html`, at most `max_chars` long. Not a string gives ''."""
    if not isinstance(html, str):
        return ""
    parser = _Text()
    try:
        parser.feed(html[:MAX_INPUT_CHARS])
        parser.close()
    except Exception:
        return ""
    text = _CONTROL.sub("", "".join(parser.parts).replace("\r", "\n"))
    lines = [_SPACES.sub(" ", line).strip() for line in text.split("\n")]
    text = _BLANK_LINES.sub("\n\n", "\n".join(lines)).strip()
    return text[:max_chars].rstrip()


def one_line(value: object, max_chars: int) -> str:
    """A short field from a source as one clean line. Not a string gives ''."""
    if not isinstance(value, str):
        return ""
    return " ".join(_CONTROL.sub("", value).split())[:max_chars].strip()
