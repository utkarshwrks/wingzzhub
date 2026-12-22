"""Admin and trainer: quizzes, questions, bulk paste, results.

Who may do what (the database allows staff to write quizzes, questions and
keys, and only admins to delete attempts; the API is never wider than that):

- `/staff/quizzes/...`  admin or trainer: read quizzes, manage questions and
  keys, paste questions in bulk, read results, rescore.
- `/admin/quizzes/...`  admin only: create, edit, publish and delete a quiz,
  export results as CSV (a bulk copy of personal data), reset attempts.

Every write is recorded in the audit log.
"""

from __future__ import annotations

import asyncio
import csv
import io
import re
from dataclasses import dataclass, field
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Query, Response
from pydantic import AwareDatetime, Field, model_validator

from app.auth.context import AdminDep, Ctx, StaffDep
from app.core.errors import (
    AppError,
    ErrorDetail,
    bad_request,
    conflict,
    error_responses,
    not_found,
)
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel

router = APIRouter(tags=["Admin: quizzes"])

Level = Literal["basic", "intermediate", "advanced"]
QuizState = Literal["draft", "scheduled", "live", "closed"]

MAX_PASTE_QUESTIONS = 200
MAX_PASTE_CHARS = 200_000
# Longer than any honest line (the longest field is 2,000 characters). A
# longer one is reported and never reaches the patterns below.
MAX_PASTE_LINE = 3000
MAX_PROMPT = 2000
MAX_OPTION = 500
MAX_EXPLANATION = 2000
MIN_OPTIONS = 2
MAX_OPTIONS = 6
LETTERS = "ABCDEF"


# ---------------------------------------------------------------------------
# Bulk paste parser (pure: no database, no request)
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class ParsedQuestion:
    number: int
    line: int
    prompt: str
    options: list[str]
    correct_index: int
    explanation: str | None


@dataclass(frozen=True)
class PasteError:
    # 1-based number of the question in the pasted text; None for the text as a whole
    question: int | None
    line: int
    message: str


@dataclass
class _Block:
    number: int
    line: int
    has_q: bool
    prompt: list[str] = field(default_factory=list)
    # (letter, text parts, line)
    options: list[tuple[str, list[str], int]] = field(default_factory=list)
    # (raw value, line)
    answers: list[tuple[str, int]] = field(default_factory=list)
    explanation: list[str] | None = None
    last: Literal["prompt", "option", "answer", "explanation"] = "prompt"
    errors: list[PasteError] = field(default_factory=list)

    def error(self, line: int, message: str) -> None:
        self.errors.append(PasteError(self.number, line, message))


# Every pattern here must run in time proportional to the line: no two
# neighbouring parts may be able to match the same characters (the old
# "\s*\d*\s*" could split a run of spaces in every possible way, which froze
# the API on "Q" + thousands of spaces). `test_paste_patterns_run_in_linear_time`
# guards this.
_Q_RE = re.compile(r"^Q(?:uestion)?\s*(?:\d+\s*)?[:.)]\s*(.*)$", re.IGNORECASE)
# "A) text", "a. text", "(B) text", "C: text". Letters past F are caught so that
# a seventh option is reported instead of being glued to the sixth.
_OPTION_RE = re.compile(r"^\(?([A-Ha-h])(?:\s*\)\s*|\s*[.:](?:\s+|$))(.*)$")
_ANSWER_RE = re.compile(r"^(?:Answer|Ans|Correct(?:\s+answer)?)\s*[:=.-]\s*(.*)$", re.IGNORECASE)
_EXPLANATION_RE = re.compile(r"^(?:Explanation|Reason)\s*[:-]\s*(.*)$", re.IGNORECASE)
# "B", "b", "(B)", "B) She goes." but not "B and C": a second choice is never
# silently dropped.
_ANSWER_VALUE_RE = re.compile(r"^\(?([A-Za-z])\s*(?:[).:](?:\s.*)?)?$")


def _clean_lines(text: str) -> list[str]:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = text.replace("\ufeff", "").replace("\u00a0", " ").replace("\u200b", "")
    return [line.strip() for line in text.split("\n")]


def _feed(block: _Block, line: str, number: int) -> None:
    """Adds one non-blank, non-'Q:' line to the question being read."""
    if (m := _ANSWER_RE.match(line)) is not None:
        block.answers.append((m.group(1).strip(), number))
        block.last = "answer"
    elif (m := _EXPLANATION_RE.match(line)) is not None:
        if block.explanation is not None:
            block.error(number, "there is more than one 'Explanation:' line")
        block.explanation = [m.group(1).strip()]
        block.last = "explanation"
    elif (m := _OPTION_RE.match(line)) is not None:
        if block.answers:
            block.error(number, "options must come before the 'Answer:' line")
        block.options.append((m.group(1).upper(), [(m.group(2) or "").strip()], number))
        block.last = "option"
    elif block.last == "prompt":
        block.prompt.append(line)
    elif block.last == "option":
        block.options[-1][1].append(line)
    elif block.last == "explanation" and block.explanation is not None:
        block.explanation.append(line)
    else:
        block.error(number, "unexpected text after the 'Answer:' line")


