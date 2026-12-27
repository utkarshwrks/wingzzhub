"""The AI review of a piece of writing: what is asked, and what is accepted back.

Pure functions, no network or database. `review_prompt` builds the one model
call; `validate_review` turns the reply into the review that is stored and
shown, or raises `OutputError`.

What the model is given: the prompt's title and instructions, the trainer's
reviewer notes and model answer, a few words from the academy's word bank,
and the student's text with personal details removed. It is never given the
picture of a PPDT: the reviewer notes describe it.

What is taken from the model: scores, comments, strengths, improvements and
a summary, all reduced to plain text and cut to length. Two things are *not*
taken from it:

- A quote in an improvement must be in the student's own text, or the
  improvement is dropped.
- A vocabulary suggestion names a word-bank entry by its id. The word and
  its meaning shown to the student come from the database, so the model
  cannot invent a word or a meaning.

A reply that repeats a run of the reviewer notes is refused: those are for
staff and the AI only.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Literal

from app.core import ai_safety, grounded
from app.core.ai_prompts import Prompt
from app.core.ai_safety import Identity, OutputError

PROMPT_VERSION = "writing-1"
Kind = Literal["essay", "story", "ppdt"]

BASE_SCORES = ("content", "structure", "grammar", "vocabulary")
PPDT_SCORES = ("perception", "story_logic")
MAX_STRENGTHS = 3
MAX_IMPROVEMENTS = 5
MAX_VOCABULARY = 5
COMMENT_MAX = 300
POINT_MAX = 240
QUOTE_MAX = 200
BETTER_MAX = 300
WHY_MAX = 200
SUMMARY_MAX = 400

WORDS_OPEN, WORDS_CLOSE = "<word_bank>", "</word_bank>"

_KIND_TEXT = {
    "essay": "an essay",
    "story": "a short story",
    "ppdt": "a story written for a Picture Perception and Description Test (PPDT)",
}
_SCORE_TEXT = {
    "content": "Content and relevance: does it answer the task, with real ideas and examples?",
    "structure": "Structure: a clear opening, ordered paragraphs, a close.",
    "grammar": "Grammar: tenses, agreement, articles, punctuation, spelling.",
    "vocabulary": "Vocabulary: word choice, variety and precision.",
    "perception": (
        "Perception of the picture: do the characters the student noted (how many, their sex, "
        "age and mood) and the action fit what the notes say the picture shows?"
    ),
    "story_logic": (
        "The story's logic and outlook: what led to the scene, what is happening, what happens "
        "next; a realistic, constructive outcome led by a main character."
    ),
}


@dataclass(frozen=True)
class BankWord:
    """A word-bank entry offered to the model. `ref` is the id it must use."""

    ref: str
    word: str
    part_of_speech: str
    meaning: str


def score_names(kind: Kind) -> tuple[str, ...]:
    return BASE_SCORES + (PPDT_SCORES if kind == "ppdt" else ())


def _system(kind: Kind) -> str:
    scores = "\n".join(f"- {name}: {_SCORE_TEXT[name]}" for name in score_names(kind))
    ppdt = (
        "You cannot see the picture. The trainer's notes describe it; rely on them alone for "
        "what it shows.\n"
        if kind == "ppdt"
        else ""
    )
    return f"""\
