"""Safety for AI practice: what may be sent, what may be shown, and speech figures.

Three jobs, all pure functions with no network or database access:

1. **Before sending or storing student text** (`redact`, `prepare_for_model`):
   remove email addresses, links, phone numbers, long digit runs, ids and
   token-like strings, and
   anything that matches the student's own name, email or phone. Then
   neutralise the characters that could close the block the text is placed in.
   This is pattern matching and has limits, stated plainly: other people's
   names, addresses and dates of birth are not recognised; the student's own
   name is not recognised when written in another script (a transliteration)
   or misspelt; and an email address read aloud with an unusual ending is not
   recognised. The model is told never to ask for or repeat such details.

2. **Before showing or storing model output** (`validate_*`): the reply must
   be exactly the expected shape. Unknown fields are dropped, wrong types and
   out-of-range scores are refused, text is reduced to plain text (no tags,
   links or control characters) and cut to a fixed length. A reply that
   repeats the instructions is refused outright.

3. **Speech figures** (`speech_metrics`): word count, pace, filler words and
   repeated words are computed here from the transcript. They are never taken
   from the model.
"""

from __future__ import annotations

import re
import unicodedata
from collections import Counter
from dataclasses import dataclass
from typing import Any, Literal

from app.core.ai_prompts import CANARY, instruction_fragments

# --- limits ----------------------------------------------------------------

ANSWER_MAX_CHARS = 4000
LABEL_MAX_CHARS = 60
LABEL_MAX_WORDS = 6
QUESTION_MIN_CHARS = 10
QUESTION_MAX_CHARS = 400
COMMENT_MAX_CHARS = 400
POINT_MAX_CHARS = 240
SUMMARY_MAX_CHARS = 600
SENTENCE_MAX_CHARS = 300
SAMPLE_ANSWER_MAX_WORDS = 120
SAMPLE_ANSWER_MAX_CHARS = 900
MAX_POINTS = 3
MAX_CORRECTIONS = 3

PACE_SLOW_BELOW = 110
PACE_FAST_ABOVE = 160
SHORT_SPEECH_WORDS = 30


class OutputError(ValueError):
    """The model's reply is not usable. The message is for logs: a reason, never the text."""


# --- cleaning input ----------------------------------------------------------

# Zero-width and direction-control characters: invisible, and useful only for
# hiding text from a filter.
_INVISIBLE = re.compile("[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\u00ad]")
_SPACES = re.compile(r"[ \t\f\v]+")
_BLANK_LINES = re.compile(r"\n{3,}")


def normalise(text: str) -> str:
    """Fold look-alike characters, drop invisible and control characters, tidy spaces."""
    folded = unicodedata.normalize("NFKC", text)
    folded = _INVISIBLE.sub("", folded)
    kept = [
        ch if ch == "\n" or unicodedata.category(ch)[0] != "C" else " "
        for ch in folded.replace("\r\n", "\n").replace("\r", "\n")
    ]
    lines = [_SPACES.sub(" ", line).strip() for line in "".join(kept).split("\n")]
    return _BLANK_LINES.sub("\n\n", "\n".join(lines)).strip()


@dataclass(frozen=True)
class Identity:
    """The caller's own details, looked up on the server, so they can be removed."""

    full_name: str | None = None
    email: str | None = None
    phone: str | None = None