def _check_options(block: _Block) -> None:
    count = len(block.options)
    if count < MIN_OPTIONS:
        block.error(block.line, f"at least {MIN_OPTIONS} options are needed (found {count})")
    elif count > MAX_OPTIONS:
        block.error(block.options[MAX_OPTIONS][2], f"at most {MAX_OPTIONS} options are allowed")
    for index, (letter, parts, line) in enumerate(block.options[:MAX_OPTIONS]):
        expected = LETTERS[index]
        if letter != expected:
            block.error(
                line,
                f"options must be lettered A, B, C and so on in order "
                f"(found '{letter}' where '{expected}' was expected)",
            )
            break
        text = " ".join(p for p in parts if p)
        if not text:
            block.error(line, f"option {letter} is empty")
        elif len(text) > MAX_OPTION:
            block.error(line, f"option {letter} is longer than {MAX_OPTION} characters")


def _check_answer(block: _Block) -> int | None:
    if not block.answers:
        block.error(block.line, "the 'Answer:' line is missing")
        return None
    if len(block.answers) > 1:
        block.error(block.answers[1][1], "there is more than one 'Answer:' line")
        return None
    raw, line = block.answers[0]
    match = _ANSWER_VALUE_RE.match(raw)
    if match is None:
        block.error(line, "the answer must be one option letter, for example 'Answer: B'")
        return None
    letter = match.group(1).upper()
    index = LETTERS.find(letter)
    count = min(len(block.options), MAX_OPTIONS)
    if index < 0 or index >= count:
        if count >= MIN_OPTIONS:
            block.error(
                line, f"answer '{letter}' is not one of the options (A to {LETTERS[count - 1]})"
            )
        else:
            block.error(line, f"answer '{letter}' is not one of the options")
        return None
    return index


def _finish(block: _Block) -> ParsedQuestion | None:
    """Validates one question. Returns it, or None after recording what is wrong."""
    if not block.has_q:
        # One clear message; the rest would be noise.
        block.errors = [PasteError(block.number, block.line, "a question must start with 'Q:'")]
        return None
    prompt = "\n".join(p for p in block.prompt if p)
    if not prompt:
        block.error(block.line, "the question text after 'Q:' is empty")
    elif len(prompt) > MAX_PROMPT:
        block.error(block.line, f"the question is longer than {MAX_PROMPT} characters")
    _check_options(block)
    correct_index = _check_answer(block)
    explanation = "\n".join(p for p in block.explanation or [] if p) or None
    if explanation is not None and len(explanation) > MAX_EXPLANATION:
        block.error(block.line, f"the explanation is longer than {MAX_EXPLANATION} characters")
    if block.errors or correct_index is None:
        return None
    return ParsedQuestion(
        number=block.number,
        line=block.line,
        prompt=prompt,
        options=[" ".join(p for p in parts if p) for _, parts, _ in block.options],
        correct_index=correct_index,
        explanation=explanation,
    )


def parse_quiz_paste(text: str) -> tuple[list[ParsedQuestion], list[PasteError]]:
    """Parses the plain-text question format of the old app.

        Q: Pick the correct sentence.
        A) She go.
        B) She goes.
        C) She going.
        D) She gone.
        Answer: B
        Explanation: optional, shown to students after the quiz closes

    One blank line between questions. 2 to 6 options, lettered from A in
    order. Letters and keywords are case-insensitive; `Q1.`, `Q 2)`, `A.`,
    `(a)`, `Ans:` are accepted. A line that is none of these continues the
    line above it.

    Returns the valid questions and every problem found, each with the
    1-based question number and line number. Never raises.
    """
    blocks: list[_Block] = []
    current: _Block | None = None
    after_blank = False
    too_long: list[PasteError] = []
    for number, line in enumerate(_clean_lines(text), start=1):
        if not line:
            after_blank = True
            continue
        if len(line) > MAX_PASTE_LINE:
            if len(too_long) < MAX_PASTE_QUESTIONS:
                too_long.append(
                    PasteError(
                        len(blocks) or None,
                        number,
                        f"this line is longer than {MAX_PASTE_LINE} characters",
                    )
                )
            continue
        q = _Q_RE.match(line)
        if q is not None:
            current = _Block(number=len(blocks) + 1, line=number, has_q=True)
            current.prompt.append(q.group(1).strip())
            blocks.append(current)
        else:
            starts_new = current is None or (
                after_blank and bool(current.answers) and _EXPLANATION_RE.match(line) is None
            )
            if starts_new:
                current = _Block(number=len(blocks) + 1, line=number, has_q=False)
                blocks.append(current)
            assert current is not None
            _feed(current, line, number)
        after_blank = False

    if not blocks:
        return [], too_long or [
            PasteError(None, 1, "no questions found; each question starts with 'Q:'")
        ]

    questions: list[ParsedQuestion] = []
    errors: list[PasteError] = list(too_long)
    for block in blocks:
        question = _finish(block)
        if question is not None:
            questions.append(question)
        errors.extend(block.errors)
    if len(blocks) > MAX_PASTE_QUESTIONS:
        errors.append(
            PasteError(
                None,
                blocks[MAX_PASTE_QUESTIONS].line,
                f"at most {MAX_PASTE_QUESTIONS} questions can be pasted at once "
                f"(found {len(blocks)})",
            )
        )
    return questions, errors


