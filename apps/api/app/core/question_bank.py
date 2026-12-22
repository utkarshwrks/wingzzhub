"""Question bank import: checking and tidying the researched files.

Pure functions: no database, no request. The admin import route and the
command-line importer (scripts/import_question_bank.py) both run a file
through `check_document` before anything is sent to the database, so both
refuse exactly the same rows for exactly the same reasons.

A file is one JSON object in either of two shapes:

    {"company": {...}, "questions": [...]}        one company per file (content/question-bank)
    {"companies": [...], "questions": [...]}      what app.import_question_bank takes

The rules mirror the table constraints in the question bank migration. The
database checks them again; the point of checking here first is a precise
answer (file, row number, reason) before a single row is written.

Nothing here marks a question as official. A `source_is_official` key on a
company or a round is accepted, because the research files carry it, and is
dropped: the database has no such column and the app never claims it.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import re
from dataclasses import dataclass, field
from typing import Any, Final, Literal, get_args
from urllib.parse import urlsplit

QuestionKind = Literal[
    "aptitude",
    "reasoning",
    "verbal",
    "technical",
    "coding",
    "hr",
    "managerial",
    "group_discussion",
    "essay",
    "other",
]
Difficulty = Literal["easy", "medium", "hard"]
ReviewStatus = Literal["draft", "approved", "rejected"]

QUESTION_KINDS: Final[tuple[str, ...]] = get_args(QuestionKind)
DIFFICULTIES: Final[tuple[str, ...]] = get_args(Difficulty)

# The one wording every screen shows next to a question. There is no
# "official" flag anywhere, so nothing can be labelled official by mistake.
QUESTION_LABEL: Final = "Reported by candidates and preparation sites — not official"

# Other spellings that research files use for the kinds above.
_KIND_ALIASES: Final[dict[str, str]] = {
    "quant": "aptitude",
    "quantitative": "aptitude",
    "quantitative_aptitude": "aptitude",
    "numerical": "aptitude",
    "numerical_ability": "aptitude",
    "logical": "reasoning",
    "logical_reasoning": "reasoning",
    "analytical": "reasoning",
    "english": "verbal",
    "verbal_ability": "verbal",
    "tech": "technical",
    "programming": "coding",
    "code": "coding",
    "behavioural": "hr",
    "behavioral": "hr",
    "human_resources": "hr",
    "management": "managerial",
    "gd": "group_discussion",
    "essay_writing": "essay",
    "others": "other",
    "misc": "other",
}

MAX_COMPANIES: Final = 200
MAX_QUESTIONS: Final = 5000
MAX_ROUNDS: Final = 50
MAX_SECTIONS: Final = 20
MAX_URL: Final = 1000
MAX_SLUG: Final = 60
MAX_NAME: Final = 120
MAX_ABOUT: Final = 5000
MAX_HIRING_PROCESS: Final = 10000
MAX_TIPS: Final = 5000
MAX_ROUND_DESCRIPTION: Final = 5000
MAX_ROUND_FORMAT: Final = 200
MAX_DURATION_MINUTES: Final = 1440
MAX_SECTION_NUMBER: Final = 1000
MAX_TOPIC: Final = 120
MAX_SOURCE_NAME: Final = 200
MAX_PROMPT: Final = 6000
MAX_ANSWER: Final = 10000
MAX_NOTE: Final = 1000
MIN_OPTIONS: Final = 2
MAX_OPTIONS: Final = 8
MAX_OPTION: Final = 1000
MIN_YEAR: Final = 1990
MAX_YEAR: Final = 2100

_SLUG = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
_SPACE = re.compile(r"\s+")

_COMPANY_KEYS: Final = frozenset(
    {
        "slug",
        "name",
        "about",
        "hiring_process",
        "tips",
        "source_url",
        "checked_on",
        "rounds",
        "source_is_official",
    }
)
_ROUND_KEYS: Final = frozenset(
    {
        "position",
        "name",
        "description",
        "format",
        "duration_minutes",
        "sections",
        "source_url",
        "checked_on",
        "source_is_official",
    }
)
_SECTION_KEYS: Final = frozenset({"name", "questions", "minutes"})
_QUESTION_KEYS: Final = frozenset(
    {
        "company_slug",
        "round_name",
        "topic",
        "kind",
        "difficulty",
        "year_reported",
        "source_url",
        "source_name",
        "prompt",
        "options",
        "correct_index",
        "answer",
        "working",
        "verified",
    }
)

ProblemType = Literal["file", "company", "round", "question"]


@dataclass(frozen=True)
class Problem:
    """One row that will not be imported. `index` counts from 1 inside its list
    in the file (rounds: inside their company); None is the file as a whole.
    `reason` names the field and the rule, never the content."""

    file: str
    type: ProblemType
    index: int | None
    reason: str

    def as_dict(self) -> dict[str, Any]:
        return {"file": self.file, "type": self.type, "index": self.index, "reason": self.reason}

    def __str__(self) -> str:
        where = self.type if self.index is None else f"{self.type} #{self.index}"
        return f"{self.file}: {where}: {self.reason}"


@dataclass
class Checked:
    """What is left of one or more files after checking: only rows that passed,
    in the shape app.import_question_bank takes."""

    companies: list[dict[str, Any]] = field(default_factory=list)
    questions: list[dict[str, Any]] = field(default_factory=list)
    problems: list[Problem] = field(default_factory=list)

    @property
    def round_count(self) -> int:
        return sum(len(c["rounds"]) for c in self.companies)

    def payload(self) -> dict[str, Any]:
        return {"companies": self.companies, "questions": self.questions}


class _Invalid(Exception):
    """A row breaks a rule. The message is the reason."""


def normalise_kind(value: Any) -> str | None:
    """The database's name for a kind of question, or None when it is not one."""
    if not isinstance(value, str):
        return None
    key = _SPACE.sub("_", value.strip().lower().replace("-", "_").replace("/", "_"))
    key = _KIND_ALIASES.get(key, key)
    return key if key in QUESTION_KINDS else None