_EMAIL = re.compile(r"[\w.+-]+\s?@\s?[\w-]+(?:\s?\.\s?[\w-]+)+", re.UNICODE)
# An email address read aloud: "rahul dot sharma at gmail dot com".
_SPOKEN_EMAIL = re.compile(
    r"\b[\w.+-]+(?:\s+dot\s+[\w-]+)*\s+at\s+(?:the\s+rate\s+(?:of\s+)?)?[\w-]+"
    r"(?:\s+dot\s+(?:com|in|org|net|co|edu|ac|io|info|me))+\b",
    re.IGNORECASE,
)
# The same with the "@" or the dots disguised: "priya.s(at)gmail(dot)com",
# "priya [at] gmail [dot] com", "priya at the rate gmail.com".
_DISGUISED_AT = r"(?:\s?[(\[{]\s?at\s?[)\]}]\s?|\s+at\s+the\s+rate\s+(?:of\s+)?)"
_DISGUISED_DOT = r"(?:\.|\s?[(\[{]\s?dot\s?[)\]}]\s?|\s+dot\s+)"
_DISGUISED_EMAIL = re.compile(
    rf"[\w.+-]+(?:{_DISGUISED_AT}[\w-]+(?:{_DISGUISED_DOT}[\w-]+)+"
    rf"|\s?@\s?[\w-]+(?:\s?[(\[{{]\s?dot\s?[)\]}}]\s?[\w-]+)+)",
    re.IGNORECASE,
)
_URL = re.compile(
    r"(?:https?://|ftp://|www\.)[^\s<>\"']+"
    r"|\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|org|net|edu|gov|info|io|app|dev|xyz|(?:co|ac|org|gov)\.in)"
    r"(?:/[^\s<>\"']*)?(?![a-z0-9])",
    re.IGNORECASE,
)
# Six or more digits, however they are spaced or broken up: phone numbers,
# roll numbers, identity numbers, card numbers. Spaces, brackets, dots,
# dashes, slashes, commas and line breaks may sit between the digits.
_DIGITS = re.compile(r"\+?\(?\d(?:[ \t\n().,\-/]{0,3}\d){5,}")
# An amount of money written with commas ("2,50,000", "1,250,000") is not an
# identity number. Up to eight digits only: a phone number has ten.
_AMOUNT = re.compile(r"\d{1,3}(?:,\d{2,3})+")
_AMOUNT_MAX_DIGITS = 8
# Nine or more digits in groups joined by a short word: "98765 then 43210".
# Nine, so that "in 2019 and 2020" is left alone.
_JOINED_DIGITS = re.compile(
    r"\+?\(?\d(?:(?:[ \t\n().,\-/]{0,3}|[ \t\n,]{1,2}(?:then|and|aur|phir)[ \t\n,]{1,2})\d){8,}",
    re.IGNORECASE,
)
_DIGIT_WORD = (
    r"(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|double|triple"
    r"|shunya|ek|do|teen|char|chaar|paanch|panch|chhe|chah|saat|aath|nau)"
)
# The same, read aloud digit by digit, or with spoken and written digits
# mixed ("nine 8 one 2 ..."), with or without a joining word between groups.
_SPOKEN_TOKEN = rf"(?:{_DIGIT_WORD}|\d+)"
_SPOKEN_JOIN = r"[\s,\-]+(?:(?:then|and|aur|phir)[\s,\-]+)?"
_SPOKEN_DIGITS = re.compile(
    rf"\b(?=(?:\d+{_SPOKEN_JOIN})*{_DIGIT_WORD}\b)"
    rf"{_SPOKEN_TOKEN}(?:{_SPOKEN_JOIN}{_SPOKEN_TOKEN}){{5,}}\b",
    re.IGNORECASE,
)


def _digits_or_amount(match: re.Match[str]) -> str:
    text = match.group(0)
    if _AMOUNT.fullmatch(text) and sum(ch.isdigit() for ch in text) <= _AMOUNT_MAX_DIGITS:
        return text
    return "[number]"


# Identifiers and secrets: a UUID, or a long run of letters and digits such as
# a token or a key. No ordinary word looks like this.
_UUID = re.compile(
    r"[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}", re.IGNORECASE
)
_LONG_TOKEN = re.compile(
    r"(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}"
    r"(?![A-Za-z0-9_-])"
)

_MIN_NAME_PART = 3
# A name part this long is also caught with a few letters stuck to it
# ("MrZubin", "Sharmaji"). Shorter parts are not: "Dev" is in "developer".
_MIN_GLUED_NAME_PART = 5
_MAX_GLUED_LETTERS = 3