# ---------------------------------------------------------------------------
# CSV
# ---------------------------------------------------------------------------
_FORMULA_STARTS = ("=", "+", "-", "@", "\t", "\r")


def csv_cell(value: object) -> str:
    """Text for one CSV cell that a spreadsheet will not run as a formula."""
    if value is None:
        return ""
    text = str(value)
    if text.startswith(_FORMULA_STARTS):
        return "'" + text
    return text


def to_csv(header: list[str], rows: list[list[object]]) -> str:
    out = io.StringIO()
    writer = csv.writer(out, quoting=csv.QUOTE_ALL, lineterminator="\r\n")
    writer.writerow(header)
    for row in rows:
        writer.writerow([csv_cell(v) for v in row])
    # The byte-order mark makes Excel read the file as UTF-8 (names in Hindi).
    return "\ufeff" + out.getvalue()


def _file_slug(title: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:60]
    return slug or "quiz"


# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------
class QuizIn(RequestModel):
    course_id: UUID
    # null = every level of the course
    level: Level | None = None
    title: str = Field(min_length=1, max_length=200)
    starts_at: AwareDatetime
    ends_at: AwareDatetime
    duration_minutes: int = Field(ge=1, le=180)

    @model_validator(mode="after")
    def _closes_after_it_opens(self) -> QuizIn:
        if self.ends_at <= self.starts_at:
            raise ValueError("the closing time must be after the opening time")
        return self


class QuizPatch(RequestModel):
    """Only the fields sent are changed. `level: null` means every level."""

    course_id: UUID | None = None
    level: Level | None = None
    title: str | None = Field(default=None, min_length=1, max_length=200)
    starts_at: AwareDatetime | None = None
    ends_at: AwareDatetime | None = None
    duration_minutes: int | None = Field(default=None, ge=1, le=180)
    is_published: bool | None = None

    @model_validator(mode="after")
    def _no_nulls_and_order(self) -> QuizPatch:
        for name in self.model_fields_set - {"level"}:
            if getattr(self, name) is None:
                raise ValueError(f"{name} cannot be null")
        if not self.model_fields_set:
            raise ValueError("send at least one field to change")
        if self.starts_at and self.ends_at and self.ends_at <= self.starts_at:
            raise ValueError("the closing time must be after the opening time")
        return self


class QuizAdmin(ResponseModel):
    id: UUID
    course_id: UUID
    course_title: str
    level: Level | None
    title: str
    starts_at: datetime
    ends_at: datetime
    duration_minutes: int
    is_published: bool
    # draft (not published), scheduled (published, not open yet), live, closed
    state: QuizState
    question_count: int
    # students only; staff previews are counted separately
    attempt_count: int
    submitted_count: int
    preview_count: int
    created_at: datetime
    updated_at: datetime


class QuizAdminPage(ResponseModel):
    items: list[QuizAdmin]
    page: PageMeta


class QuestionIn(RequestModel):
    prompt: str = Field(min_length=1, max_length=MAX_PROMPT)
    options: list[Annotated[str, Field(min_length=1, max_length=MAX_OPTION)]] = Field(
        min_length=MIN_OPTIONS, max_length=MAX_OPTIONS
    )
    correct_index: int = Field(ge=0, le=MAX_OPTIONS - 1)
    explanation: str | None = Field(default=None, max_length=MAX_EXPLANATION)

    @model_validator(mode="after")
    def _answer_is_an_option(self) -> QuestionIn:
        if self.correct_index >= len(self.options):
            raise ValueError("the correct answer must be one of the options")
        return self


class QuestionAdmin(ResponseModel):
    id: UUID
    position: int
    prompt: str
    options: list[str]
    # null only if a question was left without a key
    correct_index: int | None
    explanation: str | None


class ReorderQuestions(RequestModel):
    # every question of the quiz, once, in the new order
    question_ids: list[UUID] = Field(min_length=1, max_length=1000)


class BulkPasteIn(RequestModel):
    text: str = Field(min_length=1, max_length=MAX_PASTE_CHARS)
    # true: parse and report only, save nothing
    dry_run: bool = False
    # true: remove the existing questions first (refused once the quiz has attempts)
    replace: bool = False


class PastedQuestion(ResponseModel):
    number: int
    line: int
    prompt: str
    options: list[str]
    correct_index: int
    explanation: str | None


class PasteProblem(ResponseModel):
    # 1-based question number in the pasted text; null = about the text as a whole
    question: int | None
    line: int
    message: str


class BulkPasteOut(ResponseModel):
    dry_run: bool
    # false: there are problems (only possible in a dry run; a real save answers 422)
    valid: bool
    # how many questions were written; always 0 in a dry run
    saved: int
    questions: list[PastedQuestion]
    errors: list[PasteProblem]


