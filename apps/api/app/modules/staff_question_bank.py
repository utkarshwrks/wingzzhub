"""Trainers and admins: reviewing the company guides and the question bank.

Everything researched arrives as a draft and students see none of it until a
trainer or an admin approves it here.

Who may do what (the database allows staff to edit and review, and only
admins to import and delete; the API is never wider than that):

- `/staff/question-bank/...`  admin or trainer: the review queue, counts,
  editing a company, a round or a question, adding one question by hand,
  approving, rejecting and sending back to draft.
- `/admin/question-bank/...`  admin only: importing researched files, and
  deleting.

Rules that hold whatever is sent:

- A status changes only through the review routes. There is no status field
  to send anywhere else; an edit or a new question that carries one is
  refused (422), and the database refuses it again.
- A new question is a draft and must name an https source.
- An edit marks the row as edited by a reviewer; the importer then leaves it
  alone, so a later import cannot overwrite a trainer's wording.
- A review is all or nothing: if one id of the list does not exist, nothing
  changes.
- Approving a question does not make it visible on its own: the question of
  a company that is not approved stays hidden. Every row here says whether
  students can see it, and why not.

Deleting:

- a question: gone, with the marks students made on it;
- a round: gone; its questions stay and simply have no round;
- a company: its rounds and ALL its questions go with it, and with them the
  students' marks. So it is refused (409) while the company has questions,
  unless `force=true` is sent.

A deleted row comes back as a new draft if the file that held it is imported
again. To keep something out for good, reject it: a rejected row is never
resurrected by an import.

Every write is recorded in the audit log: ids, field names and counts, never
the content.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Any, Final, Literal
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Query, Response
from pydantic import Field, field_validator, model_validator

from app.auth.context import AdminDep, Ctx, StaffDep
from app.core.errors import AppError, ErrorDetail, conflict, error_responses, not_found
from app.core.question_bank import (
    MAX_ABOUT,
    MAX_ANSWER,
    MAX_COMPANIES,
    MAX_DURATION_MINUTES,
    MAX_HIRING_PROCESS,
    MAX_NAME,
    MAX_NOTE,
    MAX_OPTION,
    MAX_OPTIONS,
    MAX_PROMPT,
    MAX_QUESTIONS,
    MAX_ROUND_DESCRIPTION,
    MAX_ROUND_FORMAT,
    MAX_ROUNDS,
    MAX_SECTION_NUMBER,
    MAX_SECTIONS,
    MAX_SOURCE_NAME,
    MAX_TIPS,
    MAX_TOPIC,
    MAX_URL,
    MAX_YEAR,
    MIN_OPTIONS,
    MIN_YEAR,
    QUESTION_LABEL,
    Difficulty,
    QuestionKind,
    ReviewStatus,
    check_documents,
    clean_https_url,
    correct_index_problem,
    count_rows,
    lines_of,
)
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel

router = APIRouter(tags=["Staff: question bank"])

STAFF = "/staff/question-bank"
ADMIN = "/admin/question-bank"

MAX_REVIEW_IDS: Final = 200
MAX_IMPORT_FILES: Final = 50
MAX_TIP_LINES: Final = 60

HIDDEN_DRAFT: Final = "Hidden: waiting for review"
HIDDEN_REJECTED: Final = "Hidden: rejected"
HIDDEN_COMPANY: Final = "Hidden: company not approved yet"

SearchParam = Annotated[
    str | None, Query(min_length=1, max_length=80, description="Text to search for")
]
StatusParam = Annotated[ReviewStatus | None, Query(description="Only rows in this state")]


def _like(q: str | None) -> str | None:
    """A contains-search where % and _ typed by the user are plain characters."""
    if not q:
        return None
    escaped = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def _invalid(field: str, message: str) -> AppError:
    return AppError(
        422,
        "validation_error",
        "Some fields are not valid.",
        details=[ErrorDetail(field=field, message=message)],
    )


def _visibility(status: str, company_status: str | None, *, has_company: bool) -> dict[str, Any]:
    """Whether students can see a row, and the reason when they cannot."""
    if status == "draft":
        reason: str | None = HIDDEN_DRAFT
    elif status == "rejected":
        reason = HIDDEN_REJECTED
    elif has_company and company_status != "approved":
        reason = HIDDEN_COMPANY
    else:
        reason = None
    return {"visible_to_students": reason is None, "hidden_reason": reason}


# ---------------------------------------------------------------------------
# Shapes
# ---------------------------------------------------------------------------
class ReviewInfo(ResponseModel):
    status: ReviewStatus
    visible_to_students: bool
    # One of the three "Hidden: ..." sentences, or null when students see the row.
    hidden_reason: str | None
    reviewed_by_name: str | None
    reviewed_at: datetime | None
    review_note: str | None
    # true: a trainer or an admin changed the row, so imports no longer touch it.
    edited: bool
    edited_by_name: str | None
    edited_at: datetime | None
    created_at: datetime
    updated_at: datetime


class StatusCounts(ResponseModel):
    draft: int = 0
    approved: int = 0
    rejected: int = 0


class Section(RequestModel):
    name: Annotated[str, Field(min_length=1, max_length=MAX_NAME)]
    questions: Annotated[int | None, Field(ge=0, le=MAX_SECTION_NUMBER)] = None
    minutes: Annotated[int | None, Field(ge=0, le=MAX_SECTION_NUMBER)] = None


class SectionOut(ResponseModel):
    name: str
    questions: int | None = None
    minutes: int | None = None


class StaffRound(ReviewInfo):
    id: UUID
    company_id: UUID
    company_slug: str
    company_name: str
    company_status: ReviewStatus
    position: int
    name: str
    description: str
    format: str
    duration_minutes: int | None
    sections: list[SectionOut]
    source_url: str
    checked_on: date
    question_count: int


class StaffCompany(ReviewInfo):
    id: UUID
    slug: str
    name: str
    about: str
    hiring_process: str
    tips: list[str]
    source_url: str
    checked_on: date
    rounds: StatusCounts
    questions: StatusCounts


class StaffCompanyDetail(StaffCompany):
    round_list: list[StaffRound]


class StaffQuestion(ReviewInfo):
    id: UUID
    company_id: UUID | None
    company_slug: str | None
    company_name: str | None
    company_status: ReviewStatus | None
    round_id: UUID | None
    round_name: str | None
    round_status: ReviewStatus | None
    topic: str
    kind: QuestionKind
    difficulty: Difficulty
    year_reported: int | None
    source_url: str
    source_name: str
    prompt: str
    options: list[str] | None
    correct_index: int | None
    model_answer: str
    working: str
    verified: bool


class StaffQuestionPage(ResponseModel):
    # Shown with every question, word for word.
    label: str
    items: list[StaffQuestion]
    page: PageMeta


class StaffCompanyPage(ResponseModel):
    items: list[StaffCompany]
    page: PageMeta


class StaffRoundPage(ResponseModel):
    items: list[StaffRound]
    page: PageMeta


class QuestionBankCounts(ResponseModel):
    companies: StatusCounts
    rounds: StatusCounts
    questions: StatusCounts
    # Approved questions that students still cannot see because their company
    # is not approved.
    questions_hidden_by_company: int


class Review(RequestModel):
    """Approve, reject or send back to draft. All of the ids, or none."""

    ids: list[UUID] = Field(min_length=1, max_length=MAX_REVIEW_IDS)
    status: ReviewStatus
    note: Annotated[str, Field(max_length=MAX_NOTE)] | None = None

    @field_validator("ids")
    @classmethod
    def _different(cls, value: list[UUID]) -> list[UUID]:
        if len(set(value)) != len(value):
            raise ValueError("each id may appear only once")
        return value


class ReviewResult(ResponseModel):
    status: ReviewStatus
    updated: int
    # Of the rows just approved, how many students still cannot see because
    # the company is not approved. Always 0 for companies.
    hidden_by_company: int


# --- request bodies -----------------------------------------------------------
Topic = Annotated[str, Field(min_length=1, max_length=MAX_TOPIC)]
Prompt = Annotated[str, Field(min_length=1, max_length=MAX_PROMPT)]
OptionText = Annotated[str, Field(min_length=1, max_length=MAX_OPTION)]
Options = Annotated[list[OptionText], Field(min_length=MIN_OPTIONS, max_length=MAX_OPTIONS)]
CorrectIndex = Annotated[int, Field(ge=0, le=MAX_OPTIONS - 1)]
AnswerText = Annotated[str, Field(max_length=MAX_ANSWER)]
SourceUrl = Annotated[str, Field(min_length=1, max_length=MAX_URL)]
SourceName = Annotated[str, Field(max_length=MAX_SOURCE_NAME)]
Year = Annotated[int, Field(ge=MIN_YEAR, le=MAX_YEAR)]
Name = Annotated[str, Field(min_length=1, max_length=MAX_NAME)]
TipLine = Annotated[str, Field(min_length=1, max_length=1000)]


def _https(value: str | None) -> str | None:
    return None if value is None else clean_https_url(value)


def _sent_not_null(model: RequestModel, nullable: frozenset[str]) -> None:
    """A field that is sent must have a value, unless null means something for it."""
    sent = model.model_fields_set
    if not sent:
        raise ValueError("send at least one field to change")
    for name in sorted(sent - nullable):
        if getattr(model, name) is None:
            raise ValueError(f"{name} cannot be empty")


class CreateQuestion(RequestModel):
    """One question added by hand. It is saved as a draft, whoever sends it.

    `options` left out or null: an open question (HR, essay, coding), with no
    `correct_index`. The source link is required: a question that cannot be
    traced is not stored.
    """

    # null: a general question that belongs to no company.
    company_id: UUID | None = None
    round_id: UUID | None = None
    topic: Topic
    kind: QuestionKind
    difficulty: Difficulty = "medium"
    year_reported: Year | None = None
    source_url: SourceUrl
    source_name: SourceName = ""
    prompt: Prompt
    options: Options | None = None
    correct_index: CorrectIndex | None = None
    model_answer: AnswerText = ""
    working: AnswerText = ""
    verified: bool = False

    _https = field_validator("source_url")(clean_https_url)

    @model_validator(mode="after")
    def _consistent(self) -> CreateQuestion:
        problem = correct_index_problem(self.options, self.correct_index)
        if problem is not None:
            raise ValueError(problem)
        if self.round_id is not None and self.company_id is None:
            raise ValueError("round_id needs a company_id")
        return self


class UpdateQuestion(RequestModel):
    """Only the fields that are sent change.

    `options: null` turns the question into an open one (send
    `correct_index: null` with it); `round_id: null` and `year_reported:
    null` clear those. The company of a question and its review status
    cannot be changed here.
    """

    round_id: UUID | None = None
    topic: Topic | None = None
    kind: QuestionKind | None = None
    difficulty: Difficulty | None = None
    year_reported: Year | None = None
    source_url: SourceUrl | None = None
    source_name: SourceName | None = None
    prompt: Prompt | None = None
    options: Options | None = None
    correct_index: CorrectIndex | None = None
    model_answer: AnswerText | None = None
    working: AnswerText | None = None
    verified: bool | None = None

    _https = field_validator("source_url")(_https)

    @model_validator(mode="after")
    def _sent(self) -> UpdateQuestion:
        _sent_not_null(self, frozenset({"round_id", "year_reported", "options", "correct_index"}))
        return self


class UpdateCompany(RequestModel):
    """Only the fields that are sent change. The slug and the review status
    cannot be changed here. `tips` is the whole list, one tip per entry."""

    name: Name | None = None
    about: Annotated[str, Field(max_length=MAX_ABOUT)] | None = None
    hiring_process: Annotated[str, Field(max_length=MAX_HIRING_PROCESS)] | None = None
    tips: Annotated[list[TipLine], Field(max_length=MAX_TIP_LINES)] | None = None
    source_url: SourceUrl | None = None
    checked_on: date | None = None

    _https = field_validator("source_url")(_https)

    @field_validator("tips")
    @classmethod
    def _tips(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        tips = [" ".join(tip.split()) for tip in value]
        if len("\n".join(tips)) > MAX_TIPS:
            raise ValueError(f"the tips must be {MAX_TIPS} characters or fewer in all")
        return tips

    @model_validator(mode="after")
    def _sent(self) -> UpdateCompany:
        _sent_not_null(self, frozenset())
        return self


class UpdateRound(RequestModel):
    """Only the fields that are sent change. `duration_minutes: null` clears
    it. `sections` is the whole list."""

    name: Name | None = None
    position: Annotated[int, Field(ge=1, le=MAX_ROUNDS)] | None = None
    description: Annotated[str, Field(max_length=MAX_ROUND_DESCRIPTION)] | None = None
    format: Annotated[str, Field(max_length=MAX_ROUND_FORMAT)] | None = None
    duration_minutes: Annotated[int, Field(ge=1, le=MAX_DURATION_MINUTES)] | None = None
    sections: Annotated[list[Section], Field(max_length=MAX_SECTIONS)] | None = None
    source_url: SourceUrl | None = None
    checked_on: date | None = None

    _https = field_validator("source_url")(_https)

    @model_validator(mode="after")
    def _sent(self) -> UpdateRound:
        _sent_not_null(self, frozenset({"duration_minutes"}))
        return self


# ---------------------------------------------------------------------------
# Reading
# ---------------------------------------------------------------------------
_REVIEW_COLUMNS = """
    {t}.status, rb.full_name as reviewed_by_name, {t}.reviewed_at, {t}.review_note,
    {t}.edited_at is not null as edited, eb.full_name as edited_by_name, {t}.edited_at,
    {t}.created_at, {t}.updated_at