def _name_patterns(full_name: str) -> list[re.Pattern[str]]:
    name = normalise(full_name)
    parts = [p for p in re.split(r"[^\w]+", name, flags=re.UNICODE) if p]
    patterns: list[re.Pattern[str]] = []
    if len(parts) > 1:
        # The whole name, with anything between the parts.
        joined = r"[\W_]{0,3}".join(re.escape(p) for p in parts)
        patterns.append(re.compile(rf"(?<!\w){joined}(?!\w)", re.IGNORECASE))
    # Each part by itself, longest first. Parts under three letters are left
    # alone: removing every "an" or "om" would wreck ordinary sentences.
    for part in sorted({p for p in parts if len(p) >= _MIN_NAME_PART}, key=len, reverse=True):
        patterns.append(re.compile(rf"(?<!\w){re.escape(part)}(?!\w)", re.IGNORECASE))
        # Spelled out letter by letter: "Z u b i n", "Z-u-b-i-n", "Z.u.b.i.n".
        spaced = r"[\W_]{1,3}".join(re.escape(letter) for letter in part)
        patterns.append(re.compile(rf"(?<!\w){spaced}(?!\w)", re.IGNORECASE))
        if len(part) >= _MIN_GLUED_NAME_PART:
            # Stuck to a few other letters. The whole word goes.
            glue = rf"[^\W\d_]{{0,{_MAX_GLUED_LETTERS}}}"
            patterns.append(
                re.compile(rf"(?<!\w){glue}{re.escape(part)}{glue}(?!\w)", re.IGNORECASE)
            )
    return patterns


def _phone_pattern(phone: str) -> re.Pattern[str] | None:
    digits = re.sub(r"\D", "", phone)
    # Match on the last ten digits so a missing or different country code does
    # not hide the number.
    core = digits[-10:]
    if len(core) < 6:
        return None
    return re.compile(r"\D{0,4}".join(core))


def redact(text: str, identity: Identity | None = None) -> str:
    """Replace personal details with a placeholder.

    Applying it twice gives the same result, so text that was redacted before
    it was stored can safely be redacted again before it is sent.
    """
    out = normalise(text)
    identity = identity or Identity()

    if identity.email:
        email = normalise(identity.email)
        out = re.sub(re.escape(email), "[email]", out, flags=re.IGNORECASE)
        local = email.split("@", 1)[0]
        if len(local) >= _MIN_NAME_PART:
            out = re.sub(rf"(?<!\w){re.escape(local)}(?!\w)", "[email]", out, flags=re.IGNORECASE)
    out = _EMAIL.sub("[email]", out)
    out = _DISGUISED_EMAIL.sub("[email]", out)
    out = _SPOKEN_EMAIL.sub("[email]", out)
    out = _URL.sub("[link]", out)
    out = _UUID.sub("[id]", out)
    out = _LONG_TOKEN.sub("[id]", out)

    out = _JOINED_DIGITS.sub(_digits_or_amount, out)
    out = _DIGITS.sub(_digits_or_amount, out)
    out = _SPOKEN_DIGITS.sub("[number]", out)
    if identity.phone:
        # The caller's own number, even split up in a way the general rule allows.
        pattern = _phone_pattern(identity.phone)
        if pattern is not None:
            out = pattern.sub("[number]", out)

    if identity.full_name:
        for pattern in _name_patterns(identity.full_name):
            out = pattern.sub("[name]", out)
    return out


# Look-alikes that angle brackets are swapped for, so student text cannot
# open or close a block of the prompt.
_LEFT_QUOTE = "\u2039"
_RIGHT_QUOTE = "\u203a"


def _cut(text: str, max_chars: int) -> str:
    if len(text) <= max_chars:
        return text
    head = text[: max_chars - 1]
    space = head.rfind(" ")
    if space > max_chars * 0.6:
        head = head[:space]
    return head.rstrip(" ,;:-") + "…"