class ResultRow(ResponseModel):
    # null while the attempt is still running
    rank: int | None
    attempt_id: UUID
    user_id: UUID
    full_name: str
    # Contact details are for admins. A trainer gets null for both.
    email: str | None
    phone: str | None
    score: int | None
    total: int | None
    time_seconds: int | None
    started_at: datetime
    submitted_at: datetime | None
    auto_submitted: bool


class ResultPage(ResponseModel):
    items: list[ResultRow]
    page: PageMeta


class Rescored(ResponseModel):
    rescored: int


class Removed(ResponseModel):
    removed: int


# ---------------------------------------------------------------------------
# Shared SQL
# ---------------------------------------------------------------------------
_QUIZ_SQL = """
    select q.id, q.course_id, c.title as course_title, q.level, q.title,
           q.starts_at, q.ends_at, q.duration_minutes, q.is_published,
           case when not q.is_published then 'draft'
                when now() < q.starts_at then 'scheduled'
                when now() < q.ends_at then 'live'
                else 'closed' end as state,
           (select count(*) from app.quiz_questions x where x.quiz_id = q.id) as question_count,
           (select count(*) from app.quiz_attempts a join app.profiles p on p.id = a.user_id
             where a.quiz_id = q.id and p.role not in ('admin', 'trainer')) as attempt_count,
           (select count(*) from app.quiz_attempts a join app.profiles p on p.id = a.user_id
             where a.quiz_id = q.id and p.role not in ('admin', 'trainer')
               and a.submitted_at is not null) as submitted_count,
           (select count(*) from app.quiz_attempts a join app.profiles p on p.id = a.user_id
             where a.quiz_id = q.id and p.role in ('admin', 'trainer')) as preview_count,
           q.created_at, q.updated_at
    from app.quizzes q
    join app.courses c on c.id = q.course_id
"""

_QUIZ_COUNT_SQL = """
    select count(*)
    from app.quizzes q
    join app.courses c on c.id = q.course_id
"""

_QUESTION_SQL = """
    select q.id, q.position, q.prompt, q.options, k.correct_index, k.explanation
    from app.quiz_questions q
    left join app.quiz_answer_keys k on k.question_id = q.id
"""


async def _quiz(ctx: Ctx, quiz_id: UUID) -> QuizAdmin:
    row = await ctx.db.fetchrow(_QUIZ_SQL + " where q.id = $1", quiz_id)
    if row is None:
        raise not_found("Quiz not found.")
    return QuizAdmin(**dict(row))


async def _lock_quiz(ctx: Ctx, quiz_id: UUID) -> asyncpg.Record:
    """Locks the quiz row so two edits of its questions cannot interleave."""
    row: asyncpg.Record | None = await ctx.db.fetchrow(
        "select id, course_id, title, starts_at, ends_at, is_published "
        "from app.quizzes where id = $1 for update",
        quiz_id,
    )
    if row is None:
        raise not_found("Quiz not found.")
    return row


async def _attempts(ctx: Ctx, quiz_id: UUID, *, students_only: bool = False) -> int:
    count: int = await ctx.db.fetchval(
        """
        select count(*) from app.quiz_attempts a
        join app.profiles p on p.id = a.user_id
        where a.quiz_id = $1 and (not $2 or p.role not in ('admin', 'trainer'))
        """,
        quiz_id,
        students_only,
    )
    return count


async def _question(ctx: Ctx, quiz_id: UUID, question_id: UUID) -> QuestionAdmin:
    row = await ctx.db.fetchrow(
        _QUESTION_SQL + " where q.id = $1 and q.quiz_id = $2", question_id, quiz_id
    )
    if row is None:
        raise not_found("Question not found.")
    return QuestionAdmin(**dict(row))


async def _renumber(ctx: Ctx, quiz_id: UUID, order: list[UUID] | None = None) -> None:
    """Positions become 1..n, in the given order or keeping the current one.

    Two steps, because (quiz_id, position) is unique and checked row by row.
    """
    await ctx.db.execute(
        "update app.quiz_questions set position = position + 1000000 where quiz_id = $1", quiz_id
    )
    if order is None:
        await ctx.db.execute(
            """
            update app.quiz_questions q set position = r.rn
            from (select id, row_number() over (order by position) as rn
                  from app.quiz_questions where quiz_id = $1) r
            where q.id = r.id
            """,
            quiz_id,
        )
    else:
        await ctx.db.execute(
            """
            update app.quiz_questions q set position = r.rn
            from unnest($2::uuid[]) with ordinality as r (id, rn)
            where q.id = r.id and q.quiz_id = $1
            """,
            quiz_id,
            order,
        )


