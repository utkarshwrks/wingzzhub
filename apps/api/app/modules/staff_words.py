"""Staff: the word bank.

Words are added one by one or by bulk paste. A word is unique ignoring case;
a duplicate is reported and the word already in the bank is left exactly as
it was. Students never read this table: a word reaches them through the
weekly vocabulary of a published board or a game round.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, Literal, get_args
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Query, Response
from pydantic import Field

from app.auth.context import AdminDep, Ctx, StaffDep
from app.core.content import Level, SingleLine, like_pattern, plain_text
from app.core.errors import AppError, ErrorDetail, conflict, error_responses, not_found
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel

router = APIRouter(prefix="/staff/words", tags=["staff: word bank"])

PartOfSpeech = Literal["noun", "verb", "adjective", "adverb", "phrase", "idiom", "other"]
PARTS_OF_SPEECH: tuple[str, ...] = get_args(PartOfSpeech)
LEVELS: tuple[str, ...] = get_args(Level)

Word = Annotated[str, Field(min_length=1, max_length=60), SingleLine]
Meaning = Annotated[str, Field(min_length=1, max_length=300), SingleLine]
Example = Annotated[str, Field(min_length=1, max_length=400), SingleLine]

MAX_PASTE_CHARS = 200_000
MAX_PASTE_WORDS = 500
MAX_PASTE_LINE = 1_000

# What a trainer is likely to type, mapped to the stored value.
_POS_ALIASES = {
    "n": "noun",
    "v": "verb",
    "adj": "adjective",
    "adv": "adverb",
    "phr": "phrase",
    "phrasal verb": "phrase",
}
_LEVEL_ALIASES = {
    "beginner": "basic",
    "easy": "basic",
    "medium": "intermediate",
    "hard": "advanced",
}


@dataclass(frozen=True)
class ParsedWord:
    word: str
    part_of_speech: str
    meaning: str
    example: str
    level: str


@dataclass(frozen=True)
class PasteError:
    line: int
    message: str


def parse_word_paste(  # noqa: PLR0912
    raw: str,
) -> tuple[list[ParsedWord], list[PasteError]]:
    """One word per line: `word | part of speech | meaning | example | level`.

    Blank lines and lines starting with `#` are skipped. Pure and linear in
    the length of the text: each line is split once on `|`.
    """
    words: list[ParsedWord] = []
    errors: list[PasteError] = []
    for number, raw_line in enumerate(raw.splitlines(), start=1):
        if len(errors) >= 50:
            break
        row = raw_line.strip()
        if not row or row.startswith("#"):
            continue
        if len(raw_line) > MAX_PASTE_LINE:
            errors.append(PasteError(number, "this line is too long"))
            continue
        parts = [p.strip() for p in row.split("|")]
        if len(parts) != 5:
            errors.append(
                PasteError(
                    number,
                    "expected 5 parts separated by | : "
                    "word | part of speech | meaning | example | level",
                )
            )
            continue
        word, pos, meaning, example, level = parts
        pos = _POS_ALIASES.get(pos.lower(), pos.lower())
        level = _LEVEL_ALIASES.get(level.lower(), level.lower())
        problem: str | None = None
        if not 1 <= len(word) <= 60:
            problem = "the word must be 1 to 60 characters"
        elif pos not in PARTS_OF_SPEECH:
            problem = "the part of speech must be one of: " + ", ".join(PARTS_OF_SPEECH)
        elif not 1 <= len(meaning) <= 300:
            problem = "the meaning must be 1 to 300 characters"
        elif not 1 <= len(example) <= 400:
            problem = "the example must be 1 to 400 characters"
        elif level not in LEVELS:
            problem = "the level must be basic, intermediate or advanced"
        else:
            try:
                for value in (word, meaning, example):
                    plain_text(value)
            except ValueError:
                problem = "the line contains a character that is not allowed"
        if problem:
            errors.append(PasteError(number, problem))
            continue
        words.append(ParsedWord(word, pos, meaning, example, level))
        if len(words) > MAX_PASTE_WORDS:
            errors.append(
                PasteError(number, f"at most {MAX_PASTE_WORDS} words can be pasted at once")
            )
            break
    if not words and not errors:
        errors.append(PasteError(1, "nothing to add: paste at least one line"))
    return words, errors


class CreateWord(RequestModel):
    word: Word
    part_of_speech: PartOfSpeech
    meaning: Meaning
    example: Example
    level: Level = "basic"
    is_published: bool = False


class UpdateWord(RequestModel):
    """Only the fields that are sent change."""

    word: Word | None = None
    part_of_speech: PartOfSpeech | None = None
    meaning: Meaning | None = None
    example: Example | None = None
    level: Level | None = None
    is_published: bool | None = None


class PasteWords(RequestModel):
    text: str = Field(min_length=1, max_length=MAX_PASTE_CHARS)
    # true: check only, add nothing
    dry_run: bool = False
    is_published: bool = False


class StaffWord(ResponseModel):
    id: UUID
    word: str
    part_of_speech: PartOfSpeech
    meaning: str
    example: str
    level: Level
    is_published: bool
    # false when the example does not contain the word, so Fill the Blank skips it
    usable_in_fill_blank: bool
    # how many notice boards the word is on
    board_count: int
    created_at: datetime
    updated_at: datetime


class StaffWordPage(ResponseModel):
    items: list[StaffWord]
    page: PageMeta
    published_total: int


class PasteWordsResult(ResponseModel):
    dry_run: bool
    # lines that parsed
    parsed: int
    added: int
    # words already in the bank, or repeated in the paste: left untouched
    duplicates: list[str]


_SELECT = """
    select w.id, w.word, w.part_of_speech, w.meaning, w.example, w.level, w.is_published,
           position(lower(w.word) in lower(w.example)) > 0 as usable_in_fill_blank,
           (select count(*) from app.notice_board_words x where x.word_id = w.id) as board_count,
           w.created_at, w.updated_at
    from app.words w
