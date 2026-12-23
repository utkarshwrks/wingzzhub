"""Company guides and the question bank, as students see them.

Two features, switched on separately by the admin:

- `companies`      `/companies...`      the guide to each company's hiring process;
- `question_bank`  `/question-bank...`  the questions, their answers and the
                                        caller's own marks.

Everything here is content a trainer or an admin has approved. A company, a
round or a question that is a draft or was rejected does not exist as far as
these routes are concerned: it is in no list, no count and no filter, and its
id answers 404 exactly like an id that was never issued. Row-level security
says the same thing in the database; the SQL below also says it in so many
words, because staff use these routes too and must get the student's view.

A question never carries its answer in a list. The answer comes from the
reveal call, one question at a time, and the reveal is recorded.

Questions are "reported by candidates and preparation sites — not official".
Every response that carries questions repeats that label, so every screen
shows the same wording.
"""

from __future__ import annotations

from datetime import date
from typing import Annotated, Any, cast
from uuid import UUID

from fastapi import APIRouter, Path, Query
from pydantic import model_validator

from app.auth.context import Ctx, CtxDep, DeviceDep, FeatureDep
from app.core.errors import error_responses, not_found
from app.core.question_bank import (
    DIFFICULTIES,
    QUESTION_KINDS,
    QUESTION_LABEL,
    Difficulty,
    QuestionKind,
    lines_of,
)
from app.core.schemas import RequestModel, ResponseModel

router = APIRouter(tags=["Companies and question bank"])

# Like courses, quizzes and AI practice: a student reads the company guides
# and the question bank only from the device their account is active on.
# Staff are not bound to a device.
_COMPANIES = [FeatureDep("companies"), DeviceDep]
_QUESTION_BANK = [FeatureDep("question_bank"), DeviceDep]

ABOUT_PREVIEW = 300
MAX_QUESTION_PAGE = 50

