"""Cutting a document into pieces small enough to search and to quote.

A piece is about 200 to 400 words, ends at a paragraph or sentence boundary,
and starts with the last sentence or two of the piece before it, so a thought
that straddles a boundary is findable from either side. Something short stays
one piece. Every piece carries its document's title separately.
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass

TARGET_WORDS = 300
MAX_WORDS = 400
OVERLAP_WORDS = 40
MAX_CHARS = 6000

_PARAGRAPH = re.compile(r"\n\s*\n")
_SENTENCE = re.compile(r"(?<=[.!?])[\"')\]]*\s+(?=[\"'(\[]?[A-Z0-9])")


@dataclass(frozen=True)
class Chunk:
    chunk_no: int
    visibility: str
    title: str
    body: str

    @property
    def content_hash(self) -> str:
        """Same title and text, same hash: the vector for it is made once."""
        return hashlib.sha256(f"{self.title}\n{self.body}".encode()).hexdigest()


def _words(text: str) -> int:
    return len(text.split())


def _units(text: str) -> list[str]:
    """Paragraphs, with any paragraph that is too long cut into sentences, then words."""
    units: list[str] = []
    for raw in _PARAGRAPH.split(text):
        paragraph = " ".join(raw.split())
        if not paragraph:
            continue
        if _words(paragraph) <= TARGET_WORDS:
            units.append(paragraph)
            continue
        for sentence in _SENTENCE.split(paragraph):
            words = sentence.split()
            # A "sentence" with no full stop for hundreds of words is cut by count.
            for start in range(0, len(words), MAX_WORDS):
                units.append(" ".join(words[start : start + MAX_WORDS]))
    return units


def _tail(units: list[str]) -> list[str]:
    """The last units of a piece, up to OVERLAP_WORDS, to open the next piece with."""
    kept: list[str] = []
    total = 0
    for unit in reversed(units):
        total += _words(unit)
        if total > OVERLAP_WORDS:
            break
        kept.insert(0, unit)
    return kept


def split_text(text: str) -> list[str]:
    """The pieces of one text, in order. Empty text gives no pieces."""
    units = _units(text)
    if not units:
        return []
    if sum(_words(u) for u in units) <= MAX_WORDS:
        return ["\n\n".join(units)[:MAX_CHARS]]
    pieces: list[str] = []
    current: list[str] = []
    fresh = 0  # units in `current` that are not overlap
    for unit in units:
        if fresh and sum(_words(u) for u in current) + _words(unit) > TARGET_WORDS:
            pieces.append("\n\n".join(current)[:MAX_CHARS])
            current = _tail(current)
            fresh = 0
        current.append(unit)
        fresh += 1
    if fresh:
        pieces.append("\n\n".join(current)[:MAX_CHARS])
    return pieces


def chunk_document(parts: list[dict[str, str]]) -> list[Chunk]:
    """Pieces for a whole source: each part has a visibility, a title and a text."""
    chunks: list[Chunk] = []
    for part in parts:
        title = " ".join(str(part.get("title", "")).split())[:300]
        for body in split_text(str(part.get("text", ""))):
            chunks.append(Chunk(len(chunks), str(part["visibility"]), title, body))
    return chunks