"""


def _duplicate() -> AppError:
    return conflict("word_exists", "This word is already in the bank.")


async def _one(ctx: Ctx, word_id: UUID) -> StaffWord:
    row = await ctx.db.fetchrow(_SELECT + " where w.id = $1", word_id)
    if row is None:
        raise not_found("Word not found.")
    return StaffWord(**dict(row))


@router.get(
    "",
    response_model=StaffWordPage,
    responses=error_responses(401, 403, 422),
    summary="The word bank, drafts included, in alphabetical order",
)
async def staff_list_words(
    ctx: StaffDep,
    q: Annotated[str | None, Query(max_length=60)] = None,
    level: Annotated[Level | None, Query()] = None,
    published: Annotated[bool | None, Query()] = None,
    limit: LimitParam = 50,
    offset: OffsetParam = 0,
) -> StaffWordPage:
    where = """
        where ($1::text is null or w.word ilike $1 or w.meaning ilike $1)
          and ($2::app.level is null or w.level = $2::app.level)
          and ($3::boolean is null or w.is_published = $3)
    """
    args = (like_pattern(q), level, published)
    rows = await ctx.db.fetch(
        _SELECT + where + " order by lower(w.word), w.id limit $4 offset $5",
        *args,
        limit,
        offset,
    )
    head = await ctx.db.fetchrow(
        "select (select count(*) from app.words w "  # noqa: S608
        + where
        + ") as total, (select count(*) from app.words where is_published) as published_total",
        *args,
    )
    assert head is not None
    return StaffWordPage(
        items=[StaffWord(**dict(r)) for r in rows],
        page=PageMeta(total=head["total"], limit=limit, offset=offset),
        published_total=head["published_total"],
    )


@router.post(
    "",
    response_model=StaffWord,
    status_code=201,
    responses=error_responses(401, 403, 409, 422),
    summary="Add one word",
)
async def staff_create_word(body: CreateWord, ctx: StaffDep) -> StaffWord:
    """409 `word_exists` when the word is already in the bank, ignoring case."""
    word_id: UUID | None = await ctx.db.fetchval(
        """
        insert into app.words
          (word, part_of_speech, meaning, example, level, is_published, created_by)
        values ($1, $2, $3, $4, $5::app.level, $6, $7)
        on conflict (lower(word)) do nothing
        returning id
        """,
        body.word,
        body.part_of_speech,
        body.meaning,
        body.example,
        body.level,
        body.is_published,
        ctx.principal.user_id,
    )
    if word_id is None:
        raise _duplicate()
    await ctx.audit(
        "word.created",
        entity_type="word",
        entity_id=word_id,
        details={"is_published": body.is_published},
    )
    return await _one(ctx, word_id)


@router.post(
    "/paste",
    response_model=PasteWordsResult,
    responses=error_responses(401, 403, 422),
    summary="Add many words from pasted lines",
)
async def staff_paste_words(body: PasteWords, ctx: StaffDep) -> PasteWordsResult:
    """One word per line: `word | part of speech | meaning | example | level`.

    All or nothing: 422 `word_paste_invalid` with one `details` entry per bad
    line (the `field` is `line N`). A word already in the bank, or repeated in
    the paste, is not an error: it is listed in `duplicates` and nothing about
    the existing word changes. With `dry_run` nothing is added and
    `duplicates` lists what would be skipped.
    """
    words, errors = await asyncio.to_thread(parse_word_paste, body.text)
    if errors:
        raise AppError(
            422,
            "word_paste_invalid",
            f"{len(errors)} problem{'s' if len(errors) != 1 else ''} found in the pasted text. "
            "Nothing was added.",
            details=[ErrorDetail(field=f"line {e.line}", message=e.message) for e in errors],
        )
    if body.dry_run:
        existing = await ctx.db.fetch(
            "select lower(word) as word from app.words where lower(word) = any ($1::text[])",
            [w.word.lower() for w in words],
        )
        seen = {r["word"] for r in existing}
        duplicates: list[str] = []
        for parsed in words:
            if parsed.word.lower() in seen:
                duplicates.append(parsed.word)
            seen.add(parsed.word.lower())
        return PasteWordsResult(dry_run=True, parsed=len(words), added=0, duplicates=duplicates)
    result = await ctx.db.fetchval(
        "select app.add_words($1::jsonb, $2)",
        [
            {
                "word": w.word,
                "part_of_speech": w.part_of_speech,
                "meaning": w.meaning,
                "example": w.example,
                "level": w.level,
            }
            for w in words
        ],
        body.is_published,
    )
    await ctx.audit(
        "word.pasted",
        details={
            "added": result["added"],
            "duplicates": len(result["duplicates"]),
            "is_published": body.is_published,
        },
    )
    return PasteWordsResult(
        dry_run=False,
        parsed=len(words),
        added=result["added"],
        duplicates=result["duplicates"],
    )


@router.patch(
    "/{word_id}",
    response_model=StaffWord,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Edit, publish or hide a word",
)
async def staff_update_word(word_id: UUID, body: UpdateWord, ctx: StaffDep) -> StaffWord:
    try:
        updated = await ctx.db.execute(
            """
            update app.words
            set word = coalesce($2, word),
                part_of_speech = coalesce($3, part_of_speech),
                meaning = coalesce($4, meaning),
                example = coalesce($5, example),
                level = coalesce($6::app.level, level),
                is_published = coalesce($7, is_published)
            where id = $1
            """,
            word_id,
            body.word,
            body.part_of_speech,
            body.meaning,
            body.example,
            body.level,
            body.is_published,
        )
    except asyncpg.UniqueViolationError as exc:
        raise _duplicate() from exc
    if updated != "UPDATE 1":
        raise not_found("Word not found.")
    await ctx.audit(
        "word.updated",
        entity_type="word",
        entity_id=word_id,
        details={"fields": sorted(body.model_fields_set)},
    )
    return await _one(ctx, word_id)


@router.delete(
    "/{word_id}",
    status_code=204,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Delete a word (admins only)",
)
async def admin_delete_word(word_id: UUID, ctx: AdminDep) -> Response:
    """409 `word_in_use` while the word is on a notice board."""
    try:
        deleted = await ctx.db.fetchval("delete from app.words where id = $1 returning id", word_id)
    except asyncpg.ForeignKeyViolationError as exc:
        raise conflict(
            "word_in_use",
            "This word is on a notice board. Take it off the board, or unpublish it instead.",
        ) from exc
    if deleted is None:
        raise not_found("Word not found.")
    await ctx.audit("word.deleted", entity_type="word", entity_id=word_id)
    return Response(status_code=204)
