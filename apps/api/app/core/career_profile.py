"""A resume as a career profile: what is asked of the model, and what is accepted back.

Pure functions, no network or database. `draft_prompt` builds the one model
call; `validate_draft` turns the reply into the draft the student reviews, or
raises `OutputError`.

What the model is given: the resume's text with email addresses, phone
numbers, links, long numbers and the student's own name removed, inside a
marked block that it is told to treat as data. Other people's names and a
street address are not recognised and may remain. What is taken back is a small set of plain
fields, each cut to length and counted. The draft is only a starting point:
nothing is used for matching until the student has reviewed it, edited it
and ticked the box.

`normalise_profile` applies the same cleaning to what the student saves, so
a profile typed into the form and one drafted from a resume have one shape.
"""

from __future__ import annotations

import re
from typing import Any

from app.core import ai_safety, grounded
from app.core.ai_prompts import Prompt
from app.core.ai_safety import Identity, OutputError

PROMPT_VERSION = "career-1"
RESUME_MAX_CHARS = 12000

MAX_SKILLS = 40
MAX_EDUCATION = 5
MAX_PAST_ROLES = 10
MAX_TARGET_ROLES = 5
MAX_LOCATIONS = 5
SKILL_MAX = 40
ROLE_MAX = 100
LOCATION_MAX = 60
LEVELS = ("student", "fresher", "junior", "mid", "senior")
WANTS = ("internships", "jobs", "both")
SENIORITY = ("intern", "entry", "junior", "mid", "senior", "lead")
DEFAULT_SENIORITY = ("intern", "entry", "junior")

_SYSTEM = f"""\
You read a student's resume and fill in a short career profile for a job board. You are a careful \
clerk: you copy what the resume says into fields. You do not judge, advise or invent.

What to fill in:
- skills: up to {MAX_SKILLS} skills the resume names (tools, languages, methods, subjects), each \
a short common name in lower case, for example "python", "excel", "public speaking".
- education: up to {MAX_EDUCATION} entries with the degree, the field of study and the final year.
- experience_level: one of student, fresher, junior, mid, senior, from the work history shown.
- past_roles: up to {MAX_PAST_ROLES} job or internship titles the person has held.
- target_roles: up to {MAX_TARGET_ROLES} job titles this person could apply for now, based only on \
their skills and past roles.
- locations: up to {MAX_LOCATIONS} cities or countries the resume says they want to work in. \
Leave it empty when the resume does not say.
- remote_ok: false only when the resume says they do not want remote work.
- wants: internships, jobs or both, from what the resume says they are looking for; "both" when \
it does not say.

Use only what is written in the resume. Leave a field empty rather than guess.

{grounded.RULES}"""

_TEXT_ITEM = {"type": "string"}


def draft_schema() -> dict[str, Any]:
    return {
        "type": "object",
        "additionalProperties": False,
        "required": [
            "skills", "education", "experience_level", "past_roles", "target_roles", "locations",
            "remote_ok", "wants",
        ],
        "properties": {
            "skills": {"type": "array", "items": _TEXT_ITEM},
            "education": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": False,
                    "required": ["degree", "field", "year"],
                    "properties": {
                        "degree": {"type": "string"},
                        "field": {"type": "string"},
                        "year": {"type": ["integer", "null"]},
                    },
                },
            },
            "experience_level": {"type": "string", "enum": list(LEVELS)},
            "past_roles": {"type": "array", "items": _TEXT_ITEM},
            "target_roles": {"type": "array", "items": _TEXT_ITEM},
            "locations": {"type": "array", "items": _TEXT_ITEM},
            "remote_ok": {"type": "boolean"},
            "wants": {"type": "string", "enum": list(WANTS)},
        },
    }  # fmt: skip


def draft_prompt(resume_text: str, identity: Identity) -> Prompt:
    """The one model call. The resume is redacted here, before anything leaves."""
    user = "Fill in the career profile from this resume.\n\n" + grounded.student_block(
        resume_text, identity, RESUME_MAX_CHARS
    )
    return Prompt(
        system=_SYSTEM,
        user=user,
        schema=draft_schema(),
        max_output_tokens=1200,
        temperature=0.1,
    )


_BRACKETED = re.compile(r"\[[a-z ]{2,12}\]")


def _line(value: Any, limit: int) -> str:
    """One clean line of plain text, or '' when it is not text. No markup, links
    or addresses survive. Raises OutputError when it repeats the instructions."""
    if not isinstance(value, str):
        return ""
    text = _BRACKETED.sub(" ", ai_safety.plain_text(value, limit * 2))
    return " ".join(text.split())[:limit].strip(" ,;:-")


def _lines(value: Any, most: int, limit: int, *, lower: bool = False) -> list[str]:
    if not isinstance(value, list):
        return []
    kept: list[str] = []
    seen: set[str] = set()
    for item in value:
        text = _line(item, limit)
        text = text.lower() if lower else text
        if text and text.lower() not in seen:
            seen.add(text.lower())
            kept.append(text)
    return kept[:most]


def _education(value: Any) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        return []
    kept: list[dict[str, Any]] = []
    for item in value:
        if not isinstance(item, dict):
            continue
        degree = _line(item.get("degree"), 100)
        if not degree:
            continue
        year = item.get("year")
        kept.append(
            {
                "degree": degree,
                "field": _line(item.get("field"), 100),
                "year": year
                if isinstance(year, int) and not isinstance(year, bool) and 1970 <= year <= 2100
                else None,
            }
        )
    return kept[:MAX_EDUCATION]


def normalise_profile(raw: dict[str, Any]) -> dict[str, Any]:
    """The profile fields, cleaned and cut to their limits. Raises OutputError
    when a choice field is not one of its values."""
    level = raw.get("experience_level")
    wants = raw.get("wants", "both")
    if level not in LEVELS or wants not in WANTS:
        raise OutputError("profile_choice")
    seniority = [s for s in SENIORITY if s in (raw.get("seniority") or DEFAULT_SENIORITY)]
    return {
        "skills": _lines(raw.get("skills"), MAX_SKILLS, SKILL_MAX, lower=True),
        "education": _education(raw.get("education")),
        "experience_level": level,
        "past_roles": _lines(raw.get("past_roles"), MAX_PAST_ROLES, ROLE_MAX),
        "target_roles": _lines(raw.get("target_roles"), MAX_TARGET_ROLES, ROLE_MAX),
        "locations": _lines(raw.get("locations"), MAX_LOCATIONS, LOCATION_MAX),
        "remote_ok": raw.get("remote_ok") is not False,
        "wants": wants,
        "seniority": seniority or list(DEFAULT_SENIORITY),
    }


def validate_draft(raw: dict[str, Any]) -> dict[str, Any]:
    """The reply as a draft. Raises OutputError when it holds nothing usable
    or gives the instructions away."""
    if not isinstance(raw, dict):
        raise OutputError("not_an_object")
    draft = normalise_profile(raw)
    if not draft["skills"] and not draft["past_roles"] and not draft["education"]:
        raise OutputError("empty_profile")
    return draft