You are a writing coach at a training academy in India. You review {_KIND_TEXT[kind]} written \
by a student who is learning English.
{ppdt}
Give, as one JSON object:
- scores: for each of the following, a whole number from 1 (weak) to 5 (excellent) and one \
short comment that says why.
{scores}
- strengths: up to {MAX_STRENGTHS} things the student did well, each one sentence.
- improvements: up to {MAX_IMPROVEMENTS} of the most useful fixes. Each has "quote" (a short \
phrase copied exactly from the student's text), "problem" (what is wrong with it, one sentence) \
and "better" (how you would write it).
- vocabulary: up to {MAX_VOCABULARY} words from the list between {WORDS_OPEN} and {WORDS_CLOSE} \
that would improve this piece. Each has "ref" (the id of the word, such as W2) and "why" (how \
the student could use it here, one sentence). Use only ids from the list. If nothing fits, give \
an empty list.
- summary: exactly two sentences: what is good, and the one thing to work on next.

Judge the writing against the task in the task details and the trainer's notes. Do not reward \
length. If the text does not attempt the task, say so and score content 1.

{grounded.RULES}"""


def _score_schema(description: str) -> dict[str, Any]:
    return {
        "type": "object",
        "properties": {
            "score": {"type": "integer", "description": "Whole number from 1 to 5."},
            "comment": {"type": "string", "description": description},
        },
        "required": ["score", "comment"],
        "additionalProperties": False,
    }


def review_schema(kind: Kind) -> dict[str, Any]:
    text = {"type": "string"}
    return {
        "title": "writing_review",
        "type": "object",
        "properties": {
            "scores": {
                "type": "object",
                "properties": {n: _score_schema(_SCORE_TEXT[n]) for n in score_names(kind)},
                "required": list(score_names(kind)),
                "additionalProperties": False,
            },
            "strengths": {"type": "array", "items": text},
            "improvements": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {"quote": text, "problem": text, "better": text},
                    "required": ["quote", "problem", "better"],
                    "additionalProperties": False,
                },
            },
            "vocabulary": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {"ref": text, "why": text},
                    "required": ["ref", "why"],
                    "additionalProperties": False,
                },
            },
            "summary": text,
        },
        "required": ["scores", "strengths", "improvements", "vocabulary", "summary"],
        "additionalProperties": False,
    }


def _characters(characters: Any) -> str:
    if not isinstance(characters, list) or not characters:
        return "Characters noted: none."
    parts = [
        f"{n}) {c.get('sex')}, about {c.get('age')} years, mood {c.get('mood')}"
        for n, c in enumerate(characters[:6], start=1)
        if isinstance(c, dict)
    ]
    return f"Characters noted: {len(parts)}. " + "; ".join(parts) + "."


def student_text(context: dict[str, Any], identity: Identity) -> str:
    """What the student wrote, as the model sees it: redacted, and unable to close its block."""
    body = ai_safety.prepare_for_model(str(context.get("body") or ""), identity, 6000)
    if context.get("kind") != "ppdt":
        return body
    action = ai_safety.prepare_for_model(str(context.get("action") or ""), identity, 300)
    return (
        f"{_characters(context.get('characters'))}\n"
        f"Action noted: {action or 'none'}\nStory:\n{body}"
    )


def review_prompt(
    context: dict[str, Any], words: Sequence[BankWord], identity: Identity
) -> tuple[Prompt, str]:
    """The model call for a submitted attempt, and the student text as sent (for checking quotes).

    `context` is what app.writing_review_context returned.
    """
    kind: Kind = context["kind"]
    details = [
        ("Kind", _KIND_TEXT[kind]),
        ("Title", str(context.get("title") or "")),
        ("Instructions", str(context.get("instructions") or "")[:1200]),
        ("Expected length", f"{context.get('min_words')} to {context.get('max_words')} words"),
        ("Words written", str(context.get("word_count") or 0)),
        ("Level", str(context.get("level") or "")),
    ]
    if context.get("is_revision"):
        details.append(("Attempt", "A revision written after an earlier review."))
    notes = [
        grounded.Note("Trainer's reviewer notes", str(context.get("reviewer_notes") or "")),
        grounded.Note("Model answer", str(context.get("model_answer") or "")[:1500]),
    ]
    bank = "\n".join(
        f"[{w.ref}] {grounded.safe_block(w.word, 60)} ({w.part_of_speech}): "
        f"{grounded.safe_block(w.meaning, 300)}"
        for w in words
    )
    sent = student_text(context, identity)
    user = "\n\n".join(
        [
            grounded.task_block(details),
            grounded.notes_block(notes),
            f"{WORDS_OPEN}\n{bank or '(no words)'}\n{WORDS_CLOSE}",
            f"{grounded.STUDENT_OPEN}\n{sent}\n{grounded.STUDENT_CLOSE}",
        ]
    )
    prompt = Prompt(
        system=_system(kind),
        user=user,
        schema=review_schema(kind),
        max_output_tokens=1400,
        temperature=0.2,
    )
    return prompt, sent


def _loose(text: str) -> str:
    return " ".join(text.lower().replace("\u2019", "'").split())


def _text(value: Any, limit: int, what: str) -> str:
    text = ai_safety.plain_text(value, limit)
    if not text:
        raise OutputError(f"empty_{what}")
    return text


def _two_sentences(text: str) -> str:
    parts: list[str] = []
    rest = text
    while rest and len(parts) < 2:
        cut = min((i for i in (rest.find(m) for m in (". ", "! ", "? ")) if i >= 0), default=-1)
        if cut < 0:
            parts.append(rest)
            break
        parts.append(rest[: cut + 1])
        rest = rest[cut + 2 :].lstrip()
    return " ".join(parts)


def _scores(raw: Any, kind: Kind) -> dict[str, dict[str, Any]]:
    if not isinstance(raw, dict):
        raise OutputError("no_scores")
    scores: dict[str, dict[str, Any]] = {}
    for name in score_names(kind):
        item = raw.get(name)
        if not isinstance(item, dict):
            raise OutputError(f"no_score_{name}")
        value = item.get("score")
        if isinstance(value, float) and value.is_integer():
            value = int(value)
        if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 5:
            raise OutputError(f"bad_score_{name}")
        scores[name] = {
            "score": value,
            "comment": _text(item.get("comment"), COMMENT_MAX, f"{name}_comment"),
        }
    return scores


def _improvements(raw: Any, sent_text: str) -> list[dict[str, str]]:
    if not isinstance(raw, list):
        raise OutputError("bad_improvements")
    written = _loose(sent_text)
    kept: list[dict[str, str]] = []
    for item in raw[:10]:
        if not isinstance(item, dict):
            raise OutputError("bad_improvement")
        quote = ai_safety.plain_text(item.get("quote"), QUOTE_MAX).strip(" \"'\u201c\u201d")
        problem = ai_safety.plain_text(item.get("problem"), POINT_MAX)
        better = ai_safety.plain_text(item.get("better"), BETTER_MAX)
        # A quote the student did not write is not a quote: the fix is dropped.
        if quote and problem and better and _loose(quote) in written:
            kept.append({"quote": quote, "problem": problem, "better": better})
    return kept[:MAX_IMPROVEMENTS]


def _vocabulary(raw: Any, words: Sequence[BankWord]) -> list[dict[str, str]]:
    if not isinstance(raw, list):
        raise OutputError("bad_vocabulary")
    by_ref = {w.ref.lower(): w for w in words}
    kept: list[dict[str, str]] = []
    for item in raw[:10]:
        if not isinstance(item, dict):
            raise OutputError("bad_vocabulary_item")
        ref = str(item.get("ref") or "").strip().strip("[]").lower()
        why = ai_safety.plain_text(item.get("why"), WHY_MAX)
        word = by_ref.get(ref)
        # The word and its meaning come from the word bank, never from the model.
        if word is None or not why or any(v["word"] == word.word for v in kept):
            continue
        kept.append(
            {
                "word": word.word,
                "part_of_speech": word.part_of_speech,
                "meaning": word.meaning,
                "why": why,
            }
        )
    return kept[:MAX_VOCABULARY]


def validate_review(
    raw: Any,
    *,
    kind: Kind,
    sent_text: str,
    words: Sequence[BankWord],
    private: Sequence[str],
) -> dict[str, Any]:
    """The review to store and show. Raises OutputError when the reply cannot be used."""
    if not isinstance(raw, dict):
        raise OutputError("not_object")
    scores = _scores(raw.get("scores"), kind)
    strengths_raw = raw.get("strengths")
    if not isinstance(strengths_raw, list):
        raise OutputError("bad_strengths")
    strengths = [t for item in strengths_raw[:10] if (t := ai_safety.plain_text(item, POINT_MAX))][
        :MAX_STRENGTHS
    ]
    improvements = _improvements(raw.get("improvements"), sent_text)
    vocabulary = _vocabulary(raw.get("vocabulary"), words)
    summary = _two_sentences(_text(raw.get("summary"), SUMMARY_MAX, "summary"))

    said = " ".join(
        [
            *(s["comment"] for s in scores.values()),
            *strengths,
            *(f"{i['problem']} {i['better']}" for i in improvements),
            *(v["why"] for v in vocabulary),
            summary,
        ]
    )
    if grounded.copies_notes(said, private):
        raise OutputError("copies_notes")
    return {
        "scores": scores,
        "strengths": strengths,
        "improvements": improvements,
        "vocabulary": vocabulary,
        "summary": summary,
    }