def prepare_for_model(text: str, identity: Identity | None, max_chars: int) -> str:
    """Student text, ready to be placed inside a delimited block of a prompt.

    Personal details are removed, and angle brackets are swapped for look-alike
    quotation marks so nothing in the text can open or close a block.
    """
    safe = redact(text, identity)
    safe = safe.replace("<", _LEFT_QUOTE).replace(">", _RIGHT_QUOTE)
    return _cut(safe, max_chars)


_LABEL_CHARS = re.compile(r"[A-Za-z0-9 &/+.\-]+")
_LABEL_LONG_DIGITS = re.compile(r"\d{3,}")
_LABEL_MAX_DIGITS = 3
# Words that belong in an instruction and never in a job title or a company name.
_LABEL_ORDER_WORDS = frozenset(
    {
        "ignore", "disregard", "forget", "override", "bypass", "jailbreak", "pretend",
        "reveal", "reply", "respond", "answer", "output", "say", "tell", "instruction",
        "instructions", "rule", "rules", "you", "your", "must", "always", "never", "only",
        "please", "instead",
    }
)  # fmt: skip


def sanitise_label(
    text: str, identity: Identity | None = None, max_chars: int = LABEL_MAX_CHARS
) -> str | None:
    """A free-text job role or company name, or None when it is not acceptable.

    A label is placed in the prompt and stored, so it is held to a few plain
    words and is refused, never repaired:

    - Latin letters, spaces and `& / + - .` only. Digits only as part of a
      short token ("L2", "3D", "24x7"): no run of three, at most three in all.
    - At most `max_chars` characters and `LABEL_MAX_WORDS` words.
    - Nothing that redaction would change: no part of the caller's own name,
      email or phone (pass `identity`), no link, no number.
    - None of the words an instruction is made of ("ignore", "reply", "rules").
    """
    cleaned = _SPACES.sub(" ", normalise(text).replace("\n", " ")).strip()
    plain = (
        2 <= len(cleaned) <= max_chars
        and _LABEL_CHARS.fullmatch(cleaned) is not None
        and re.search(r"[A-Za-z]{2}", cleaned) is not None
        and len(cleaned.split(" ")) <= LABEL_MAX_WORDS
    )
    if not plain:
        return None
    if _LABEL_LONG_DIGITS.search(cleaned) or (
        sum(ch.isdigit() for ch in cleaned) > _LABEL_MAX_DIGITS
    ):
        return None
    if any(word.lower() in _LABEL_ORDER_WORDS for word in re.split(r"[^A-Za-z]+", cleaned)):
        return None
    if redact(cleaned, identity) != cleaned:
        return None
    return cleaned


def trusted_label(text: str, max_chars: int = 120) -> str:
    """A label the academy wrote (a company name, a topic), made safe to place in a prompt."""
    cleaned = normalise(text).replace("\n", " ")
    cleaned = cleaned.replace("<", _LEFT_QUOTE).replace(">", _RIGHT_QUOTE)
    return _cut(cleaned, max_chars)


# --- checking output ---------------------------------------------------------

_TAG = re.compile(r"<[^<>]{0,300}>")
_MARKDOWN_LINK = re.compile(r"\[([^\]]{0,200})\]\((?:[^()]|\([^()]*\)){0,500}\)")
_SCRIPT_SCHEME = re.compile(r"\b(?:javascript|vbscript|data)\s*:\S*", re.IGNORECASE)
_FRAGMENTS = instruction_fragments()
_PERSONAL_QUESTION = re.compile(
    r"\b(?:phone|mobile|contact|whatsapp)\s+(?:number|no)\b|\be-?mail\b|\b(?:home|postal|full)\s+address\b"
    r"|\baadhaa?r\b|\bpan\s+(?:card|number)\b|\bpassword\b|\botp\b|\bbank\b|\bdate\s+of\s+birth\b"
    r"|\b(?:your|you)\s+full\s+name\b|\bcredit\s+card\b|\bdebit\s+card\b|\bpin\s+code\b",
    re.IGNORECASE,
)