CompanySlug = Annotated[str, Path(min_length=1, max_length=60, pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$")]

# A question students may see: approved, and so is its company if it has one.
# app.company_is_approved answers for any caller, also one without the
# `companies` feature, who cannot read app.companies directly.
_VISIBLE = """
    q.status = 'approved'
    and (q.company_id is null or app.company_is_approved(q.company_id))
"""


# ---------------------------------------------------------------------------
# Companies
# ---------------------------------------------------------------------------
class CompanySummary(ResponseModel):
    slug: str
    name: str
    # The first few lines of the overview; the whole text is on the company's page.
    about: str
    round_count: int
    # null when the question bank is not open to the caller.
    question_count: int | None


class CompanyList(ResponseModel):
    items: list[CompanySummary]


class RoundSection(ResponseModel):
    name: str
    questions: int | None = None
    minutes: int | None = None


class CompanyRound(ResponseModel):
    id: UUID
    position: int
    name: str
    description: str
    format: str
    duration_minutes: int | None
    sections: list[RoundSection]
    # Where this was read, and when. Timings and section counts change from
    # drive to drive; the page shows the date.
    source_url: str
    checked_on: date


class CompanyDetail(ResponseModel):
    slug: str
    name: str
    about: str
    hiring_process: str
    tips: list[str]
    source_url: str
    checked_on: date
    rounds: list[CompanyRound]
    # null when the question bank is not open to the caller.
    question_count: int | None


def _preview(text: str) -> str:
    text = " ".join(text.split())
    if len(text) <= ABOUT_PREVIEW:
        return text
    return text[:ABOUT_PREVIEW].rsplit(" ", 1)[0].rstrip(" ,;:.") + "…"


async def _has_question_bank(ctx: Ctx) -> bool:
    return bool(await ctx.db.fetchval("select app.feature_allowed('question_bank')"))


@router.get(
    "/companies",
    response_model=CompanyList,
    responses=error_responses(401, 403),
    summary="Approved company guides",
    dependencies=_COMPANIES,
)
async def list_companies(ctx: CtxDep) -> CompanyList:
    """Approved companies by name, for everyone, staff included."""
    rows = await ctx.db.fetch(
        """
        select c.slug, c.name, c.about,
               (select count(*) from app.company_rounds r
                where r.company_id = c.id and r.status = 'approved') as round_count,
               case when $1::boolean then
                 (select count(*) from app.questions q
                  where q.company_id = c.id and q.status = 'approved')
               end as question_count
        from app.companies c
        where c.status = 'approved'
        order by lower(c.name), c.id
        limit 500
        """,
        await _has_question_bank(ctx),
    )
    return CompanyList(
        items=[
            CompanySummary(
                slug=r["slug"],
                name=r["name"],
                about=_preview(r["about"]),
                round_count=r["round_count"],
                question_count=r["question_count"],
            )
            for r in rows
        ]
    )


@router.get(
    "/companies/{slug}",
    response_model=CompanyDetail,
    responses=error_responses(401, 403, 404, 422),
    summary="One approved company with its approved rounds",
    dependencies=_COMPANIES,
)
async def get_company(slug: CompanySlug, ctx: CtxDep) -> CompanyDetail:
    """404 for a company that does not exist and for one that is not approved."""
    company = await ctx.db.fetchrow(
        """
        select c.id, c.slug, c.name, c.about, c.hiring_process, c.tips, c.source_url,
               c.checked_on,
               case when $2::boolean then
                 (select count(*) from app.questions q
                  where q.company_id = c.id and q.status = 'approved')
               end as question_count
        from app.companies c
        where c.slug = $1 and c.status = 'approved'
        """,
        slug,
        await _has_question_bank(ctx),
    )
    if company is None:
        raise not_found("Company not found.")
    rounds = await ctx.db.fetch(
        """
        select r.id, r.position, r.name, r.description, r.format, r.duration_minutes,
               r.sections, r.source_url, r.checked_on
        from app.company_rounds r
        where r.company_id = $1 and r.status = 'approved'
        order by r.position, lower(r.name), r.id
        """,
        company["id"],
    )
    data = dict(company)
    data.pop("id")
    data["tips"] = lines_of(data["tips"])
    return CompanyDetail(**data, rounds=[CompanyRound(**dict(r)) for r in rounds])


# ---------------------------------------------------------------------------
# Question bank
# ---------------------------------------------------------------------------
class QuestionItem(ResponseModel):
    """A question without its answer. `has_answer` says there is one to reveal."""

    id: UUID
    # null for a general question that belongs to no company.
    company_slug: str | None
    company_name: str | None
    # null when the question has no round, or its round is not approved.
    round_id: UUID | None
    round_name: str | None
    topic: str
    kind: QuestionKind
    difficulty: Difficulty
    year_reported: int | None
    source_url: str
    source_name: str
    # Plain text. May contain line breaks (pseudocode): show them as they are.
    prompt: str
    # null for an open question (HR, essay, coding).
    options: list[str] | None
    has_answer: bool
    # true: the stated answer was recomputed and checked by calculation.
    verified: bool
    # The caller's own marks.
    known: bool
    bookmarked: bool
    revealed: bool


class QuestionPage(ResponseModel):
    # Shown with every question, word for word.
    label: str
    items: list[QuestionItem]
    # Pass as `after` to get the next page; null on the last page.
    next_after: UUID | None


class QuestionAnswer(ResponseModel):
    question_id: UUID
    label: str
    # Position of the correct option, counting from 0; null for an open question.
    correct_index: int | None
    model_answer: str
    working: str
    verified: bool


class SetQuestionProgress(RequestModel):
    """Send `known`, `bookmarked` or both. A mark that is left out is not changed."""

    known: bool | None = None
    bookmarked: bool | None = None

    @model_validator(mode="after")
    def _something(self) -> SetQuestionProgress:
        if self.known is None and self.bookmarked is None:
            raise ValueError("send known, bookmarked or both")
        return self


class QuestionProgress(ResponseModel):
    question_id: UUID
    known: bool
    bookmarked: bool
    revealed: bool


class FilterRound(ResponseModel):
    id: UUID
    name: str
    question_count: int


class FilterCompany(ResponseModel):
    slug: str
    name: str
    question_count: int
    rounds: list[FilterRound]


class FilterTopic(ResponseModel):
    topic: str
    question_count: int


class FilterKind(ResponseModel):
    kind: QuestionKind
    question_count: int


class FilterDifficulty(ResponseModel):
    difficulty: Difficulty
    question_count: int


class QuestionFilters(ResponseModel):
    """Only values that at least one visible question has."""

    label: str
    total: int
    # Questions that belong to no company (`general_only=true`).
    general_count: int
    companies: list[FilterCompany]
    topics: list[FilterTopic]
    kinds: list[FilterKind]
    difficulties: list[FilterDifficulty]


class SummaryCompany(ResponseModel):
    slug: str
    name: str
    question_count: int


class QuestionBankSummary(ResponseModel):
    label: str
    total: int
    general_count: int
    companies: list[SummaryCompany]
    # The caller's own marks, on questions that are visible now.
    revealed: int
    known: int
    bookmarked: int


@router.get(
    "/question-bank/questions",
    response_model=QuestionPage,
    responses=error_responses(401, 403, 422),
    summary="Approved questions, without answers, a page at a time",
    dependencies=_QUESTION_BANK,
)
async def list_bank_questions(
    ctx: CtxDep,
    company: Annotated[
        str | None,
        Query(
            min_length=1,
            max_length=60,
            pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$",
            description="Company slug",
        ),
    ] = None,
    round_id: Annotated[UUID | None, Query(description="A round of a company")] = None,
    topic: Annotated[
        str | None, Query(min_length=1, max_length=120, description="The whole topic")
    ] = None,
    kind: Annotated[QuestionKind | None, Query()] = None,
    difficulty: Annotated[Difficulty | None, Query()] = None,
    general_only: Annotated[
        bool, Query(description="Only questions that belong to no company")
    ] = False,
    bookmarked_only: Annotated[bool, Query(description="Only questions I bookmarked")] = False,
    after: Annotated[
        UUID | None, Query(description="`next_after` of the page before; omit for the first page")
    ] = None,
    limit: Annotated[int, Query(ge=1, le=MAX_QUESTION_PAGE, description="Page size (max 50)")] = 20,
) -> QuestionPage:
    """Ordered by id, so every question appears exactly once as you page.

    A company or a round that does not exist, or is not approved, gives an
    empty list, the same as one with no questions.
    """
    empty = QuestionPage(label=QUESTION_LABEL, items=[], next_after=None)
    company_id: UUID | None = None
    if company is not None:
        company_id = await _company_id(ctx, company)
        if company_id is None:
            return empty

    async def page(start: UUID | None, size: int) -> list[Any]:
        return await ctx.db.fetch(
            """
            select * from app.list_questions(
              p_company => $1, p_round => $2, p_topic => $3,
              p_kind => $4::app.question_kind, p_difficulty => $5::app.difficulty,
              p_after => $6, p_limit => $7, p_general_only => $8, p_bookmarked_only => $9)
            """,
            company_id,
            round_id,
            topic.strip() if topic else None,
            kind,
            difficulty,
            start,
            size,
            general_only,
            bookmarked_only,
        )

    rows = await page(after, limit)
    # The list names a round only when the round is approved. Asking by the id
    # of a round that is not must look like asking by an id that never existed.
    if round_id is not None and any(r["round_id"] is None for r in rows):
        return empty
    next_after: UUID | None = None
    if len(rows) == limit and await page(rows[-1]["id"], 1):
        next_after = rows[-1]["id"]
    return QuestionPage(
        label=QUESTION_LABEL,
        items=[QuestionItem(**dict(r)) for r in rows],
        next_after=next_after,
    )


async def _company_id(ctx: Ctx, slug: str) -> UUID | None:
    """The id of an approved company that has a visible question, by slug."""
    # A caller without the `companies` feature cannot read app.companies, so
    # the slug is matched through the questions' own list.
    for row in await _visible_companies(ctx):
        if row["slug"] == slug:
            company_id: UUID = row["id"]
            return company_id
    return None


async def _visible_companies(ctx: Ctx) -> list[dict[str, Any]]:
    """Approved companies with at least one visible question: id, slug, name, count."""
    counts = await ctx.db.fetch(
        f"""
        select q.company_id as id, count(*) as question_count
        from app.questions q
        where q.company_id is not null and {_VISIBLE}
        group by q.company_id
        """  # noqa: S608 - a fixed fragment, nothing from the request
    )
    if not counts:
        return []
    ids = [r["id"] for r in counts]
    names = {
        r["id"]: (r["slug"], r["name"])
        for r in await ctx.db.fetch(
            "select id, slug, name from app.companies where id = any($1::uuid[]) "
            "and status = 'approved'",
            ids,
        )
    }
    for company_id in ids:
        if company_id not in names:
            # Not readable directly (the `companies` feature is off for the
            # caller): the question list still names the company.
            row = await ctx.db.fetchrow(
                "select company_slug, company_name from app.list_questions("
                "p_company => $1, p_limit => 1)",
                company_id,
            )
            if row is not None and row["company_slug"] is not None:
                names[company_id] = (row["company_slug"], row["company_name"])
    found = [
        {
            "id": r["id"],
            "slug": names[r["id"]][0],
            "name": names[r["id"]][1],
            "question_count": r["question_count"],
        }
        for r in counts
        if r["id"] in names
    ]
    return sorted(found, key=lambda c: (c["name"].lower(), c["slug"]))


async def _visible_rounds(ctx: Ctx) -> dict[UUID, list[FilterRound]]:
    """Approved rounds that have a visible question, by company, in round order."""
    counts = await ctx.db.fetch(
        f"""
        select q.company_id, q.round_id, count(*) as question_count
        from app.questions q
        where q.round_id is not null and q.company_id is not null and {_VISIBLE}
        group by q.company_id, q.round_id
        """  # noqa: S608 - a fixed fragment, nothing from the request
    )
    if not counts:
        return {}
    known = {
        r["id"]: (r["position"], r["name"])
        for r in await ctx.db.fetch(
            "select id, position, name from app.company_rounds "
            "where id = any($1::uuid[]) and status = 'approved'",
            [r["round_id"] for r in counts],
        )
    }
    if not await ctx.db.fetchval("select app.feature_allowed('companies')"):
        # Rounds are not readable directly either; the question list names a
        # round only when it is approved.
        for r in counts:
            row = await ctx.db.fetchrow(
                "select round_name from app.list_questions(p_round => $1, p_limit => 1)",
                r["round_id"],
            )
            if row is not None and row["round_name"] is not None:
                known[r["round_id"]] = (0, row["round_name"])
    by_company: dict[UUID, list[tuple[int, FilterRound]]] = {}
    for r in counts:
        if r["round_id"] in known:
            position, name = known[r["round_id"]]
            by_company.setdefault(r["company_id"], []).append(
                (
                    position,
                    FilterRound(id=r["round_id"], name=name, question_count=r["question_count"]),
                )
            )
    return {
        company_id: [item for _, item in sorted(rounds, key=lambda p: (p[0], p[1].name.lower()))]
        for company_id, rounds in by_company.items()
    }


@router.get(
    "/question-bank/filters",
    response_model=QuestionFilters,
    responses=error_responses(401, 403),
    summary="What the question list can be filtered by",
    dependencies=_QUESTION_BANK,
)
async def question_filters(ctx: CtxDep) -> QuestionFilters:
    """Built from approved, visible questions only: a topic, a company or a
    round that exists only on drafts is not offered."""
    companies = await _visible_companies(ctx)
    rounds = await _visible_rounds(ctx)
    facets = await ctx.db.fetch(
        f"""
        select 'topic' as facet, min(q.topic) as value, count(*) as question_count
        from app.questions q where {_VISIBLE} group by lower(q.topic)
        union all
        select 'kind', q.kind::text, count(*)
        from app.questions q where {_VISIBLE} group by q.kind
        union all
        select 'difficulty', q.difficulty::text, count(*)
        from app.questions q where {_VISIBLE} group by q.difficulty
        union all
        select 'general', '', count(*)
        from app.questions q where q.company_id is null and {_VISIBLE}
        union all
        select 'total', '', count(*) from app.questions q where {_VISIBLE}
        """  # noqa: S608 - a fixed fragment, nothing from the request
    )
    by_facet: dict[str, dict[str, int]] = {}
    for r in facets:
        by_facet.setdefault(r["facet"], {})[r["value"]] = r["question_count"]
    topics = by_facet.get("topic", {})
    kinds = by_facet.get("kind", {})
    difficulties = by_facet.get("difficulty", {})
    return QuestionFilters(
        label=QUESTION_LABEL,
        total=by_facet.get("total", {}).get("", 0),
        general_count=by_facet.get("general", {}).get("", 0),
        companies=[
            FilterCompany(
                slug=c["slug"],
                name=c["name"],
                question_count=c["question_count"],
                rounds=rounds.get(c["id"], []),
            )
            for c in companies
        ],
        topics=[
            FilterTopic(topic=t, question_count=topics[t]) for t in sorted(topics, key=str.lower)
        ],
        kinds=[
            FilterKind(kind=cast(QuestionKind, k), question_count=kinds[k])
            for k in QUESTION_KINDS
            if k in kinds
        ],
        difficulties=[
            FilterDifficulty(difficulty=cast(Difficulty, d), question_count=difficulties[d])
            for d in DIFFICULTIES
            if d in difficulties
        ],
    )


@router.get(
    "/question-bank/summary",
    response_model=QuestionBankSummary,
    responses=error_responses(401, 403),
    summary="How many questions there are, and how far the caller has got",
    dependencies=_QUESTION_BANK,
)
async def question_bank_summary(ctx: CtxDep) -> QuestionBankSummary:
    companies = await _visible_companies(ctx)
    row = await ctx.db.fetchrow(
        f"""
        select count(*) as total,
               count(*) filter (where q.company_id is null) as general_count,
               count(*) filter (where g.revealed_count > 0) as revealed,
               count(*) filter (where g.known) as known,
               count(*) filter (where g.bookmarked) as bookmarked
        from app.questions q
        left join app.question_progress g on g.question_id = q.id and g.user_id = $1
        where {_VISIBLE}
        """,  # noqa: S608 - a fixed fragment, nothing from the request
        ctx.principal.user_id,
    )
    assert row is not None
    return QuestionBankSummary(
        label=QUESTION_LABEL,
        companies=[
            SummaryCompany(slug=c["slug"], name=c["name"], question_count=c["question_count"])
            for c in companies
        ],
        **dict(row),
    )


@router.post(
    "/question-bank/questions/{question_id}/reveal",
    response_model=QuestionAnswer,
    responses=error_responses(401, 403, 404, 422),
    summary="Show the answer of one question (recorded)",
    dependencies=_QUESTION_BANK,
)
async def reveal_question(question_id: UUID, ctx: CtxDep) -> QuestionAnswer:
    """404 for a question that does not exist, is not approved, or whose
    company is not approved."""
    row = await ctx.db.fetchrow("select * from app.question_answer($1)", question_id)
    if row is None:
        raise not_found()
    return QuestionAnswer(question_id=question_id, label=QUESTION_LABEL, **dict(row))


@router.put(
    "/question-bank/questions/{question_id}/progress",
    response_model=QuestionProgress,
    responses=error_responses(401, 403, 404, 422),
    summary="Mark a question as known or bookmark it",
    dependencies=_QUESTION_BANK,
)
async def set_question_progress(
    question_id: UUID, body: SetQuestionProgress, ctx: CtxDep
) -> QuestionProgress:
    await ctx.db.execute(
        "select app.set_question_progress($1, $2, $3)", question_id, body.known, body.bookmarked
    )
    row = await ctx.db.fetchrow(
        "select known, bookmarked, revealed_count > 0 as revealed "
        "from app.question_progress where question_id = $1 and user_id = $2",
        question_id,
        ctx.principal.user_id,
    )
    if row is None:
        raise not_found()
    return QuestionProgress(question_id=question_id, **dict(row))
