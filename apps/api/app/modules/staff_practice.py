"""Staff: practice sets (reading comprehension and parajumbles).

Questions are written only by `app.save_practice_questions`, which also
shuffles the display order of a parajumble. Keys and explanations live in
`app.practice_answer_keys`; the routes here are the only ones that return
them outside a submitted attempt.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Query, Response
from pydantic import Field, model_validator

from app.auth.context import AdminDep, Ctx, StaffDep
from app.core.content import Level, PlainText, SingleLine, like_pattern, plain_text
from app.core.errors import AppError, ErrorDetail, conflict, error_responses, not_found
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel

router = APIRouter(prefix="/staff/practice-sets", tags=["staff: practice sets"])

PracticeKind = Literal["rc", "parajumble"]
PracticeTrack = Literal["general", "cat"]

Title = Annotated[str, Field(min_length=1, max_length=200), SingleLine]
Passage = Annotated[str, Field(min_length=1, max_length=8000), PlainText]
SourceCredit = Annotated[str, Field(min_length=1, max_length=200), SingleLine]
Prompt = Annotated[str, Field(min_length=1, max_length=2000), PlainText]
Option = Annotated[str, Field(min_length=1, max_length=500), SingleLine]
Explanation = Annotated[str, Field(min_length=0, max_length=2000), PlainText]

MAX_PASTE_CHARS = 100_000
MAX_PASTE_LINE = 2_500
MAX_QUESTIONS = 20


class RcQuestionIn(RequestModel):
    prompt: Prompt
    options: list[Option] = Field(min_length=4, max_length=4)
    correct_index: int = Field(ge=0, le=3)
    explanation: Explanation = ""


class ParajumbleQuestionIn(RequestModel):
    # in the correct order; the server shuffles what students see
    sentences: list[Option] = Field(min_length=4, max_length=6)
    explanation: Explanation = ""

    @model_validator(mode="after")
    def _distinct(self) -> ParajumbleQuestionIn:
        if len({s.casefold() for s in self.sentences}) != len(self.sentences):
            raise ValueError("the sentences of a parajumble must all be different")
        return self


class CreatePracticeSet(RequestModel):
    kind: PracticeKind
    track: PracticeTrack = "general"
    title: Title
    level: Level = "basic"
    # reading sets only
    passage: Passage | None = None
    source_credit: SourceCredit | None = None
    time_limit_minutes: int | None = Field(default=None, ge=1, le=180)

    @model_validator(mode="after")
    def _passage_matches_kind(self) -> CreatePracticeSet:
        if self.kind == "rc" and self.passage is None:
            raise ValueError("a reading set needs a passage")
        if self.kind == "parajumble" and (self.passage is not None or self.source_credit):
            raise ValueError("a parajumble set has no passage or source credit")
        return self


class UpdatePracticeSet(RequestModel):
    """Only the fields that are sent change. The kind of a set never changes."""

    track: PracticeTrack | None = None
    title: Title | None = None
    level: Level | None = None
    passage: Passage | None = None
    source_credit: SourceCredit | None = None
    time_limit_minutes: int | None = Field(default=None, ge=1, le=180)


class SaveQuestions(RequestModel):
    """The whole list replaces the questions of the set. Send the list that
    matches the kind of the set and leave the other empty."""

    rc: list[RcQuestionIn] = Field(default_factory=list, max_length=MAX_QUESTIONS)
    parajumble: list[ParajumbleQuestionIn] = Field(default_factory=list, max_length=MAX_QUESTIONS)

    @model_validator(mode="after")
    def _one_kind(self) -> SaveQuestions:
        if self.rc and self.parajumble:
            raise ValueError("send reading questions or parajumbles, not both")
        return self


class PasteQuestions(RequestModel):
    text: str = Field(min_length=1, max_length=MAX_PASTE_CHARS)
    # true: remove the existing questions first
    replace: bool = False
    # true: check only, write nothing
    dry_run: bool = False


class Publish(RequestModel):
    is_published: bool


class StaffPracticeQuestion(ResponseModel):
    id: UUID
    position: int
    prompt: str
    # as students see them; for a parajumble this is the shuffled order
    options: list[str]
    correct_index: int | None
    # parajumble: the display indexes in the correct order
    correct_order: list[int] | None
    # parajumble: the sentences in the correct order, as staff entered them
    sentences: list[str] | None
    explanation: str | None


class StaffPracticeSet(ResponseModel):
    id: UUID
    kind: PracticeKind
    track: PracticeTrack
    title: str
    level: Level
    time_limit_minutes: int | None
    is_published: bool
    question_count: int
    # submitted attempts by students; staff previews are left out
    attempt_count: int
    students_attempted: int
    # mean of those attempts, 0 to 100; null with none
    average_percent: int | None
    # how many notice boards the set is on
    board_count: int
    created_at: datetime
    updated_at: datetime


class StaffPracticeSetDetail(StaffPracticeSet):
    passage: str | None
    source_credit: str | None
    questions: list[StaffPracticeQuestion]


class StaffPracticeSetPage(ResponseModel):
    items: list[StaffPracticeSet]
    page: PageMeta


class PasteProblem(ResponseModel):
    line: int
    message: str


class PasteQuestionsResult(ResponseModel):
    dry_run: bool
    parsed: int
    added: int
    set: StaffPracticeSetDetail


# ---------------------------------------------------------------------------
# Bulk paste parsers (pure: no database, no request). Each line is looked at
# once with plain string methods, so the work is linear in the text.
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class PasteError:
    line: int
    message: str


@dataclass
class _Block:
    first_line: int
    lines: list[tuple[int, str]] = field(default_factory=list)


def _blocks(raw: str) -> tuple[list[_Block], list[PasteError]]:
    """Questions are separated by one or more blank lines."""
    blocks: list[_Block] = []
    errors: list[PasteError] = []
    current: _Block | None = None
    for number, raw_line in enumerate(raw.splitlines(), start=1):
        if len(raw_line) > MAX_PASTE_LINE:
            errors.append(PasteError(number, "this line is too long"))
            continue
        row = raw_line.strip()
        if not row:
            current = None
            continue
        if current is None:
            current = _Block(number)
            blocks.append(current)
        current.lines.append((number, row))
    return blocks, errors


def _after(row: str, label: str) -> str | None:
    """The text after `label:` when the line starts with it, ignoring case."""
    head = row[: len(label) + 1]
    if head.lower() == f"{label}:":
        return row[len(label) + 1 :].strip()
    return None


def _clean(value: str) -> bool:
    try:
        plain_text(value)
    except ValueError:
        return False
    return True


def parse_rc_paste(  # noqa: PLR0912
    raw: str,
) -> tuple[list[dict[str, Any]], list[PasteError]]:
    """Reading questions. Each block:

    Q: the question
    A) first option
    B) second option
    C) third option
    D) fourth option
    Answer: B
    Explanation: optional
    """
    blocks, errors = _blocks(raw)
    questions: list[dict[str, Any]] = []
    for block in blocks:
        if len(errors) >= 50:
            break
        prompt: str | None = None
        options: list[str] = []
        answer: int | None = None
        explanation = ""
        problem: PasteError | None = None
        for number, row in block.lines:
            if (value := _after(row, "q")) is not None:
                prompt = value
            elif len(row) >= 2 and row[0].upper() in "ABCD" and row[1] in ").":
                letter = "ABCD".index(row[0].upper())
                if letter != len(options):
                    problem = PasteError(number, "options must be A), B), C), D) in order")
                    break
                options.append(row[2:].strip())
            elif (value := _after(row, "answer")) is not None:
                if len(value) != 1 or value.upper() not in "ABCD":
                    problem = PasteError(number, "the answer must be A, B, C or D")
                    break
                answer = "ABCD".index(value.upper())
            elif (value := _after(row, "explanation")) is not None:
                explanation = value
            elif explanation:
                explanation = f"{explanation} {row}"
            elif prompt is not None and not options:
                prompt = f"{prompt} {row}"
            else:
                problem = PasteError(number, "this line is not part of a question")
                break
        if problem is None:
            where = block.first_line
            if not prompt or len(prompt) > 2000:
                problem = PasteError(
                    where, "a question starts with Q: and is at most 2000 characters"
                )
            elif len(options) != 4 or any(not 1 <= len(o) <= 500 for o in options):
                problem = PasteError(where, "a question needs four options, A) to D)")
            elif answer is None:
                problem = PasteError(where, "a question needs an Answer: line")
            elif len(explanation) > 2000:
                problem = PasteError(where, "the explanation is at most 2000 characters")
            elif not all(_clean(v) for v in (prompt, explanation, *options)):
                problem = PasteError(where, "the question contains a character that is not allowed")
        if problem is not None:
            errors.append(problem)
            continue
        questions.append(
            {
                "prompt": prompt,
                "options": options,
                "correct_index": answer,
                "explanation": explanation,
            }
        )
    return _finish(questions, errors)


def parse_parajumble_paste(  # noqa: PLR0912
    raw: str,
) -> tuple[list[dict[str, Any]], list[PasteError]]:
    """Parajumbles. Each block is 4 to 6 numbered sentences in the correct
    order, then an optional explanation:

        1. First sentence of the paragraph.
        2. Second sentence.
        3. Third sentence.
        4. Fourth sentence.
        Explanation: optional
    """
    blocks, errors = _blocks(raw)
    questions: list[dict[str, Any]] = []
    for block in blocks:
        if len(errors) >= 50:
            break
        sentences: list[str] = []
        explanation = ""
        problem: PasteError | None = None
        for number, row in block.lines:
            if (value := _after(row, "explanation")) is not None:
                explanation = value
            elif explanation:
                explanation = f"{explanation} {row}"
            elif len(row) >= 2 and row[0] in "123456" and row[1] in ".)":
                if int(row[0]) != len(sentences) + 1:
                    problem = PasteError(
                        number, "number the sentences 1, 2, 3 ... in the correct order"
                    )
                    break
                sentences.append(row[2:].strip())
            else:
                problem = PasteError(number, "each sentence starts with its number, like 1.")
                break
        if problem is None:
            where = block.first_line
            if not 4 <= len(sentences) <= 6 or any(not 1 <= len(s) <= 500 for s in sentences):
                problem = PasteError(where, "a parajumble has 4 to 6 sentences")
            elif len({s.casefold() for s in sentences}) != len(sentences):
                problem = PasteError(where, "the sentences must all be different")
            elif len(explanation) > 2000:
                problem = PasteError(where, "the explanation is at most 2000 characters")
            elif not all(_clean(v) for v in (explanation, *sentences)):
                problem = PasteError(where, "the question contains a character that is not allowed")
        if problem is not None:
            errors.append(problem)
            continue
        questions.append({"sentences": sentences, "explanation": explanation})
    return _finish(questions, errors)


def _finish(
    questions: list[dict[str, Any]], errors: list[PasteError]
) -> tuple[list[dict[str, Any]], list[PasteError]]:
    if len(questions) > MAX_QUESTIONS:
        errors.append(PasteError(1, f"at most {MAX_QUESTIONS} questions can be pasted at once"))
    if not questions and not errors:
        errors.append(PasteError(1, "nothing to add: paste at least one question"))
    return questions, errors


# ---------------------------------------------------------------------------
# Reads
# ---------------------------------------------------------------------------
_SELECT = """
    select s.id, s.kind, s.track, s.title, s.level, s.passage, s.source_credit,
           s.time_limit_minutes, s.is_published, s.created_at, s.updated_at,
           (select count(*) from app.practice_questions q where q.set_id = s.id) as question_count,
           coalesce(st.attempt_count, 0) as attempt_count,
           coalesce(st.students_attempted, 0) as students_attempted,
           st.average_percent,
           (select count(*) from app.notice_board_rc_sets x where x.set_id = s.id) as board_count
    from app.practice_sets s
    left join lateral (
      select count(*) as attempt_count,
             count(distinct a.user_id) as students_attempted,
             round(avg(a.score * 100.0 / nullif(a.total, 0)))::integer as average_percent
      from app.practice_attempts a
      join app.profiles p on p.id = a.user_id
      where a.set_id = s.id and a.submitted_at is not null
        and p.role not in ('admin', 'trainer')
    ) st on true