# ---------------------------------------------------------------------------
# Staff: read quizzes
# ---------------------------------------------------------------------------
@router.get(
    "/staff/quizzes",
    response_model=QuizAdminPage,
    responses=error_responses(401, 403, 422),
    summary="All quizzes with question and attempt counts (admin or trainer)",
)
async def staff_list_quizzes(
    ctx: StaffDep,
    limit: LimitParam = 25,
    offset: OffsetParam = 0,
    course_id: Annotated[UUID | None, Query()] = None,
    state: Annotated[QuizState | None, Query()] = None,
    q: Annotated[str | None, Query(min_length=1, max_length=80, description="Title")] = None,
) -> QuizAdminPage:
    pattern = None
    if q:
        escaped = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        pattern = f"%{escaped}%"
    where = """
        where ($1::uuid is null or q.course_id = $1)
          and ($2::text is null or q.title ilike $2)
          and ($3::text is null or $3 = case when not q.is_published then 'draft'
                when now() < q.starts_at then 'scheduled'
                when now() < q.ends_at then 'live'
                else 'closed' end)
    """
    rows = await ctx.db.fetch(
        _QUIZ_SQL + where + " order by q.starts_at desc, q.id limit $4 offset $5",
        course_id,
        pattern,
        state,
        limit,
        offset,
    )
    total: int = await ctx.db.fetchval(
        _QUIZ_COUNT_SQL + where,
        course_id,
        pattern,
        state,
    )
    return QuizAdminPage(
        items=[QuizAdmin(**dict(r)) for r in rows],
        page=PageMeta(total=total, limit=limit, offset=offset),
    )


@router.get(
    "/staff/quizzes/{quiz_id}",
    response_model=QuizAdmin,
    responses=error_responses(401, 403, 404, 422),
    summary="One quiz with counts (admin or trainer)",
)
async def get_quiz(quiz_id: UUID, ctx: StaffDep) -> QuizAdmin:
    return await _quiz(ctx, quiz_id)


# ---------------------------------------------------------------------------
# Admin: create, edit, publish, delete
# ---------------------------------------------------------------------------
@router.post(
    "/admin/quizzes",
    response_model=QuizAdmin,
    status_code=201,
    responses=error_responses(400, 401, 403, 422),
    summary="Create a quiz as a draft (admin)",
)
async def create_quiz(body: QuizIn, ctx: AdminDep) -> QuizAdmin:
    """A new quiz is always a draft: it has no questions yet. Publish it with
    PATCH once the questions are in."""
    try:
        quiz_id: UUID = await ctx.db.fetchval(
            """
            insert into app.quizzes
              (course_id, level, title, starts_at, ends_at, duration_minutes, created_by)
            values ($1, $2::app.level, $3, $4, $5, $6, $7)
            returning id
            """,
            body.course_id,
            body.level,
            body.title,
            body.starts_at,
            body.ends_at,
            body.duration_minutes,
            ctx.principal.user_id,
        )
    except asyncpg.ForeignKeyViolationError as exc:
        raise bad_request("unknown_course", "The selected course does not exist.") from exc
    await ctx.audit(
        "quiz.created",
        entity_type="quiz",
        entity_id=quiz_id,
        details={"course": str(body.course_id), "level": body.level},
    )
    return await _quiz(ctx, quiz_id)


@router.patch(
    "/admin/quizzes/{quiz_id}",
    response_model=QuizAdmin,
    responses=error_responses(400, 401, 403, 404, 409, 422),
    summary="Edit a quiz, publish or unpublish it (admin)",
)
async def update_quiz(quiz_id: UUID, body: QuizPatch, ctx: AdminDep) -> QuizAdmin:
    """Errors: 409 `quiz_has_no_questions` (publishing an empty quiz), 409
    `quiz_has_attempts` (moving a quiz that students have started to another
    course), 422 `validation_error` (closing time not after opening time).

    Changing the times or the duration does not move the deadline of an
    attempt that has already started.
    """
    current = await _lock_quiz(ctx, quiz_id)
    changes: dict[str, Any] = {name: getattr(body, name) for name in body.model_fields_set}

    starts_at = changes.get("starts_at", current["starts_at"])
    ends_at = changes.get("ends_at", current["ends_at"])
    if ends_at <= starts_at:
        raise AppError(
            422,
            "validation_error",
            "Some fields are not valid.",
            details=[
                ErrorDetail(
                    field="ends_at", message="The closing time must be after the opening time."
                )
            ],
        )
    if changes.get("is_published") and not current["is_published"]:
        has_questions = await ctx.db.fetchval(
            "select exists (select 1 from app.quiz_questions where quiz_id = $1)", quiz_id
        )
        if not has_questions:
            raise conflict("quiz_has_no_questions", "Add questions before publishing this quiz.")
    if (
        "course_id" in changes
        and changes["course_id"] != current["course_id"]
        and await _attempts(ctx, quiz_id)
    ):
        raise conflict(
            "quiz_has_attempts", "This quiz already has attempts, so its course cannot be changed."
        )

    try:
        await ctx.db.execute(
            """
            update app.quizzes set
              course_id = case when $2 then $3::uuid else course_id end,
              level = case when $4 then $5::app.level else level end,
              title = case when $6 then $7::text else title end,
              starts_at = case when $8 then $9::timestamptz else starts_at end,
              ends_at = case when $10 then $11::timestamptz else ends_at end,
              duration_minutes = case when $12 then $13::integer else duration_minutes end,
              is_published = case when $14 then $15::boolean else is_published end
            where id = $1
            """,
            quiz_id,
            "course_id" in changes,
            changes.get("course_id"),
            "level" in changes,
            changes.get("level"),
            "title" in changes,
            changes.get("title"),
            "starts_at" in changes,
            changes.get("starts_at"),
            "ends_at" in changes,
            changes.get("ends_at"),
            "duration_minutes" in changes,
            changes.get("duration_minutes"),
            "is_published" in changes,
            changes.get("is_published"),
        )
    except asyncpg.ForeignKeyViolationError as exc:
        raise bad_request("unknown_course", "The selected course does not exist.") from exc

    action = "quiz.updated"
    if "is_published" in changes and changes["is_published"] != current["is_published"]:
        action = "quiz.published" if changes["is_published"] else "quiz.unpublished"
    await ctx.audit(
        action, entity_type="quiz", entity_id=quiz_id, details={"fields": sorted(changes)}
    )
    return await _quiz(ctx, quiz_id)