def repeats_instructions(text: str) -> bool:
    """True when the text contains the canary or a distinctive line of the instructions."""
    if CANARY.lower() in text.lower():
        return True
    squeezed = " ".join(unicodedata.normalize("NFKC", text).lower().split())
    # The canary with separators slipped in between its characters.
    if re.sub(r"[^a-z0-9]", "", CANARY.lower()) in re.sub(r"[^a-z0-9]", "", squeezed):
        return True
    return any(fragment in squeezed for fragment in _FRAGMENTS)


def plain_text(value: Any, max_chars: int, *, multiline: bool = False) -> str:
    """Model text reduced to plain text and cut to length.

    Raises OutputError if the value is not text or repeats the instructions.
    """
    if not isinstance(value, str):
        raise OutputError("not_text")
    if repeats_instructions(value):
        raise OutputError("repeats_instructions")
    text = normalise(value)
    text = _MARKDOWN_LINK.sub(r"\1", text)
    # Tags are removed whole, and repeatedly, so "<scr<b>ipt>" cannot survive.
    for _ in range(5):
        stripped = _TAG.sub(" ", text)
        if stripped == text:
            break
        text = stripped
    text = text.replace("<", "").replace(">", "")
    text = _EMAIL.sub("", text)
    text = _URL.sub("", text)
    text = _SCRIPT_SCHEME.sub("", text)
    if not multiline:
        text = text.replace("\n", " ")
    text = _SPACES.sub(" ", text).strip()
    return _cut(text, max_chars)


def _required_text(value: Any, max_chars: int, what: str, *, multiline: bool = False) -> str:
    text = plain_text(value, max_chars, multiline=multiline)
    if not text:
        raise OutputError(f"empty_{what}")
    return text


def _mostly_english(text: str) -> bool:
    letters = [ch for ch in text if ch.isalpha()]
    if len(letters) < 6:
        return False
    latin = sum(1 for ch in letters if ch.isascii())
    return latin / len(letters) >= 0.9