"""


def _summary(row: asyncpg.Record) -> dict[str, Any]:
    data = dict(row)
    data.pop("passage")
    data.pop("source_credit")
    return data


async def _detail(ctx: Ctx, set_id: UUID) -> StaffPracticeSetDetail:
    row = await ctx.db.fetchrow(_SELECT + " where s.id = $1", set_id)
    if row is None:
        raise not_found("Practice set not found.")
    rows = await ctx.db.fetch(
        """
        select q.id, q.position, q.prompt, q.options,
               k.correct_index, k.correct_order, k.explanation
        from app.practice_questions q
        left join app.practice_answer_keys k on k.question_id = q.id
        where q.set_id = $1
        order by q.position
        """,
        set_id,
    )
    questions: list[StaffPracticeQuestion] = []
    for q in rows:
        order: list[int] | None = list(q["correct_order"]) if q["correct_order"] else None
        options: list[str] = list(q["options"])
        questions.append(
            StaffPracticeQuestion(
                id=q["id"],
                position=q["position"],
                prompt=q["prompt"],
                options=options,
                correct_index=q["correct_index"],
                correct_order=order,
                sentences=[options[i] for i in order] if order else None,
                explanation=q["explanation"],
            )
        )
    return StaffPracticeSetDetail(**dict(row), questions=questions)


@router.get(
    "",
    response_model=StaffPracticeSetPage,
    responses=error_responses(401, 403, 422),
    summary="Practice sets, drafts included, with attempts and the average score",
)
async def staff_list_practice_sets(
    ctx: StaffDep,
    kind: Annotated[PracticeKind | None, Query()] = None,
    track: Annotated[PracticeTrack | None, Query()] = None,
    level: Annotated[Level | None, Query()] = None,
    published: Annotated[bool | None, Query()] = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
    limit: LimitParam = 25,
    offset: OffsetParam = 0,
) -> StaffPracticeSetPage:
    where = """
        where ($1::app.practice_kind is null or s.kind = $1::app.practice_kind)
          and ($2::app.practice_track is null or s.track = $2::app.practice_track)
          and ($3::app.level is null or s.level = $3::app.level)
          and ($4::boolean is null or s.is_published = $4)
          and ($5::text is null or s.title ilike $5)
    """
    args = (kind, track, level, published, like_pattern(q))
    rows = await ctx.db.fetch(
        _SELECT + where + " order by s.created_at desc, s.id limit $6 offset $7",
        *args,
        limit,
        offset,
    )
    total: int = await ctx.db.fetchval(
        "select count(*) from app.practice_sets s " + where,  # noqa: S608
        *args,
    )
    return StaffPracticeSetPage(
        items=[StaffPracticeSet(**_summary(r)) for r in rows],
        page=PageMeta(total=total, limit=limit, offset=offset),
    )


@router.post(
    "",
    response_model=StaffPracticeSetDetail,
    status_code=201,
    responses=error_responses(401, 403, 422),
    summary="Create a practice set as a draft",
)
async def staff_create_practice_set(
    body: CreatePracticeSet, ctx: StaffDep
) -> StaffPracticeSetDetail:
    set_id: UUID = await ctx.db.fetchval(
        """
        insert into app.practice_sets
          (kind, track, title, level, passage, source_credit, time_limit_minutes, created_by)
        values ($1::app.practice_kind, $2::app.practice_track, $3, $4::app.level, $5, $6, $7, $8)
        returning id
        """,
        body.kind,
        body.track,
        body.title,
        body.level,
        body.passage,
        body.source_credit,
        body.time_limit_minutes,
        ctx.principal.user_id,
    )
    await ctx.audit(
        "practice_set.created",
        entity_type="practice_set",
        entity_id=set_id,
        details={"kind": body.kind, "track": body.track},
    )
    return await _detail(ctx, set_id)


@router.get(
    "/{set_id}",
    response_model=StaffPracticeSetDetail,
    responses=error_responses(401, 403, 404, 422),
    summary="One practice set with its questions, keys and explanations",
)
async def staff_get_practice_set(set_id: UUID, ctx: StaffDep) -> StaffPracticeSetDetail:
    return await _detail(ctx, set_id)


@router.patch(
    "/{set_id}",
    response_model=StaffPracticeSetDetail,
    responses=error_responses(401, 403, 404, 422),
    summary="Edit the details of a practice set",
)
async def staff_update_practice_set(
    set_id: UUID, body: UpdatePracticeSet, ctx: StaffDep
) -> StaffPracticeSetDetail:
    """`source_credit: null` and `time_limit_minutes: null` clear those fields.
    422 `invalid_request` when a passage is sent for a parajumble set."""
    sent = body.model_fields_set
    try:
        updated = await ctx.db.execute(
            """
            update app.practice_sets
            set track = coalesce($2::app.practice_track, track),
                title = coalesce($3, title),
                level = coalesce($4::app.level, level),
                passage = coalesce($5, passage),
                source_credit = case when $6::boolean then $7::text else source_credit end,
                time_limit_minutes = case when $8::boolean then $9::integer
                                          else time_limit_minutes end
            where id = $1
            """,
            set_id,
            body.track,
            body.title,
            body.level,
            body.passage,
            "source_credit" in sent,
            body.source_credit,
            "time_limit_minutes" in sent,
            body.time_limit_minutes,
        )
    except asyncpg.CheckViolationError as exc:
        raise AppError(
            422, "invalid_request", "A parajumble set has no passage or source credit."
        ) from exc
    if updated != "UPDATE 1":
        raise not_found("Practice set not found.")
    await ctx.audit(
        "practice_set.updated",
        entity_type="practice_set",
        entity_id=set_id,
        details={"fields": sorted(sent)},
    )
    return await _detail(ctx, set_id)


async def _kind(ctx: Ctx, set_id: UUID) -> str:
    kind: str | None = await ctx.db.fetchval(
        "select kind from app.practice_sets where id = $1", set_id
    )
    if kind is None:
        raise not_found("Practice set not found.")
    return kind


@router.put(
    "/{set_id}/questions",
    response_model=StaffPracticeSetDetail,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Replace the questions of a set",
)
async def staff_save_practice_questions(
    set_id: UUID, body: SaveQuestions, ctx: StaffDep
) -> StaffPracticeSetDetail:
    """A reading set holds at most 8 questions and a parajumble set at most 20.
    409 `practice_set_too_small` when the set is published and would be left
    with fewer than it needs (3, or 5). 422 when the list is of the wrong kind.
    """
    kind = await _kind(ctx, set_id)
    given = body.rc if kind == "rc" else body.parajumble
    other = body.parajumble if kind == "rc" else body.rc
    if other:
        raise AppError(422, "invalid_request", "These questions do not match the kind of the set.")
    await ctx.db.fetchval(
        "select app.save_practice_questions($1, $2::jsonb, true)",
        set_id,
        [q.model_dump() for q in given],
    )
    await ctx.audit(
        "practice_set.questions_saved",
        entity_type="practice_set",
        entity_id=set_id,
        details={"count": len(given)},
    )
    return await _detail(ctx, set_id)


@router.post(
    "/{set_id}/questions/paste",
    response_model=PasteQuestionsResult,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Add questions to a set from pasted text",
)
async def staff_paste_practice_questions(
    set_id: UUID, body: PasteQuestions, ctx: StaffDep
) -> PasteQuestionsResult:
    """The format depends on the kind of the set (see `parse_rc_paste` and
    `parse_parajumble_paste`); questions are separated by a blank line.

    All or nothing: 422 `practice_paste_invalid` with one `details` entry per
    problem (the `field` is `line N`). Pasted questions are added after the
    existing ones unless `replace` is true.
    """
    kind = await _kind(ctx, set_id)
    parser = parse_rc_paste if kind == "rc" else parse_parajumble_paste
    questions, errors = await asyncio.to_thread(parser, body.text)
    if errors:
        raise AppError(
            422,
            "practice_paste_invalid",
            f"{len(errors)} problem{'s' if len(errors) != 1 else ''} found in the pasted text. "
            "Nothing was added.",
            details=[ErrorDetail(field=f"line {e.line}", message=e.message) for e in errors],
        )
    added = 0
    if not body.dry_run:
        added = await ctx.db.fetchval(
            "select app.save_practice_questions($1, $2::jsonb, $3)",
            set_id,
            questions,
            body.replace,
        )
        await ctx.audit(
            "practice_set.questions_pasted",
            entity_type="practice_set",
            entity_id=set_id,
            details={"count": added, "replace": body.replace},
        )
    return PasteQuestionsResult(
        dry_run=body.dry_run, parsed=len(questions), added=added, set=await _detail(ctx, set_id)
    )


@router.put(
    "/{set_id}/published",
    response_model=StaffPracticeSetDetail,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Publish or hide a practice set",
)
async def staff_publish_practice_set(
    set_id: UUID, body: Publish, ctx: StaffDep
) -> StaffPracticeSetDetail:
    """409 `practice_set_not_ready` unless a reading set has 3 to 8 questions
    and a parajumble set 5 to 20."""
    await ctx.db.fetchval("select app.publish_practice_set($1, $2)", set_id, body.is_published)
    await ctx.audit(
        "practice_set.published" if body.is_published else "practice_set.unpublished",
        entity_type="practice_set",
        entity_id=set_id,
    )
    return await _detail(ctx, set_id)


@router.delete(
    "/{set_id}",
    status_code=204,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Delete a practice set and its attempts (admins only)",
)
async def admin_delete_practice_set(set_id: UUID, ctx: AdminDep) -> Response:
    """409 `practice_set_in_use` while the set is on a notice board."""
    try:
        deleted = await ctx.db.fetchval(
            "delete from app.practice_sets where id = $1 returning id", set_id
        )
    except asyncpg.ForeignKeyViolationError as exc:
        raise conflict(
            "practice_set_in_use",
            "This set is on a notice board. Take it off the board, or unpublish it instead.",
        ) from exc
    if deleted is None:
        raise not_found("Practice set not found.")
    await ctx.audit("practice_set.deleted", entity_type="practice_set", entity_id=set_id)
    return Response(status_code=204)
