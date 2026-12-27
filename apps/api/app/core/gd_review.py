"""The GD bot's review of a point of view: what is asked, and what is accepted back.

Pure functions, no network or database. The first turn of a session gets a
full review; the second and third get a shorter one that looks at what
changed.

Grounding: the topic's own trainer notes are always given, with the closest
notes from other GD topics. The model is told to judge facts against those
notes only. A claim the notes do not support is flagged by quoting it under
"check this"; the reply has no field in which a corrected fact could be
given, so the bot cannot replace one unsupported claim with another.

Trainer notes are for staff and the AI. The bot may use their ideas (that is
what "missed angles" are) but a reply that copies a long run of them is
refused.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from app.core import ai_safety, grounded
from app.core.ai_prompts import Prompt
from app.core.ai_safety import Identity, OutputError

PROMPT_VERSION = "gd-1"
POINT_MAX = 2000
REASON_MAX = 240
LINE_MAX = 300
QUOTE_MAX = 200
SIDES = ("for", "against", "other")
# How many words in a row from the trainer notes make a reply a copy.
COPY_RUN = 12

_COMMON = f"""\
You are a group discussion (GD) coach at a training academy in India. A student has written \
their point of view on a GD topic to prepare for a discussion.

Judge facts only against the notes between {grounded.NOTES_OPEN} and {grounded.NOTES_CLOSE}. \
When the student states a fact the notes do not support, do not say what the right fact is: \
copy the student's phrase exactly into "check_these" and nothing more."""

_FULL = f"""{_COMMON}

Give, as one JSON object:
- validity: a whole number from 1 (weak) to 5 (excellent) and up to 3 short reasons. Is the \
reasoning logical, relevant to the topic, and sound against the notes?
- effectiveness: a whole number from 1 to 5 and up to 3 short reasons. Structure, clarity, \
balance between sides, and how persuasive it is.
- check_these: up to 3 phrases copied exactly from the student's text that state a fact the \
notes do not support. An empty list if there are none.
- strengths: up to 3 things the student did well, each one sentence.
- missed_angles: up to 4 angles the student did not cover. Each has "side" ("for", "against" \
or "other") and "point" (one sentence, in your own words).
- counter_arguments: up to 2 arguments another speaker might raise against the student.
- opening_line: one stronger opening line the student could say aloud.
- follow_up_question: one question that pushes the student to think further.

{grounded.RULES}"""

_FOLLOW_UP = f"""{_COMMON}

This is a later turn of the same session: the student is answering your question or revising \
their point of view. Their earlier turns are in the task details. Be brief. Give, as one JSON \
object:
- validity: a whole number from 1 to 5 and up to 2 short reasons.
- effectiveness: a whole number from 1 to 5 and up to 2 short reasons.
- check_these: up to 2 phrases copied exactly from the student's text that state a fact the \
notes do not support. An empty list if there are none.
- improved: up to 2 things that are better than before, each one sentence.
- still_missing: up to 2 things still missing, each one sentence.
- next_step: one sentence: what to practise next, or one more question.

{grounded.RULES}"""


def _scored(description: str) -> dict[str, Any]:
    return {
        "type": "object",
        "properties": {
            "score": {"type": "integer", "description": "Whole number from 1 to 5."},
            "reasons": {"type": "array", "items": {"type": "string"}, "description": description},
        },
        "required": ["score", "reasons"],
        "additionalProperties": False,
    }


def _strings() -> dict[str, Any]:
    return {"type": "array", "items": {"type": "string"}}


def review_schema(first: bool) -> dict[str, Any]:
    properties: dict[str, Any] = {
        "validity": _scored("Logic, relevance and factual soundness."),
        "effectiveness": _scored("Structure, clarity, balance and persuasiveness."),
        "check_these": _strings(),
    }
    if first:
        properties |= {
            "strengths": _strings(),
            "missed_angles": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "side": {"type": "string", "enum": list(SIDES)},
                        "point": {"type": "string"},
                    },
                    "required": ["side", "point"],
                    "additionalProperties": False,
                },
            },
            "counter_arguments": _strings(),
            "opening_line": {"type": "string"},
            "follow_up_question": {"type": "string"},
        }
    else:
        properties |= {
            "improved": _strings(),
            "still_missing": _strings(),
            "next_step": {"type": "string"},
        }
    return {
        "title": "gd_review" if first else "gd_follow_up",
        "type": "object",
        "properties": properties,
        "required": list(properties),
        "additionalProperties": False,
    }


def topic_notes(context: dict[str, Any]) -> list[grounded.Note]:
    """The topic's own trainer notes: always given to the model."""
    title = str(context.get("title") or "")
    return [
        grounded.Note(f"{title}: arguments for", str(context.get("arguments_for") or "")),
        grounded.Note(f"{title}: arguments against", str(context.get("arguments_against") or "")),
        grounded.Note(f"{title}: facts", str(context.get("facts") or "")),
    ]