@router.delete(
    "/admin/quizzes/{quiz_id}",
    status_code=204,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Delete a quiz (admin)",
)
async def delete_quiz(
    quiz_id: UUID,
    ctx: AdminDep,
    force: Annotated[
        bool, Query(description="Also delete the students' attempts and results")
    ] = False,
) -> Response:
    """Removes the quiz with its questions and keys.

    If students have attempted it, this is refused with 409 `quiz_has_attempts`
    so results are not lost by a slip; unpublish the quiz instead, or repeat
    with `force=true` to delete the attempts and their answers as well. Staff
    previews never block a delete.
    """
    await _lock_quiz(ctx, quiz_id)
    attempts = await _attempts(ctx, quiz_id, students_only=True)
    if attempts and not force:
        raise conflict(
            "quiz_has_attempts",
            "Students have attempted this quiz. Unpublish it, or confirm deleting their results.",
        )
    await ctx.db.execute("delete from app.quizzes where id = $1", quiz_id)
    await ctx.audit(
        "quiz.deleted", entity_type="quiz", entity_id=quiz_id, details={"attempts": attempts}
    )
    return Response(status_code=204)


# ---------------------------------------------------------------------------
# Staff: questions
# ---------------------------------------------------------------------------
@router.get(
    "/staff/quizzes/{quiz_id}/questions",
    response_model=list[QuestionAdmin],
    responses=error_responses(401, 403, 404, 422),
    summary="Questions with their answer keys (admin or trainer)",
)
async def list_questions(quiz_id: UUID, ctx: StaffDep) -> list[QuestionAdmin]:
    if await ctx.db.fetchval("select 1 from app.quizzes where id = $1", quiz_id) is None:
        raise not_found("Quiz not found.")
    rows = await ctx.db.fetch(_QUESTION_SQL + " where q.quiz_id = $1 order by q.position", quiz_id)
    return [QuestionAdmin(**dict(r)) for r in rows]


@router.post(
    "/staff/quizzes/{quiz_id}/questions",
    response_model=QuestionAdmin,
    status_code=201,
    responses=error_responses(401, 403, 404, 422),
    summary="Add one question at the end (admin or trainer)",
)
async def add_question(quiz_id: UUID, body: QuestionIn, ctx: StaffDep) -> QuestionAdmin:
    """If the quiz already has submitted attempts, rescore it afterwards so
    their totals include the new question."""
    await ctx.db.fetchval(
        "select app.add_quiz_questions($1, $2::jsonb, false)",
        quiz_id,
        [body.model_dump(mode="json")],
    )
    row = await ctx.db.fetchrow(
        _QUESTION_SQL + " where q.quiz_id = $1 order by q.position desc limit 1", quiz_id
    )
    assert row is not None
    await ctx.audit(
        "quiz.question_added",
        entity_type="quiz",
        entity_id=quiz_id,
        details={"question": str(row["id"])},
    )
    return QuestionAdmin(**dict(row))


@router.post(
    "/staff/quizzes/{quiz_id}/questions/bulk",
    response_model=BulkPasteOut,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Paste many questions as text: preview, then save all or nothing",
)
async def paste_questions(quiz_id: UUID, body: BulkPasteIn, ctx: StaffDep) -> BulkPasteOut:
    """Format (see `parse_quiz_paste`): `Q:` line, `A)` to `F)` option lines,
    `Answer: B`, optional `Explanation:`; a blank line between questions.

    `dry_run: true` returns the parsed questions and every problem with its
    question and line number, and saves nothing (always 200).

    Without `dry_run`, any problem means nothing is saved: 422
    `quiz_paste_invalid`, with one `details` entry per problem
    (`field`: `questions.<number>` or `text`; `message`: `Line <n>: ...`).
    409 `quiz_has_attempts` when `replace` is asked for a quiz somebody has
    started.
    """
    if await ctx.db.fetchval("select 1 from app.quizzes where id = $1", quiz_id) is None:
        raise not_found("Quiz not found.")
    # In a worker thread: parsing 200 KB of text must not hold up every other
    # request while it runs.
    questions, errors = await asyncio.to_thread(parse_quiz_paste, body.text)
    parsed = [PastedQuestion.model_validate(q) for q in questions]
    problems = [PasteProblem.model_validate(e) for e in errors]

    if body.dry_run:
        return BulkPasteOut(
            dry_run=True, valid=not errors, saved=0, questions=parsed, errors=problems
        )
    if errors:
        raise AppError(
            422,
            "quiz_paste_invalid",
            f"{len(errors)} problem{'s' if len(errors) != 1 else ''} found in the pasted "
            "questions. Nothing was saved.",
            details=[
                ErrorDetail(
                    field=f"questions.{e.question}" if e.question is not None else "text",
                    message=f"Line {e.line}: {e.message}",
                )
                for e in errors[:100]
            ],
        )

    saved: int = await ctx.db.fetchval(
        "select app.add_quiz_questions($1, $2::jsonb, $3)",
        quiz_id,
        [
            {
                "prompt": q.prompt,
                "options": q.options,
                "correct_index": q.correct_index,
                "explanation": q.explanation,
            }
            for q in questions
        ],
        body.replace,
    )
    await ctx.audit(
        "quiz.questions_pasted",
        entity_type="quiz",
        entity_id=quiz_id,
        details={"added": saved, "replaced": body.replace},
    )
    return BulkPasteOut(dry_run=False, valid=True, saved=saved, questions=parsed, errors=[])