def https_problem(value: Any) -> str | None:
    """Why a source link is refused, or None when it is fine.

    Sources open in the reader's browser, so: https only, a real host name, no
    user name or password, no spaces or control characters.
    """
    if not isinstance(value, str) or not value.strip():
        return "is required"
    url = value.strip()
    if len(url) > MAX_URL:
        return f"must be {MAX_URL} characters or fewer"
    if any(c.isspace() or ord(c) < 32 or ord(c) == 127 for c in url):
        return "must not contain spaces"
    try:
        parts = urlsplit(url)
        host = parts.hostname
        _ = parts.port
        ok = (
            url.lower().startswith("https://")
            and bool(host)
            and "." in (host or "").strip(".")
            and not parts.username
            and not parts.password
        )
    except ValueError:
        ok = False
    return None if ok else "must be a link that starts with https://"


def clean_https_url(value: str) -> str:
    """The link, trimmed, for request models. Raises ValueError when refused."""
    problem = https_problem(value)
    if problem is not None:
        raise ValueError("Enter a link that starts with https://")
    return value.strip()


def question_key(company_slug: str | None, prompt: str) -> str:
    """How a question is recognised: its company and its prompt in lower case
    with runs of white space collapsed (as app.question_hash does)."""
    slug = (company_slug or "").strip().lower()
    text = _SPACE.sub(" ", prompt.lower()).strip()
    return hashlib.sha256(f"{slug}\n{text}".encode()).hexdigest()


def lines_of(text: str) -> list[str]:
    """Stored text as its non-empty lines (tips are kept one per line)."""
    return [line.strip() for line in text.splitlines() if line.strip()]


# --- field readers ------------------------------------------------------------


def _has_nul(value: Any) -> bool:
    if isinstance(value, str):
        return "\x00" in value
    if isinstance(value, dict):
        return any(_has_nul(k) or _has_nul(v) for k, v in value.items())
    if isinstance(value, list):
        return any(_has_nul(v) for v in value)
    return False


def _unknown_keys(row: dict[str, Any], allowed: frozenset[str]) -> None:
    extra = sorted(str(k)[:40] for k in row if k not in allowed)
    if extra:
        raise _Invalid("unknown field: " + ", ".join(extra[:5]))