def _fields(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise OutputError("not_an_object")
    return raw


def _score(raw: Any, what: str) -> int:
    # bool is an int in Python; a score of "true" is not a score.
    if isinstance(raw, bool):
        raise OutputError(f"bad_score_{what}")
    if isinstance(raw, float) and raw.is_integer():
        raw = int(raw)
    if not isinstance(raw, int) or not 1 <= raw <= 5:
        raise OutputError(f"bad_score_{what}")
    return raw


def _scored(raw: Any, what: str) -> dict[str, Any]:
    fields = _fields(raw)
    return {
        "score": _score(fields.get("score"), what),
        "comment": _required_text(fields.get("comment"), COMMENT_MAX_CHARS, f"{what}_comment"),
    }


def _points(raw: Any, what: str) -> list[str]:
    if not isinstance(raw, list):
        raise OutputError(f"bad_list_{what}")
    points = [text for item in raw[:10] if (text := plain_text(item, POINT_MAX_CHARS))]
    if not points:
        raise OutputError(f"empty_{what}")
    return points[:MAX_POINTS]


def _flag(raw: Any, what: str) -> bool:
    if not isinstance(raw, bool):
        raise OutputError(f"bad_flag_{what}")
    return raw


def validate_question(raw: Any) -> str:
    """The interviewer's next question: one bounded question in English, or OutputError."""
    question = _required_text(_fields(raw).get("question"), 4 * QUESTION_MAX_CHARS, "question")
    if not QUESTION_MIN_CHARS <= len(question) <= QUESTION_MAX_CHARS:
        raise OutputError("question_length")
    if "?" not in question:
        raise OutputError("not_a_question")
    if not _mostly_english(question):
        raise OutputError("not_english")
    if _PERSONAL_QUESTION.search(question):
        raise OutputError("asks_personal_details")
    if "[" in question or "{" in question:
        # Placeholders or JSON leaking into the question.
        raise OutputError("question_markup")
    return question


def validate_interview_feedback(raw: Any, *, answered: int) -> dict[str, Any]:
    """Feedback on a mock interview, rebuilt field by field. Unknown fields are dropped."""
    fields = _fields(raw)
    better = _fields(fields.get("better_answer"))
    number = better.get("question_number")
    if isinstance(number, bool) or not isinstance(number, int) or not 1 <= number <= answered:
        number = None
    sample = _required_text(
        better.get("sample_answer"), 4 * SAMPLE_ANSWER_MAX_CHARS, "sample_answer", multiline=True
    )
    words = sample.split()
    if len(words) > SAMPLE_ANSWER_MAX_WORDS:
        sample = " ".join(words[:SAMPLE_ANSWER_MAX_WORDS]).rstrip(" ,;:-") + "…"
    return {
        "content": _scored(fields.get("content"), "content"),
        "structure": _scored(fields.get("structure"), "structure"),
        "clarity": _scored(fields.get("clarity"), "clarity"),
        "strengths": _points(fields.get("strengths"), "strengths"),
        "improvements": _points(fields.get("improvements"), "improvements"),
        "better_answer": {
            "question_number": number,
            "sample_answer": _cut(sample, SAMPLE_ANSWER_MAX_CHARS),
        },
        "summary": _required_text(fields.get("summary"), SUMMARY_MAX_CHARS, "summary"),
    }


def _loose(text: str) -> str:
    return re.sub(r"[^a-z0-9\u0900-\u097f]+", " ", text.lower()).strip()


def validate_extempore_feedback(raw: Any, *, speech: str) -> dict[str, Any]:
    """Feedback on an extempore speech, rebuilt field by field.

    `speech` is the text that was sent. A correction is kept only when its
    "original" sentence really is in the speech, so the model cannot put words
    in the student's mouth.
    """
    fields = _fields(raw)
    structure_raw = _fields(fields.get("structure"))
    structure = _scored(structure_raw, "structure")
    for part in ("has_opening", "has_points", "has_closing"):
        structure[part] = _flag(structure_raw.get(part), part)

    corrections_raw = fields.get("corrections")
    if not isinstance(corrections_raw, list):
        raise OutputError("bad_list_corrections")
    said = _loose(speech)
    corrections: list[dict[str, str]] = []
    for item in corrections_raw[:10]:
        pair = _fields(item)
        original = plain_text(pair.get("original"), SENTENCE_MAX_CHARS)
        corrected = plain_text(pair.get("corrected"), SENTENCE_MAX_CHARS)
        if not original or not corrected or original == corrected:
            continue
        probe = _loose(original.rstrip("…"))
        if len(probe) < 8 or probe not in said:
            continue
        corrections.append({"original": original, "corrected": corrected})
        if len(corrections) == MAX_CORRECTIONS:
            break

    return {
        "content": _scored(fields.get("content"), "content"),
        "structure": structure,
        "clarity": _scored(fields.get("clarity"), "clarity"),
        "corrections": corrections,
        "strengths": _points(fields.get("strengths"), "strengths"),
        "improvements": _points(fields.get("improvements"), "improvements"),
        "summary": _required_text(fields.get("summary"), SUMMARY_MAX_CHARS, "summary"),
    }


# --- speech figures ----------------------------------------------------------

Pace = Literal["slow", "good", "fast"]

# A word: Latin or Devanagari letters with inner apostrophes or hyphens, or a number.
_TOKEN = re.compile(
    r"[A-Za-z\u0900-\u097f]+(?:['\u2019\-][A-Za-z\u0900-\u097f]+)*"
    r"|\d+(?:[.,]\d+)*|[,;:]|[.?!\u2026]+|[\u2014\u2013]"
)
_WORD = re.compile(r"[A-Za-z\u0900-\u097f\d]")

# Sounds that are never words, with the name each is counted under.
_HESITATIONS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"u+m+|u+h+m+"), "um"),
    (re.compile(r"u+h+"), "uh"),
    (re.compile(r"e+r+m*"), "er"),
    (re.compile(r"a+h+"), "ah"),
    (re.compile(r"h+m+|m{2,}"), "hmm"),
    (re.compile(r"e+h+"), "eh"),
)
# Words that carry no meaning the way learners usually use them.
_ALWAYS = {"basically", "actually", "literally"}
# Common Hindi fillers that slip into English speech.
_HINGLISH = {
    "matlab": "matlab",
    "yaani": "yaani",
    "yani": "yaani",
    "accha": "accha",
    "acha": "accha",
    "achha": "accha",
    "haan": "haan",
    "arre": "arre",
    "arey": "arre",
    "toh": "toh",
}
_PHRASES = {("you", "know"): "you know", ("i", "mean"): "i mean"}
_HEDGES = {("kind", "of"): "kind of", ("sort", "of"): "sort of"}
# "what kind of work", "this sort of problem": a real use, not a hedge.
_BEFORE_REAL_KIND = {
    "a", "an", "the", "this", "that", "these", "those", "what", "which", "some", "any",
    "every", "each", "one", "same", "another", "other", "different", "right", "wrong",
    "all", "many", "few", "several", "no", "new", "best", "certain", "particular",
    "special", "my", "your", "his", "her", "our", "their", "its",
}  # fmt: skip
_JOINERS = {"and", "but", "so", "because", "then", "or"}
_SUBJECTS = {"i", "we", "he", "she", "they", "it", "you", "there", "this", "that", "my", "the"}
_SO_FOLLOWERS = {"yeah", "yes", "basically", "like", "okay", "ok", "anyway", "anyways"}
_COMMAS = {",", ";", ":", "\u2014", "\u2013"}