@router.post(
    "/staff/quizzes/{quiz_id}/questions/reorder",
    response_model=list[QuestionAdmin],
    responses=error_responses(401, 403, 404, 422),
    summary="Put the questions in a new order (admin or trainer)",
)
async def reorder_questions(
    quiz_id: UUID, body: ReorderQuestions, ctx: StaffDep
) -> list[QuestionAdmin]:
    """`question_ids` must list every question of the quiz exactly once."""
    await _lock_quiz(ctx, quiz_id)
    existing = await ctx.db.fetch("select id from app.quiz_questions where quiz_id = $1", quiz_id)
    if len(set(body.question_ids)) != len(body.question_ids) or {r["id"] for r in existing} != set(
        body.question_ids
    ):
        raise AppError(
            422,
            "invalid_request",
            "The list must contain every question of this quiz exactly once.",
            details=[ErrorDetail(field="question_ids", message="Reload the questions and retry.")],
        )
    await _renumber(ctx, quiz_id, body.question_ids)
    await ctx.audit("quiz.questions_reordered", entity_type="quiz", entity_id=quiz_id)
    return await list_questions(quiz_id, ctx)


@router.put(
    "/staff/quizzes/{quiz_id}/questions/{question_id}",
    response_model=QuestionAdmin,
    responses=error_responses(401, 403, 404, 422),
    summary="Edit a question and its answer key (admin or trainer)",
)
async def update_question(
    quiz_id: UUID, question_id: UUID, body: QuestionIn, ctx: StaffDep
) -> QuestionAdmin:
    """Replaces the prompt, the options, the key and the explanation.

    Scores already given are not changed by this: call rescore after
    correcting a key. Answers are stored as option positions, so do not
    reorder the options of a question students have already answered.
    """
    await _lock_quiz(ctx, quiz_id)
    before = await _question(ctx, quiz_id, question_id)

    async def write_question() -> None:
        await ctx.db.execute(
            "update app.quiz_questions set prompt = $2, options = $3::jsonb where id = $1",
            question_id,
            body.prompt,
            body.options,
        )

    async def write_key() -> None:
        await ctx.db.execute(
            """
            insert into app.quiz_answer_keys (question_id, correct_index, explanation)
            values ($1, $2, $3)
            on conflict (question_id) do update
              set correct_index = excluded.correct_index, explanation = excluded.explanation
            """,
            question_id,
            body.correct_index,
            body.explanation or None,
        )

    # The database checks, on each statement, that the key points at an
    # existing option. Write in the order that keeps that true throughout.
    if before.correct_index is not None and body.correct_index < len(before.options):
        await write_key()
        await write_question()
    else:
        await write_question()
        await write_key()

    await ctx.audit(
        "quiz.question_updated",
        entity_type="quiz",
        entity_id=quiz_id,
        details={
            "question": str(question_id),
            "key_changed": before.correct_index != body.correct_index,
        },
    )
    return await _question(ctx, quiz_id, question_id)


@router.delete(
    "/staff/quizzes/{quiz_id}/questions/{question_id}",
    status_code=204,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Delete a question (admin or trainer)",
)
async def delete_question(quiz_id: UUID, question_id: UUID, ctx: StaffDep) -> Response:
    """Refused with 409 `quiz_has_attempts` once anybody has started the quiz
    (their saved answers to it would vanish). Correct the question instead."""
    await _lock_quiz(ctx, quiz_id)
    await _question(ctx, quiz_id, question_id)
    if await _attempts(ctx, quiz_id):
        raise conflict(
            "quiz_has_attempts", "This quiz already has attempts, so questions cannot be deleted."
        )
    await ctx.db.execute(
        "delete from app.quiz_questions where id = $1 and quiz_id = $2", question_id, quiz_id
    )
    await _renumber(ctx, quiz_id)
    await ctx.audit(
        "quiz.question_deleted",
        entity_type="quiz",
        entity_id=quiz_id,
        details={"question": str(question_id)},
    )
    return Response(status_code=204)