def _text(row: dict[str, Any], key: str, *, maximum: int, required: bool = False) -> str:
    """A string, or a list of strings joined one per line. Missing or null is empty."""
    value = row.get(key)
    if value is None:
        text = ""
    elif isinstance(value, str):
        text = value.strip()
    elif isinstance(value, list):
        if not all(isinstance(v, str) for v in value):
            raise _Invalid(f"{key} must be text or a list of lines")
        text = "\n".join(v.strip() for v in value if v.strip())
    else:
        raise _Invalid(f"{key} must be text")
    if required and not text:
        raise _Invalid(f"{key} is required")
    if len(text) > maximum:
        raise _Invalid(f"{key} must be {maximum} characters or fewer")
    return text


def _plain(row: dict[str, Any], key: str, *, maximum: int, required: bool = False) -> str:
    """A single string (not a list)."""
    value = row.get(key)
    if value is not None and not isinstance(value, str):
        raise _Invalid(f"{key} must be text")
    return _text(row, key, maximum=maximum, required=required)


def _integer(row: dict[str, Any], key: str, *, low: int, high: int) -> int | None:
    value = row.get(key)
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int):
        raise _Invalid(f"{key} must be a whole number")
    if not low <= value <= high:
        raise _Invalid(f"{key} must be between {low} and {high}")
    return value


def _date(row: dict[str, Any], key: str, *, required: bool) -> str | None:
    value = row.get(key)
    if value is None or (isinstance(value, str) and not value.strip()):
        if required:
            raise _Invalid(f"{key} is required (the date the source was checked)")
        return None
    if not isinstance(value, str):
        raise _Invalid(f"{key} must be a date like 2026-12-23")
    try:
        return dt.date.fromisoformat(value.strip()).isoformat()
    except ValueError:
        raise _Invalid(f"{key} must be a date like 2026-12-23") from None


def _source(row: dict[str, Any], *, required: bool) -> str | None:
    value = row.get("source_url")
    if value is None or (isinstance(value, str) and not value.strip()):
        if required:
            raise _Invalid("source_url is required: a row without a source is not imported")
        return None
    problem = https_problem(value)
    if problem is not None:
        raise _Invalid(f"source_url {problem}")
    cleaned: str = value.strip()
    return cleaned


def _sections(row: dict[str, Any]) -> list[dict[str, Any]]:
    value = row.get("sections")
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > MAX_SECTIONS:
        raise _Invalid(f"sections must be a list of at most {MAX_SECTIONS}")
    cleaned = []
    for number, section in enumerate(value, start=1):
        if not isinstance(section, dict):
            raise _Invalid(f"section {number} must be an object with a name")
        extra = sorted(str(k)[:40] for k in section if k not in _SECTION_KEYS)
        if extra:
            raise _Invalid(f"section {number} has an unknown field: {', '.join(extra[:5])}")
        name = section.get("name")
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= MAX_NAME:
            raise _Invalid(f"section {number} needs a name of 1 to {MAX_NAME} characters")
        item: dict[str, Any] = {"name": name.strip()}
        for key in ("questions", "minutes"):
            try:
                item[key] = _integer(section, key, low=0, high=MAX_SECTION_NUMBER)
            except _Invalid as exc:
                raise _Invalid(f"section {number}: {exc}") from None
        cleaned.append(item)
    return cleaned


def clean_options(value: Any) -> list[str] | None:
    """The options of a multiple-choice question, or None for an open question."""
    if value is None:
        return None
    if not isinstance(value, list) or not MIN_OPTIONS <= len(value) <= MAX_OPTIONS:
        raise ValueError(f"options must be {MIN_OPTIONS} to {MAX_OPTIONS} texts, or left out")
    options = []
    for option in value:
        if not isinstance(option, str) or not 1 <= len(option.strip()) <= MAX_OPTION:
            raise ValueError(f"each option must be text of 1 to {MAX_OPTION} characters")
        options.append(option.strip())
    return options


def correct_index_problem(options: list[str] | None, correct_index: int | None) -> str | None:
    """Why a correct answer is refused for these options, or None."""
    if correct_index is None:
        return None
    if options is None:
        return "correct_index needs options: an open question has no correct option"
    if not 0 <= correct_index < len(options):
        return "correct_index must be the position of one of the options, counting from 0"
    return None


# --- rows -----------------------------------------------------------------------