"""
_REVIEWERS = """
    left join app.profiles rb on rb.id = {t}.reviewed_by
    left join app.profiles eb on eb.id = {t}.edited_by
"""

_QUESTION_SELECT = """
    select q.id, q.company_id, c.slug as company_slug, c.name as company_name,
           c.status as company_status, q.round_id, r.name as round_name,
           r.status as round_status, q.topic, q.kind, q.difficulty, q.year_reported,
           q.source_url, q.source_name, q.prompt, q.options, q.correct_index,
           q.model_answer, q.working, q.verified,
    """ + _REVIEW_COLUMNS.format(t="q")
_QUESTION_FROM = """
    from app.questions q
    left join app.companies c on c.id = q.company_id
    left join app.company_rounds r on r.id = q.round_id
"""
_QUESTION_FILTER = """
    where ($1::app.review_status is null or q.status = $1::app.review_status)
      and ($2::uuid is null or q.company_id = $2::uuid)
      and (not $3::boolean or q.company_id is null)
      and ($4::app.question_kind is null or q.kind = $4::app.question_kind)
      and ($5::app.difficulty is null or q.difficulty = $5::app.difficulty)
      and ($6::boolean is null or q.verified = $6::boolean)
      and ($7::text is null or q.prompt ilike $7 or q.topic ilike $7 or q.source_name ilike $7)