def review_prompt(
    context: dict[str, Any], related: Sequence[grounded.Note], identity: Identity
) -> tuple[Prompt, str]:
    """The model call for the waiting turn, and the student's text as sent (to check quotes).

    `context` is what app.gd_review_context returned.
    """
    first = int(context["turn_no"]) == 1
    details = [
        ("Topic", str(context.get("title") or "")),
        ("Category", str(context.get("category") or "")),
        ("Background given to students", str(context.get("background") or "")),
        ("Turn", f"{context['turn_no']} of 3"),
    ]
    earlier = context.get("earlier") or []
    for number, turn in enumerate(earlier, start=1):
        said = ai_safety.prepare_for_model(str(turn.get("point") or ""), identity, 600)
        details.append((f"Student's turn {number} (earlier)", said))
        if turn.get("question"):
            details.append((f"Your question after turn {number}", str(turn["question"])))
    sent = ai_safety.prepare_for_model(str(context.get("point") or ""), identity, POINT_MAX)
    user = "\n\n".join(
        [
            grounded.task_block(details),
            grounded.notes_block([*topic_notes(context), *related]),
            f"{grounded.STUDENT_OPEN}\n{sent}\n{grounded.STUDENT_CLOSE}",
        ]
    )
    prompt = Prompt(
        system=_FULL if first else _FOLLOW_UP,
        user=user,
        schema=review_schema(first),
        max_output_tokens=1100 if first else 600,
        temperature=0.3,
    )
    return prompt, sent


def _loose(text: str) -> str:
    return " ".join(text.lower().replace("\u2019", "'").split())


def _score(raw: Any, what: str, max_reasons: int) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise OutputError(f"no_{what}")
    value = raw.get("score")
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 5:
        raise OutputError(f"bad_score_{what}")
    reasons = _lines(raw.get("reasons"), f"{what}_reasons", max_reasons, REASON_MAX)
    if not reasons:
        raise OutputError(f"no_reasons_{what}")
    return {"score": value, "reasons": reasons}


def _lines(raw: Any, what: str, limit: int, max_chars: int) -> list[str]:
    if not isinstance(raw, list):
        raise OutputError(f"bad_list_{what}")
    return [t for item in raw[:10] if (t := ai_safety.plain_text(item, max_chars))][:limit]


def _line(raw: Any, what: str) -> str:
    text = ai_safety.plain_text(raw, LINE_MAX)
    if not text:
        raise OutputError(f"empty_{what}")
    return text


def _check_these(raw: Any, sent_text: str, limit: int) -> list[str]:
    """Only the student's own words: a phrase they did not write is dropped."""
    if not isinstance(raw, list):
        raise OutputError("bad_list_check_these")
    written = _loose(sent_text)
    kept: list[str] = []
    for item in raw[:10]:
        quote = ai_safety.plain_text(item, QUOTE_MAX).strip(" \"'\u201c\u201d")
        if quote and _loose(quote) in written and quote not in kept:
            kept.append(quote)
    return kept[:limit]


def validate_review(
    raw: Any, *, first: bool, sent_text: str, private: Sequence[str]
) -> dict[str, Any]:
    """The review to store and show. Raises OutputError when the reply cannot be used."""
    if not isinstance(raw, dict):
        raise OutputError("not_object")
    reasons = 3 if first else 2
    review: dict[str, Any] = {
        "kind": "full" if first else "follow_up",
        "validity": _score(raw.get("validity"), "validity", reasons),
        "effectiveness": _score(raw.get("effectiveness"), "effectiveness", reasons),
        "check_these": _check_these(raw.get("check_these"), sent_text, 3 if first else 2),
    }
    if first:
        angles_raw = raw.get("missed_angles")
        if not isinstance(angles_raw, list):
            raise OutputError("bad_list_missed_angles")
        angles: list[dict[str, str]] = []
        for item in angles_raw[:10]:
            if not isinstance(item, dict):
                raise OutputError("bad_missed_angle")
            side = str(item.get("side") or "").strip().lower()
            point = ai_safety.plain_text(item.get("point"), LINE_MAX)
            if point:
                angles.append({"side": side if side in SIDES else "other", "point": point})
        review |= {
            "strengths": _lines(raw.get("strengths"), "strengths", 3, REASON_MAX),
            "missed_angles": angles[:4],
            "counter_arguments": _lines(
                raw.get("counter_arguments"), "counter_arguments", 2, LINE_MAX
            ),
            "opening_line": _line(raw.get("opening_line"), "opening_line"),
            "follow_up_question": _line(raw.get("follow_up_question"), "follow_up_question"),
        }
    else:
        review |= {
            "improved": _lines(raw.get("improved"), "improved", 2, REASON_MAX),
            "still_missing": _lines(raw.get("still_missing"), "still_missing", 2, REASON_MAX),
            "next_step": _line(raw.get("next_step"), "next_step"),
        }

    said: list[str] = [*review["validity"]["reasons"], *review["effectiveness"]["reasons"]]
    for value in review.values():
        if isinstance(value, str):
            said.append(value)
        elif isinstance(value, list):
            said.extend(v["point"] if isinstance(v, dict) else v for v in value)
    if grounded.copies_notes(" ".join(said), private, COPY_RUN):
        raise OutputError("copies_notes")
    return review