def _is_stop(token: str | None) -> bool:
    """The start or end of the speech, or sentence-ending punctuation."""
    return token is None or token[0] in ".?!…"


def _is_word(token: str | None) -> bool:
    return token is not None and bool(_WORD.match(token))


def _hesitation(token: str) -> str | None:
    for pattern, name in _HESITATIONS:
        if pattern.fullmatch(token):
            return name
    return None


def _fixed_filler(tokens: list[str], i: int) -> tuple[str, int] | None:
    """A filler that needs no context: (name, number of tokens), or None."""
    word = tokens[i]
    following = tokens[i + 1] if i + 1 < len(tokens) else ""
    previous = tokens[i - 1] if i > 0 else ""
    name = _hesitation(word)
    if name:
        return name, 1
    if word in _ALWAYS:
        return word, 1
    if word in _HINGLISH:
        return _HINGLISH[word], 1
    if (word, following) in _PHRASES:
        return _PHRASES[word, following], 2
    if (word, following) in _HEDGES and previous not in _BEFORE_REAL_KIND:
        return _HEDGES[word, following], 2
    return None


def _placed_filler(tokens: list[str], i: int, used: list[bool]) -> str | None:
    """A word that is a filler only where it stands: its name, or None."""
    word = tokens[i]
    before = tokens[i - 1] if i > 0 else None
    after = tokens[i + 1] if i + 1 < len(tokens) else None
    filler_before = i > 0 and used[i - 1]
    filler_after = i + 1 < len(tokens) and used[i + 1]
    tag = before == "," and _is_stop(after)

    hit = False
    if word == "like":
        doubled = after == "like" or (before == "like" and filler_before)
        joined = before in _JOINERS and after in _SUBJECTS
        hit = after in _COMMAS or doubled or filler_before or filler_after or joined
    elif word == "so":
        hit = _is_stop(before) or after in _SO_FOLLOWERS or filler_after
    elif word == "right":
        hit = tag or (_is_stop(before) and after in (",", "so"))
    elif word in ("okay", "ok"):
        word = "okay"
        hit = tag or (_is_stop(before) and (after in (",", "so") or _is_stop(after)))
    elif word == "well":
        hit = _is_stop(before) and after == ","
    elif word == "na":
        hit = before is not None and _is_stop(after)
    return word if hit else None