"""
# The queue: oldest first; rows of one import in a steady, readable order.
_QUESTION_ORDER = " order by q.created_at, c.name nulls last, q.kind, lower(q.topic), q.id"

_ROUND_SELECT = """
    select r.id, r.company_id, c.slug as company_slug, c.name as company_name,
           c.status as company_status, r.position, r.name, r.description, r.format,
           r.duration_minutes, r.sections, r.source_url, r.checked_on,
           (select count(*) from app.questions q where q.round_id = r.id) as question_count,
    """ + _REVIEW_COLUMNS.format(t="r")  # noqa: S608 - fixed fragments
_ROUND_FROM = " from app.company_rounds r join app.companies c on c.id = r.company_id"
_ROUND_FILTER = """
    where ($1::app.review_status is null or r.status = $1::app.review_status)
      and ($2::uuid is null or r.company_id = $2::uuid)
"""
_ROUND_ORDER = " order by c.name, r.position, lower(r.name), r.id"

_COMPANY_SELECT = """
    select c.id, c.slug, c.name, c.about, c.hiring_process, c.tips, c.source_url,
           c.checked_on,
           (select coalesce(jsonb_object_agg(s.status, s.n), '{}'::jsonb)
            from (select r.status::text as status, count(*) as n from app.company_rounds r
                  where r.company_id = c.id group by r.status) s) as rounds,
           (select coalesce(jsonb_object_agg(s.status, s.n), '{}'::jsonb)
            from (select q.status::text as status, count(*) as n from app.questions q
                  where q.company_id = c.id group by q.status) s) as questions,
    """ + _REVIEW_COLUMNS.format(t="c")  # noqa: S608 - fixed fragments
_COMPANY_FROM = " from app.companies c"
_COMPANY_FILTER = """
    where ($1::app.review_status is null or c.status = $1::app.review_status)
      and ($2::text is null or c.name ilike $2 or c.slug ilike $2)