def _round(row: Any) -> dict[str, Any]:
    if not isinstance(row, dict):
        raise _Invalid("must be an object")
    _unknown_keys(row, _ROUND_KEYS)
    return {
        "position": _integer(row, "position", low=1, high=MAX_ROUNDS),
        "name": _plain(row, "name", maximum=MAX_NAME, required=True),
        "description": _text(row, "description", maximum=MAX_ROUND_DESCRIPTION),
        "format": _text(row, "format", maximum=MAX_ROUND_FORMAT),
        "duration_minutes": _integer(row, "duration_minutes", low=1, high=MAX_DURATION_MINUTES),
        "sections": _sections(row),
        "source_url": _source(row, required=False),
        "checked_on": _date(row, "checked_on", required=False),
    }


def _company(row: Any) -> dict[str, Any]:
    if not isinstance(row, dict):
        raise _Invalid("must be an object")
    _unknown_keys(row, _COMPANY_KEYS)
    slug = _plain(row, "slug", maximum=MAX_SLUG, required=True).lower()
    if not _SLUG.fullmatch(slug):
        raise _Invalid("slug must be lower-case letters, digits and single hyphens")
    rounds = row.get("rounds")
    if rounds is not None and (not isinstance(rounds, list) or len(rounds) > MAX_ROUNDS):
        raise _Invalid(f"rounds must be a list of at most {MAX_ROUNDS}")
    return {
        "slug": slug,
        "name": _plain(row, "name", maximum=MAX_NAME, required=True),
        "about": _text(row, "about", maximum=MAX_ABOUT),
        "hiring_process": _text(row, "hiring_process", maximum=MAX_HIRING_PROCESS),
        "tips": _text(row, "tips", maximum=MAX_TIPS),
        "source_url": _source(row, required=True),
        "checked_on": _date(row, "checked_on", required=True),
        "rounds": [],
    }


def _question(row: Any) -> dict[str, Any]:
    if not isinstance(row, dict):
        raise _Invalid("must be an object")
    _unknown_keys(row, _QUESTION_KEYS)
    # The brief: a question that cannot be traced to a source is not imported.
    source_url = _source(row, required=True)

    slug_value = row.get("company_slug")
    if slug_value is not None and not isinstance(slug_value, str):
        raise _Invalid("company_slug must be text, or null for a general question")
    slug = (slug_value or "").strip().lower() or None
    if slug is not None and (len(slug) > MAX_SLUG or not _SLUG.fullmatch(slug)):
        raise _Invalid("company_slug must be lower-case letters, digits and single hyphens")
    round_name = _plain(row, "round_name", maximum=MAX_NAME) or None
    if round_name is not None and slug is None:
        raise _Invalid("round_name needs a company_slug")

    kind = normalise_kind(row.get("kind"))
    if kind is None:
        raise _Invalid("kind must be one of: " + ", ".join(QUESTION_KINDS))
    difficulty_value = row.get("difficulty")
    if difficulty_value is None:
        difficulty = "medium"
    elif isinstance(difficulty_value, str) and difficulty_value.strip().lower() in DIFFICULTIES:
        difficulty = difficulty_value.strip().lower()
    else:
        raise _Invalid("difficulty must be easy, medium or hard")

    try:
        options = clean_options(row.get("options"))
    except ValueError as exc:
        raise _Invalid(str(exc)) from None
    correct_index = _integer(row, "correct_index", low=0, high=MAX_OPTIONS - 1)
    problem = correct_index_problem(options, correct_index)
    if problem is not None:
        raise _Invalid(problem)

    verified = row.get("verified")
    if verified is not None and not isinstance(verified, bool):
        raise _Invalid("verified must be true or false")

    return {
        "company_slug": slug,
        "round_name": round_name,
        "topic": _plain(row, "topic", maximum=MAX_TOPIC, required=True),
        "kind": kind,
        "difficulty": difficulty,
        "year_reported": _integer(row, "year_reported", low=MIN_YEAR, high=MAX_YEAR),
        "source_url": source_url,
        "source_name": _plain(row, "source_name", maximum=MAX_SOURCE_NAME),
        "prompt": _plain(row, "prompt", maximum=MAX_PROMPT, required=True),
        "options": options,
        "correct_index": correct_index,
        "answer": _text(row, "answer", maximum=MAX_ANSWER),
        "working": _text(row, "working", maximum=MAX_ANSWER),
        "verified": bool(verified),
    }