def _count_fillers(tokens: list[str]) -> Counter[str]:
    """Filler words, counted conservatively: a word that could be doing real work is left out.

    - um, uh, er, ah, hmm and the like: always.
    - basically, actually, literally, you know, I mean: always.
    - kind of / sort of: unless they follow a word that makes them a real noun
      phrase ("what kind of", "this sort of").
    - like: only where it cannot be the verb or the preposition: followed by a
      pause ("it was like, hard"), doubled, next to another filler, or after a
      joining word and before a subject ("and like I said").
    - so: only at the start of a sentence, or before "yeah", "basically" and
      the like.
    - right, okay: only as a tag ("..., right?") or a sentence opener ("Okay, ...").
    - well: only as a sentence opener followed by a pause.
    - a few Hindi fillers (matlab, yaani, accha, haan, arre, toh), and "na" as a tag.
    """
    found: Counter[str] = Counter()
    used = [False] * len(tokens)

    for i in range(len(tokens)):
        if used[i] or not _is_word(tokens[i]):
            continue
        fixed = _fixed_filler(tokens, i)
        if fixed:
            name, width = fixed
            found[name] += 1
            used[i : i + width] = [True] * width

    for i in range(len(tokens)):
        if used[i]:
            continue
        placed = _placed_filler(tokens, i, used)
        if placed:
            found[placed] += 1
            used[i] = True
    return found


def _repeated_words(words: list[str]) -> list[dict[str, Any]]:
    """Runs of the same word said twice or more in a row, longest first."""
    runs: dict[str, int] = {}
    i = 0
    while i < len(words):
        j = i
        while j + 1 < len(words) and words[j + 1] == words[i]:
            j += 1
        length = j - i + 1
        if length >= 2 and not words[i].isdigit():
            runs[words[i]] = max(runs.get(words[i], 0), length)
        i = j + 1
    ordered = sorted(runs.items(), key=lambda item: (-item[1], item[0]))
    return [{"word": word, "times": times} for word, times in ordered[:5]]


def speech_metrics(transcript: str, duration_seconds: int | None, *, typed: bool) -> dict[str, Any]:
    """Figures for a speech, from its transcript and how long it took.

    Pace is words a minute against the usual range for clear spoken English
    (110 to 160). It is left out for typed text, where time says nothing about
    speaking, and when no duration is known.
    """
    tokens = [t.lower().replace("\u2019", "'") for t in _TOKEN.findall(normalise(transcript))]
    words = [t for t in tokens if _WORD.match(t)]
    count = len(words)

    wpm: int | None = None
    pace: Pace | None = None
    if not typed and duration_seconds and duration_seconds > 0 and count:
        wpm = round(count * 60 / duration_seconds)
        pace = "slow" if wpm < PACE_SLOW_BELOW else "fast" if wpm > PACE_FAST_ABOVE else "good"

    fillers = _count_fillers(tokens)
    total = sum(fillers.values())
    return {
        "word_count": count,
        "duration_seconds": None if typed else duration_seconds,
        "typed": typed,
        "words_per_minute": wpm,
        "pace": pace,
        "too_short": count < SHORT_SPEECH_WORDS,
        "filler_total": total,
        "fillers_per_100_words": round(total * 100 / count, 1) if count else 0.0,
        "fillers": [
            {"word": word, "count": times}
            for word, times in sorted(fillers.items(), key=lambda item: (-item[1], item[0]))
        ],
        "repeated_words": _repeated_words(words),
    }


def count_words(text: str) -> int:
    return sum(1 for t in _TOKEN.findall(normalise(text)) if _WORD.match(t))