"""
_COMPANY_ORDER = " order by lower(c.name), c.id"


def _question(row: asyncpg.Record) -> StaffQuestion:
    data = dict(row)
    data.update(
        _visibility(
            data["status"], data["company_status"], has_company=data["company_id"] is not None
        )
    )
    return StaffQuestion(**data)


def _round(row: asyncpg.Record) -> StaffRound:
    data = dict(row)
    data.update(_visibility(data["status"], data["company_status"], has_company=True))
    return StaffRound(**data)


def _company_data(row: asyncpg.Record) -> dict[str, Any]:
    data = dict(row)
    data["tips"] = lines_of(data["tips"])
    data.update(_visibility(data["status"], None, has_company=False))
    return data


async def _one_question(ctx: Ctx, question_id: UUID) -> StaffQuestion:
    row = await ctx.db.fetchrow(
        _QUESTION_SELECT + _QUESTION_FROM + _REVIEWERS.format(t="q") + " where q.id = $1",
        question_id,
    )
    if row is None:
        raise not_found("Question not found.")
    return _question(row)


async def _one_round(ctx: Ctx, round_id: UUID) -> StaffRound:
    row = await ctx.db.fetchrow(
        _ROUND_SELECT + _ROUND_FROM + _REVIEWERS.format(t="r") + " where r.id = $1", round_id
    )
    if row is None:
        raise not_found("Round not found.")
    return _round(row)


async def _one_company(ctx: Ctx, company_id: UUID) -> StaffCompanyDetail:
    row = await ctx.db.fetchrow(
        _COMPANY_SELECT + _COMPANY_FROM + _REVIEWERS.format(t="c") + " where c.id = $1",
        company_id,
    )
    if row is None:
        raise not_found("Company not found.")
    rounds = await ctx.db.fetch(
        _ROUND_SELECT
        + _ROUND_FROM
        + _REVIEWERS.format(t="r")
        + " where r.company_id = $1"
        + _ROUND_ORDER,
        company_id,
    )
    return StaffCompanyDetail(**_company_data(row), round_list=[_round(r) for r in rounds])


@router.get(
    f"{STAFF}/counts",
    response_model=QuestionBankCounts,
    responses=error_responses(401, 403),
    summary="How many companies, rounds and questions are in each state",
)
async def question_bank_counts(ctx: StaffDep) -> QuestionBankCounts:
    rows = await ctx.db.fetch(
        """
        select 'companies' as what, status::text as status, count(*) as n
        from app.companies group by status
        union all
        select 'rounds', status::text, count(*) from app.company_rounds group by status
        union all
        select 'questions', status::text, count(*) from app.questions group by status
        union all
        select 'hidden', 'approved', count(*)
        from app.questions q join app.companies c on c.id = q.company_id
        where q.status = 'approved' and c.status <> 'approved'
        """
    )
    counts: dict[str, dict[str, int]] = {"companies": {}, "rounds": {}, "questions": {}}
    hidden = 0
    for r in rows:
        if r["what"] == "hidden":
            hidden = r["n"]
        else:
            counts[r["what"]][r["status"]] = r["n"]
    return QuestionBankCounts(
        companies=StatusCounts(**counts["companies"]),
        rounds=StatusCounts(**counts["rounds"]),
        questions=StatusCounts(**counts["questions"]),
        questions_hidden_by_company=hidden,
    )


# ---------------------------------------------------------------------------
# Questions
# ---------------------------------------------------------------------------
@router.get(
    f"{STAFF}/questions",
    response_model=StaffQuestionPage,
    responses=error_responses(401, 403, 422),
    summary="The review queue: questions in any state, with answers",
)
async def staff_list_questions(
    ctx: StaffDep,
    limit: LimitParam = 25,
    offset: OffsetParam = 0,
    status: StatusParam = None,
    company_id: Annotated[UUID | None, Query()] = None,
    general_only: Annotated[
        bool, Query(description="Only questions that belong to no company")
    ] = False,
    kind: Annotated[QuestionKind | None, Query()] = None,
    difficulty: Annotated[Difficulty | None, Query()] = None,
    verified: Annotated[
        bool | None, Query(description="true: answer checked by calculation; false: not")
    ] = None,
    q: SearchParam = None,
) -> StaffQuestionPage:
    args = (status, company_id, general_only, kind, difficulty, verified, _like(q))
    rows = await ctx.db.fetch(
        _QUESTION_SELECT
        + _QUESTION_FROM
        + _REVIEWERS.format(t="q")
        + _QUESTION_FILTER
        + _QUESTION_ORDER
        + " limit $8 offset $9",
        *args,
        limit,
        offset,
    )
    total: int = await ctx.db.fetchval(
        "select count(*) from app.questions q" + _QUESTION_FILTER,  # noqa: S608
        *args,
    )
    return StaffQuestionPage(
        label=QUESTION_LABEL,
        items=[_question(r) for r in rows],
        page=PageMeta(total=total, limit=limit, offset=offset),
    )


@router.post(
    f"{STAFF}/questions",
    response_model=StaffQuestion,
    status_code=201,
    responses=error_responses(401, 403, 409, 422),
    summary="Add one question by hand, as a draft",
)
async def staff_create_question(body: CreateQuestion, ctx: StaffDep) -> StaffQuestion:
    if body.company_id is not None and not await ctx.db.fetchval(
        "select true from app.companies where id = $1", body.company_id
    ):
        raise _invalid("company_id", "This company does not exist.")
    if body.round_id is not None and not await ctx.db.fetchval(
        "select true from app.company_rounds where id = $1 and company_id = $2",
        body.round_id,
        body.company_id,
    ):
        raise _invalid("round_id", "This round does not belong to the company.")
    try:
        async with ctx.db.transaction():
            question_id: UUID = await ctx.db.fetchval(
                """
                insert into app.questions
                  (company_id, round_id, topic, kind, difficulty, year_reported, source_url,
                   source_name, prompt, options, correct_index, model_answer, working, verified)
                values ($1, $2, $3, $4::app.question_kind, $5::app.difficulty, $6, $7, $8, $9,
                        $10::jsonb, $11, $12, $13, $14)
                returning id
                """,
                body.company_id,
                body.round_id,
                body.topic,
                body.kind,
                body.difficulty,
                body.year_reported,
                body.source_url,
                body.source_name,
                body.prompt,
                body.options,
                body.correct_index,
                body.model_answer,
                body.working,
                body.verified,
            )
    except asyncpg.UniqueViolationError:
        raise conflict(
            "question_exists", "This question is already in the bank for this company."
        ) from None
    await ctx.audit(
        "question_bank.question_created",
        entity_type="question",
        entity_id=question_id,
        details={"kind": body.kind, "has_company": body.company_id is not None},
    )
    return await _one_question(ctx, question_id)


@router.post(
    f"{STAFF}/questions/review",
    response_model=ReviewResult,
    responses=error_responses(401, 403, 404, 422),
    summary="Approve, reject or send questions back to draft",
)
async def staff_review_questions(body: Review, ctx: StaffDep) -> ReviewResult:
    return await _review(ctx, "question", body)


@router.get(
    f"{STAFF}/questions/{{question_id}}",
    response_model=StaffQuestion,
    responses=error_responses(401, 403, 404, 422),
    summary="One question with its answer and review history",
)
async def staff_get_question(question_id: UUID, ctx: StaffDep) -> StaffQuestion:
    return await _one_question(ctx, question_id)


_QUESTION_COLUMNS: Final = (
    "round_id",
    "topic",
    "kind",
    "difficulty",
    "year_reported",
    "source_url",
    "source_name",
    "prompt",
    "options",
    "correct_index",
    "model_answer",
    "working",
    "verified",
)


@router.patch(
    f"{STAFF}/questions/{{question_id}}",
    response_model=StaffQuestion,
    responses=error_responses(401, 403, 404, 422),
    summary="Edit a question (its status does not change)",
)
async def staff_update_question(
    question_id: UUID, body: UpdateQuestion, ctx: StaffDep
) -> StaffQuestion:
    current = await ctx.db.fetchrow(
        "select company_id, round_id, topic, kind, difficulty, year_reported, source_url, "
        "source_name, prompt, options, correct_index, model_answer, working, verified "
        "from app.questions where id = $1 for update",
        question_id,
    )
    if current is None:
        raise not_found("Question not found.")
    sent = body.model_fields_set
    merged = {name: current[name] for name in _QUESTION_COLUMNS}
    merged.update({name: getattr(body, name) for name in sent})
    if "options" in sent and body.options is None and "correct_index" not in sent:
        # An open question has no correct option.
        merged["correct_index"] = None
    problem = correct_index_problem(merged["options"], merged["correct_index"])
    if problem is not None:
        raise _invalid("correct_index", problem)
    if merged["round_id"] is not None and not await ctx.db.fetchval(
        "select true from app.company_rounds where id = $1 and company_id is not distinct from $2",
        merged["round_id"],
        current["company_id"],
    ):
        raise _invalid("round_id", "This round does not belong to the company of the question.")
    await ctx.db.execute(
        """
        update app.questions
        set round_id = $2, topic = $3, kind = $4::app.question_kind,
            difficulty = $5::app.difficulty, year_reported = $6, source_url = $7,
            source_name = $8, prompt = $9, options = $10::jsonb, correct_index = $11,
            model_answer = $12, working = $13, verified = $14
        where id = $1
        """,
        question_id,
        *(merged[name] for name in _QUESTION_COLUMNS),
    )
    await ctx.audit(
        "question_bank.question_updated",
        entity_type="question",
        entity_id=question_id,
        details={"fields": sorted(sent)},
    )
    return await _one_question(ctx, question_id)


@router.delete(
    f"{ADMIN}/questions/{{question_id}}",
    status_code=204,
    responses=error_responses(401, 403, 404, 422),
    summary="Delete a question and the marks students made on it",
)
async def admin_delete_question(question_id: UUID, ctx: AdminDep) -> Response:
    deleted = await ctx.db.execute("delete from app.questions where id = $1", question_id)
    if deleted != "DELETE 1":
        raise not_found("Question not found.")
    await ctx.audit("question_bank.question_deleted", entity_type="question", entity_id=question_id)
    return Response(status_code=204)


# ---------------------------------------------------------------------------
# Companies
# ---------------------------------------------------------------------------
@router.get(
    f"{STAFF}/companies",
    response_model=StaffCompanyPage,
    responses=error_responses(401, 403, 422),
    summary="Companies in any state, with how many rounds and questions each has",
)
async def staff_list_companies(
    ctx: StaffDep,
    limit: LimitParam = 25,
    offset: OffsetParam = 0,
    status: StatusParam = None,
    q: SearchParam = None,
) -> StaffCompanyPage:
    args = (status, _like(q))
    rows = await ctx.db.fetch(
        _COMPANY_SELECT
        + _COMPANY_FROM
        + _REVIEWERS.format(t="c")
        + _COMPANY_FILTER
        + _COMPANY_ORDER
        + " limit $3 offset $4",
        *args,
        limit,
        offset,
    )
    total: int = await ctx.db.fetchval("select count(*)" + _COMPANY_FROM + _COMPANY_FILTER, *args)
    return StaffCompanyPage(
        items=[StaffCompany(**_company_data(r)) for r in rows],
        page=PageMeta(total=total, limit=limit, offset=offset),
    )


@router.post(
    f"{STAFF}/companies/review",
    response_model=ReviewResult,
    responses=error_responses(401, 403, 404, 422),
    summary="Approve, reject or send companies back to draft",
)
async def staff_review_companies(body: Review, ctx: StaffDep) -> ReviewResult:
    return await _review(ctx, "company", body)


@router.get(
    f"{STAFF}/companies/{{company_id}}",
    response_model=StaffCompanyDetail,
    responses=error_responses(401, 403, 404, 422),
    summary="One company with all its rounds",
)
async def staff_get_company(company_id: UUID, ctx: StaffDep) -> StaffCompanyDetail:
    return await _one_company(ctx, company_id)


@router.patch(
    f"{STAFF}/companies/{{company_id}}",
    response_model=StaffCompanyDetail,
    responses=error_responses(401, 403, 404, 422),
    summary="Edit a company guide (its status does not change)",
)
async def staff_update_company(
    company_id: UUID, body: UpdateCompany, ctx: StaffDep
) -> StaffCompanyDetail:
    updated = await ctx.db.execute(
        """
        update app.companies
        set name = coalesce($2, name), about = coalesce($3, about),
            hiring_process = coalesce($4, hiring_process), tips = coalesce($5, tips),
            source_url = coalesce($6, source_url), checked_on = coalesce($7::date, checked_on)
        where id = $1
        """,
        company_id,
        body.name,
        body.about,
        body.hiring_process,
        None if body.tips is None else "\n".join(body.tips),
        body.source_url,
        body.checked_on,
    )
    if updated != "UPDATE 1":
        raise not_found("Company not found.")
    await ctx.audit(
        "question_bank.company_updated",
        entity_type="company",
        entity_id=company_id,
        details={"fields": sorted(body.model_fields_set)},
    )
    return await _one_company(ctx, company_id)


@router.delete(
    f"{ADMIN}/companies/{{company_id}}",
    status_code=204,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Delete a company with its rounds (and, with force, its questions)",
)
async def admin_delete_company(
    company_id: UUID,
    ctx: AdminDep,
    force: Annotated[
        bool, Query(description="Also delete every question of the company, and students' marks")
    ] = False,
) -> Response:
    row = await ctx.db.fetchrow(
        """
        select (select count(*) from app.company_rounds r where r.company_id = c.id) as rounds,
               (select count(*) from app.questions q where q.company_id = c.id) as questions
        from app.companies c where c.id = $1 for update of c
        """,
        company_id,
    )
    if row is None:
        raise not_found("Company not found.")
    if row["questions"] and not force:
        raise conflict(
            "company_has_questions",
            "This company still has questions. Deleting it deletes them too. "
            "Reject the company to hide it, or confirm to delete everything.",
        )
    await ctx.db.execute("delete from app.companies where id = $1", company_id)
    await ctx.audit(
        "question_bank.company_deleted",
        entity_type="company",
        entity_id=company_id,
        details={"rounds": row["rounds"], "questions": row["questions"], "force": force},
    )
    return Response(status_code=204)


# ---------------------------------------------------------------------------
# Rounds
# ---------------------------------------------------------------------------
@router.get(
    f"{STAFF}/rounds",
    response_model=StaffRoundPage,
    responses=error_responses(401, 403, 422),
    summary="Rounds in any state",
)
async def staff_list_rounds(
    ctx: StaffDep,
    limit: LimitParam = 25,
    offset: OffsetParam = 0,
    status: StatusParam = None,
    company_id: Annotated[UUID | None, Query()] = None,
) -> StaffRoundPage:
    args = (status, company_id)
    rows = await ctx.db.fetch(
        _ROUND_SELECT
        + _ROUND_FROM
        + _REVIEWERS.format(t="r")
        + _ROUND_FILTER
        + _ROUND_ORDER
        + " limit $3 offset $4",
        *args,
        limit,
        offset,
    )
    total: int = await ctx.db.fetchval("select count(*)" + _ROUND_FROM + _ROUND_FILTER, *args)
    return StaffRoundPage(
        items=[_round(r) for r in rows],
        page=PageMeta(total=total, limit=limit, offset=offset),
    )


@router.post(
    f"{STAFF}/rounds/review",
    response_model=ReviewResult,
    responses=error_responses(401, 403, 404, 422),
    summary="Approve, reject or send rounds back to draft",
)
async def staff_review_rounds(body: Review, ctx: StaffDep) -> ReviewResult:
    return await _review(ctx, "round", body)


@router.get(
    f"{STAFF}/rounds/{{round_id}}",
    response_model=StaffRound,
    responses=error_responses(401, 403, 404, 422),
    summary="One round",
)
async def staff_get_round(round_id: UUID, ctx: StaffDep) -> StaffRound:
    return await _one_round(ctx, round_id)


@router.patch(
    f"{STAFF}/rounds/{{round_id}}",
    response_model=StaffRound,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Edit a round (its status does not change)",
)
async def staff_update_round(round_id: UUID, body: UpdateRound, ctx: StaffDep) -> StaffRound:
    sent = body.model_fields_set
    sections = None if body.sections is None else [s.model_dump() for s in body.sections]
    try:
        async with ctx.db.transaction():
            updated = await ctx.db.execute(
                """
                update app.company_rounds
                set name = coalesce($2, name), position = coalesce($3, position),
                    description = coalesce($4, description), format = coalesce($5, format),
                    duration_minutes = case when $6::boolean then $7::integer
                                            else duration_minutes end,
                    sections = coalesce($8::jsonb, sections),
                    source_url = coalesce($9, source_url),
                    checked_on = coalesce($10::date, checked_on)
                where id = $1
                """,
                round_id,
                body.name,
                body.position,
                body.description,
                body.format,
                "duration_minutes" in sent,
                body.duration_minutes,
                sections,
                body.source_url,
                body.checked_on,
            )
    except asyncpg.UniqueViolationError:
        raise conflict(
            "round_name_taken", "Another round of this company already has that name."
        ) from None
    if updated != "UPDATE 1":
        raise not_found("Round not found.")
    await ctx.audit(
        "question_bank.round_updated",
        entity_type="company_round",
        entity_id=round_id,
        details={"fields": sorted(sent)},
    )
    return await _one_round(ctx, round_id)


@router.delete(
    f"{ADMIN}/rounds/{{round_id}}",
    status_code=204,
    responses=error_responses(401, 403, 404, 422),
    summary="Delete a round; its questions stay, without a round",
)
async def admin_delete_round(round_id: UUID, ctx: AdminDep) -> Response:
    questions: int = await ctx.db.fetchval(
        "select count(*) from app.questions where round_id = $1", round_id
    )
    deleted = await ctx.db.execute("delete from app.company_rounds where id = $1", round_id)
    if deleted != "DELETE 1":
        raise not_found("Round not found.")
    await ctx.audit(
        "question_bank.round_deleted",
        entity_type="company_round",
        entity_id=round_id,
        details={"questions_left_without_round": questions},
    )
    return Response(status_code=204)


# ---------------------------------------------------------------------------
# Review
# ---------------------------------------------------------------------------
ReviewKind = Literal["question", "company", "round"]

# kind -> (database function, audit action, entity type, "still hidden" count)
_REVIEWS: Final[dict[str, tuple[str, str, str, str | None]]] = {
    "question": (
        "select app.review_questions($1::uuid[], $2::app.review_status, $3)",
        "question_bank.questions_reviewed",
        "question",
        "select count(*) from app.questions q join app.companies c on c.id = q.company_id "
        "where q.id = any($1::uuid[]) and c.status <> 'approved'",
    ),
    "company": (
        "select app.review_companies($1::uuid[], $2::app.review_status, $3)",
        "question_bank.companies_reviewed",
        "company",
        None,
    ),
    "round": (
        "select app.review_rounds($1::uuid[], $2::app.review_status, $3)",
        "question_bank.rounds_reviewed",
        "company_round",
        "select count(*) from app.company_rounds r join app.companies c on c.id = r.company_id "
        "where r.id = any($1::uuid[]) and c.status <> 'approved'",
    ),
}


async def _review(ctx: Ctx, kind: ReviewKind, body: Review) -> ReviewResult:
    """The database stamps the reviewer and the time. 404 (and no change at
    all) when one of the ids does not exist."""
    call, action, entity_type, hidden_sql = _REVIEWS[kind]
    updated: int = await ctx.db.fetchval(call, body.ids, body.status, body.note)
    hidden = 0
    if hidden_sql is not None and body.status == "approved":
        hidden = await ctx.db.fetchval(hidden_sql, body.ids)
    await ctx.audit(
        action,
        entity_type=entity_type,
        entity_id=body.ids[0] if len(body.ids) == 1 else None,
        details={
            "status": body.status,
            "count": updated,
            "ids": [str(i) for i in body.ids],
            "has_note": bool(body.note),
        },
    )
    return ReviewResult(status=body.status, updated=updated, hidden_by_company=hidden)


# ---------------------------------------------------------------------------
# Import
# ---------------------------------------------------------------------------
class ImportFile(RequestModel):
    # Shown back in the report, so a refused row can be found in its file.
    name: Annotated[str, Field(min_length=1, max_length=120)]
    # The decoded JSON of the file: {"company": {...}, "questions": [...]}
    # or {"companies": [...], "questions": [...]}.
    content: dict[str, Any]


class ImportRequest(RequestModel):
    """`dry_run: true` checks everything and reports exactly what an import
    would do, and writes nothing."""

    dry_run: bool = False
    files: list[ImportFile] = Field(min_length=1, max_length=MAX_IMPORT_FILES)


class ImportFileSummary(ResponseModel):
    name: str
    # Rows found in the file, before checking.
    companies: int
    rounds: int
    questions: int


class RefusedRow(ResponseModel):
    """A row the checks refused before anything reached the database."""

    file: str
    type: Literal["file", "company", "round", "question"]
    # Position in its list in the file, counting from 1 (a round: inside its
    # company); null for the file as a whole.
    index: int | None
    reason: str


class ImportCounts(ResponseModel):
    inserted: int
    updated: int
    unchanged: int
    # Approved, rejected or edited by a reviewer: left exactly as it is.
    protected: int
    skipped: int


class ImportQuestionCounts(ImportCounts):
    # Imported, but its round name matched no round of the company.
    round_not_found: int


class SkippedRow(ResponseModel):
    """A row the database skipped."""

    type: str
    ref: str
    reason: str


class ImportResult(ResponseModel):
    dry_run: bool
    # true: every row of every file was accepted.
    clean: bool
    files: list[ImportFileSummary]
    refused: list[RefusedRow]
    companies: ImportCounts
    rounds: ImportCounts
    questions: ImportQuestionCounts
    problems: list[SkippedRow]


@router.post(
    f"{ADMIN}/import",
    response_model=ImportResult,
    responses=error_responses(401, 403, 413, 422),
    summary="Import researched companies and questions, all as drafts",
)
async def admin_import_question_bank(body: ImportRequest, ctx: AdminDep) -> ImportResult:
    """Repeatable: importing the same files again changes nothing, and a row
    that was approved, rejected or edited is never touched. A row that breaks
    a rule is left out and listed; the rest still loads. The whole request is
    limited to 1 MB.
    """
    checked = check_documents([(f.name, f.content) for f in body.files])
    if len(checked.companies) > MAX_COMPANIES or len(checked.questions) > MAX_QUESTIONS:
        raise _invalid(
            "files",
            f"At most {MAX_COMPANIES} companies and {MAX_QUESTIONS} questions per import.",
        )
    # A savepoint: a dry run does the whole import for real, reads the
    # database's own report, and is then rolled back. Nothing is written.
    savepoint = ctx.db.transaction()
    await savepoint.start()
    result: dict[str, Any] = await ctx.db.fetchval(
        "select app.import_question_bank($1::jsonb)", checked.payload()
    )
    if body.dry_run:
        await savepoint.rollback()
    else:
        await savepoint.commit()
        await ctx.audit(
            "question_bank.imported",
            details={
                "files": len(body.files),
                "refused": len(checked.problems),
                "companies": result["companies"],
                "rounds": result["rounds"],
                "questions": result["questions"],
            },
        )
    skipped = sum(result[part]["skipped"] for part in ("companies", "rounds", "questions"))
    summaries = []
    for f in body.files:
        companies, rounds, questions = count_rows(f.content)
        summaries.append(
            ImportFileSummary(name=f.name, companies=companies, rounds=rounds, questions=questions)
        )
    return ImportResult(
        dry_run=body.dry_run,
        clean=not checked.problems and not skipped and not result["problems"],
        files=summaries,
        refused=[RefusedRow(**p.as_dict()) for p in checked.problems],
        companies=ImportCounts(**result["companies"]),
        rounds=ImportCounts(**result["rounds"]),
        questions=ImportQuestionCounts(**result["questions"]),
        problems=[SkippedRow(**p) for p in result["problems"]],
    )