# ---------------------------------------------------------------------------
# Results
# ---------------------------------------------------------------------------
@router.get(
    "/staff/quizzes/{quiz_id}/results",
    response_model=ResultPage,
    responses=error_responses(401, 403, 404, 422),
    summary="Ranked results of a quiz (admin or trainer)",
)
async def quiz_results(
    quiz_id: UUID, ctx: StaffDep, limit: LimitParam = 50, offset: OffsetParam = 0
) -> ResultPage:
    """Score first, then the faster time. Attempts still running come last
    with a null rank. Staff previews are left out. Attempts past their
    deadline are closed first."""
    rows = await ctx.db.fetch("select * from app.quiz_results($1)", quiz_id)
    # A trainer needs names and scores to run a class, not a contact list. The
    # CSV export, which has the contact details, is admin only for the same reason.
    hidden: dict[str, None] = (
        {} if ctx.principal.role == "admin" else {"email": None, "phone": None}
    )
    return ResultPage(
        items=[ResultRow(**{**dict(r), **hidden}) for r in rows[offset : offset + limit]],
        page=PageMeta(total=len(rows), limit=limit, offset=offset),
    )


@router.get(
    "/admin/quizzes/{quiz_id}/results/export",
    response_class=Response,
    responses={
        200: {"content": {"text/csv": {"schema": {"type": "string"}}}},
        **error_responses(401, 403, 404, 422),
    },
    summary="Download the results as a CSV file (admin)",
)
async def export_results(quiz_id: UUID, ctx: AdminDep) -> Response:
    """Every student attempt, ranked. Cells that a spreadsheet could run as a
    formula are prefixed with a single quote. The download is recorded in the
    audit log."""
    quiz = await _quiz(ctx, quiz_id)
    rows = await ctx.db.fetch("select * from app.quiz_results($1)", quiz_id)
    body = to_csv(
        [
            "Rank",
            "Name",
            "Email",
            "Phone",
            "Score",
            "Total",
            "Time (seconds)",
            "Started",
            "Submitted",
            "Closed by timer",
        ],
        [
            [
                r["rank"],
                r["full_name"],
                r["email"],
                r["phone"],
                r["score"],
                r["total"],
                r["time_seconds"],
                r["started_at"].isoformat(timespec="seconds"),
                r["submitted_at"].isoformat(timespec="seconds") if r["submitted_at"] else None,
                "yes" if r["auto_submitted"] else "no",
            ]
            for r in rows
        ],
    )
    await ctx.audit(
        "quiz.results_exported", entity_type="quiz", entity_id=quiz_id, details={"rows": len(rows)}
    )
    filename = f"quiz-results-{_file_slug(quiz.title)}.csv"
    return Response(
        content=body,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


@router.post(
    "/staff/quizzes/{quiz_id}/rescore",
    response_model=Rescored,
    responses=error_responses(401, 403, 404, 422),
    summary="Recompute every submitted attempt after a key was corrected",
)
async def rescore_quiz(quiz_id: UUID, ctx: StaffDep) -> Rescored:
    await _lock_quiz(ctx, quiz_id)
    count: int = await ctx.db.fetchval("select app.rescore_quiz($1)", quiz_id)
    await ctx.audit(
        "quiz.rescored", entity_type="quiz", entity_id=quiz_id, details={"attempts": count}
    )
    return Rescored(rescored=count)


# ---------------------------------------------------------------------------
# Admin: reset attempts
# ---------------------------------------------------------------------------
@router.delete(
    "/admin/quizzes/{quiz_id}/attempts/{attempt_id}",
    status_code=204,
    responses=error_responses(401, 403, 404, 422),
    summary="Delete one attempt so the student can take the quiz again (admin)",
)
async def reset_attempt(quiz_id: UUID, attempt_id: UUID, ctx: AdminDep) -> Response:
    deleted = await ctx.db.fetchrow(
        "delete from app.quiz_attempts where id = $1 and quiz_id = $2 returning user_id",
        attempt_id,
        quiz_id,
    )
    if deleted is None:
        raise not_found("Attempt not found.")
    await ctx.audit(
        "quiz.attempt_reset",
        entity_type="quiz",
        entity_id=quiz_id,
        details={"attempt": str(attempt_id), "user": str(deleted["user_id"])},
    )
    return Response(status_code=204)


@router.delete(
    "/admin/quizzes/{quiz_id}/preview-attempts",
    response_model=Removed,
    responses=error_responses(401, 403, 404, 422),
    summary="Delete the attempts staff made while previewing the quiz (admin)",
)
async def clear_previews(quiz_id: UUID, ctx: AdminDep) -> Removed:
    """Staff previews count as attempts for the "replace questions" and
    "delete question" rules. This clears them."""
    await _lock_quiz(ctx, quiz_id)
    rows = await ctx.db.fetch(
        """
        delete from app.quiz_attempts a
        using app.profiles p
        where a.quiz_id = $1 and p.id = a.user_id and p.role in ('admin', 'trainer')
        returning a.id
        """,
        quiz_id,
    )
    await ctx.audit(
        "quiz.previews_cleared",
        entity_type="quiz",
        entity_id=quiz_id,
        details={"attempts": len(rows)},
    )
    return Removed(removed=len(rows))