# --- documents ----------------------------------------------------------------


def _check_companies(rows: list[Any], file: str, into: Checked, seen: dict[str, str]) -> None:
    for index, row in enumerate(rows, start=1):
        try:
            company = _company(row)
            if company["slug"] in seen:
                raise _Invalid(f"the slug is already used by a company in {seen[company['slug']]}")
        except _Invalid as exc:
            into.problems.append(Problem(file, "company", index, str(exc)))
            continue
        seen[company["slug"]] = file
        names: set[str] = set()
        for number, raw in enumerate(row.get("rounds") or [], start=1):
            try:
                found = _round(raw)
                if found["name"].lower() in names:
                    raise _Invalid("another round of this company has the same name")
            except _Invalid as exc:
                reason = f"company #{index}: {exc}"
                into.problems.append(Problem(file, "round", number, reason))
                continue
            names.add(found["name"].lower())
            if found["position"] is None:
                found["position"] = number
            company["rounds"].append(found)
        into.companies.append(company)


def _check_questions(rows: list[Any], file: str, into: Checked, seen: dict[str, str]) -> None:
    for index, row in enumerate(rows, start=1):
        try:
            question = _question(row)
            key = question_key(question["company_slug"], question["prompt"])
            if key in seen:
                raise _Invalid(f"the same question is already in the import ({seen[key]})")
        except _Invalid as exc:
            into.problems.append(Problem(file, "question", index, str(exc)))
            continue
        seen[key] = f"{file} question #{index}"
        into.questions.append(question)


def check_documents(documents: list[tuple[str, Any]]) -> Checked:
    """Check several files and merge the rows that pass.

    `documents` is a list of (file name, decoded JSON). A company slug or a
    question that appears twice across the files is reported on its second
    appearance. More than 200 companies or 5000 questions in all is a
    problem of the whole import: the database takes no more in one call.
    """
    checked = Checked()
    slugs: dict[str, str] = {}
    keys: dict[str, str] = {}
    for file, document in documents:
        if not isinstance(document, dict):
            checked.problems.append(Problem(file, "file", None, "the file must be a JSON object"))
            continue
        if _has_nul(document):
            checked.problems.append(
                Problem(file, "file", None, "text must not contain the NUL character")
            )
            continue
        extra = sorted(
            str(k)[:40] for k in document if k not in ("company", "companies", "questions")
        )
        if extra:
            checked.problems.append(
                Problem(file, "file", None, "unknown field: " + ", ".join(extra[:5]))
            )
            continue
        if "company" in document and "companies" in document:
            checked.problems.append(
                Problem(file, "file", None, "give either company or companies, not both")
            )
            continue
        companies = document.get("companies")
        if "company" in document:
            companies = [document["company"]]
        companies = [] if companies is None else companies
        questions = document.get("questions")
        questions = [] if questions is None else questions
        if not isinstance(companies, list) or not isinstance(questions, list):
            checked.problems.append(
                Problem(file, "file", None, "companies and questions must be lists")
            )
            continue
        _check_companies(companies, file, checked, slugs)
        _check_questions(questions, file, checked, keys)

    if len(checked.companies) > MAX_COMPANIES or len(checked.questions) > MAX_QUESTIONS:
        checked.problems.append(
            Problem(
                "all files",
                "file",
                None,
                f"at most {MAX_COMPANIES} companies and {MAX_QUESTIONS} questions per import",
            )
        )
    return checked


def check_document(file: str, document: Any) -> Checked:
    """Check one file."""
    return check_documents([(file, document)])


def count_rows(document: Any) -> tuple[int, int, int]:
    """Companies, rounds and questions found in a file, before any checking."""
    if not isinstance(document, dict):
        return 0, 0, 0
    companies = document.get("companies")
    if "company" in document:
        companies = [document["company"]]
    companies = companies if isinstance(companies, list) else []
    rounds = sum(
        len(c["rounds"])
        for c in companies
        if isinstance(c, dict) and isinstance(c.get("rounds"), list)
    )
    questions = document.get("questions")
    return len(companies), rounds, len(questions) if isinstance(questions, list) else 0
