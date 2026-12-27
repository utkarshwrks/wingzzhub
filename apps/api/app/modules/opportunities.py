"""Internships and jobs that fit the student's resume.

A student adds a career profile (from their uploaded resume, from pasted
text, or by filling in a short form), reviews it, ticks "use my resume to
suggest opportunities", and sees the live listings that fit. Everything that
decides what they see is in the database: which listings are live, the
filters, the ranking, the match strength and the matched and missing skills.
No generation model is called to compute matches.

What this module never does:
- It never submits an application and never shares a resume or a profile
  with anyone. "Apply" is the source's own link, opened by the browser.
- It never fetches a link that came from a listing or from a student.
- It never sends a name, email, phone number or id to an AI provider. The
  resume text is redacted before the one call that drafts the profile, and
  the profile's search vector is made from the profile fields, not the
  resume.

The profile, its matches and its explanations are the owner's alone; there
is no staff route to them. Deleting the profile removes all of it.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal
from urllib.parse import urlencode
from uuid import UUID

from fastapi import APIRouter, Query, Request, Response
from pydantic import Field, model_validator

from app.auth.context import Ctx, CtxDep, DeviceDep, FeatureDep
from app.core import career_profile, grounded, job_fit
from app.core.ai_safety import OutputError
from app.core.errors import AppError, error_responses, rate_limited
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel

router = APIRouter(prefix="/opportunities", tags=["Internships and jobs"])

_OPEN = [FeatureDep("opportunities"), DeviceDep]

Tab = Literal["internships", "jobs"]
Where = Literal["india", "any"]
JobKind = Literal["internship", "full_time", "part_time", "contract"]
Strength = Literal["high", "medium", "low"]
Level = Literal["student", "fresher", "junior", "mid", "senior"]
Wants = Literal["internships", "jobs", "both"]
Seniority = Literal["intern", "entry", "junior", "mid", "senior", "lead"]
ProfileSource = Literal["upload", "text", "form"]

ShortText = Annotated[str, Field(min_length=1, max_length=100)]


def _limit(request: Request, ctx: Ctx, action: str) -> None:
    allowed, retry_after = request.app.state.sensitive_limiter.hit(
        f"opportunities:{action}:{ctx.principal.user_id}"
    )
    if not allowed:
        raise rate_limited(retry_after)


# --- Models --------------------------------------------------------------------


class Opportunity(ResponseModel):
    id: UUID
    title: str
    company: str
    kind: JobKind
    seniority: list[str]
    countries: list[str]
    worldwide: bool
    is_remote: bool
    location: str
    salary_text: str
    skills: list[str]
    posted_at: datetime
    closes_at: datetime | None
    # where the listing came from, shown on every card
    source: str
    source_name: str
    # the listing on the source's own site: the visible "via" link
    listing_url: str | None
    # the source's own link, unchanged; opened in a new tab, never fetched here
    apply_url: str | None
    apply_email: str | None
    # null means it is not called a match: it is shown as "Recent"
    strength: Strength | None
    matched_skills: list[str]
    missing_skills: list[str]


class SearchLink(ResponseModel):
    site: Literal["linkedin", "indeed"]
    label: str
    url: str


class OpportunityPage(ResponseModel):
    items: list[Opportunity]
    page: PageMeta
    # none: no profile yet. off: a profile that is not ticked for use. ready: in use.
    profile_state: Literal["none", "off", "ready"]
    # how many of the listings that pass the filters are matches
    matched: int
    search_links: list[SearchLink]


class JobExplanation(ResponseModel):
    summary: str
    why_it_fits: list[str]
    gaps: list[str]
    next_steps: list[str]


class OpportunityDetail(Opportunity):
    description: str
    categories: list[str]
    can_explain: bool
    # false while no AI provider is set up: the explanation shows as "Coming soon"
    explain_available: bool
    explanation: JobExplanation | None


class Education(RequestModel):
    degree: str = Field(min_length=1, max_length=100)
    field: str = Field(default="", max_length=100)
    year: int | None = Field(default=None, ge=1970, le=2100)


class SaveCareerProfile(RequestModel):
    source: ProfileSource
    skills: list[Annotated[str, Field(min_length=1, max_length=40)]] = Field(max_length=40)
    education: list[Education] = Field(default_factory=list, max_length=5)
    experience_level: Level
    past_roles: list[ShortText] = Field(default_factory=list, max_length=10)
    target_roles: list[ShortText] = Field(min_length=1, max_length=5)
    locations: list[Annotated[str, Field(min_length=1, max_length=60)]] = Field(
        default_factory=list, max_length=5
    )
    remote_ok: bool = True
    wants: Wants = "both"
    seniority: list[Seniority] = Field(
        default=["intern", "entry", "junior"], min_length=1, max_length=6
    )
    # "Use my resume to suggest opportunities"
    use_for_matching: bool


class CareerProfile(ResponseModel):
    version: int
    use_for_matching: bool
    source: ProfileSource
    skills: list[str]
    education: list[dict[str, Any]]
    experience_level: Level
    past_roles: list[str]
    target_roles: list[str]
    locations: list[str]
    remote_ok: bool
    wants: Wants
    seniority: list[str]
    updated_at: datetime


class ProfileDraft(ResponseModel):
    skills: list[str]
    education: list[dict[str, Any]]
    experience_level: Level
    past_roles: list[str]
    target_roles: list[str]
    locations: list[str]
    remote_ok: bool
    wants: Wants
    seniority: list[str]


class ResumeReading(ResponseModel):
    id: UUID
    source: Literal["upload", "text"]
    # pending and running: the file is being read. text_ready: ask for the draft.
    status: Literal["pending", "running", "text_ready", "done", "failed"]
    # a short reason code when it failed, for example "no_text"
    error: str | None
    draft: ProfileDraft | None
    created_at: datetime


class CareerProfileState(ResponseModel):
    profile: CareerProfile | None
    reading: ResumeReading | None
    # false while no AI provider is set up: only the form works
    ai_available: bool
    # false while file storage or the background reader is not set up, or when resume
    # uploads (the resume review section) are not open to the caller: paste or use the form
    upload_available: bool


class StartReading(RequestModel):
    # a completed resume upload of the caller's, or pasted resume text: one of the two
    upload_id: UUID | None = None
    text: str | None = Field(default=None, min_length=200, max_length=30000)

    @model_validator(mode="after")
    def _one_of(self) -> StartReading:
        if (self.upload_id is None) == (self.text is None):
            raise ValueError("Send a file or the text, not both.")
        return self


# --- Helpers -------------------------------------------------------------------


def _search_links(role: str | None, location: str | None) -> list[SearchLink]:
    """Plain links to the other sites' own job search, pre-filled. Nothing is
    fetched from them and nothing of theirs is shown here."""
    what = " ".join((role or "").split())[:100]
    if not what:
        return []
    where = " ".join((location or "India").split())[:60]
    return [
        SearchLink(
            site="linkedin",
            label="Search on LinkedIn",
            url="https://www.linkedin.com/jobs/search/?"
            + urlencode({"keywords": what, "location": where}),
        ),
        SearchLink(
            site="indeed",
            label="Search on Indeed",
            url="https://in.indeed.com/jobs?" + urlencode({"q": what, "l": where}),
        ),
    ]


def _upload_available(request: Request) -> bool:
    state = request.app.state
    key = getattr(state.settings, "jobs_worker_key", None)
    return bool(
        state.storage is not None
        and key
        and len(key.get_secret_value()) >= 32
        and state.settings.careers_interval_seconds > 0
    )


async def _state(request: Request, ctx: Ctx) -> CareerProfileState:
    data = await ctx.db.fetchval("select app.my_career_profile()")
    configured = grounded.configured(request)
    return CareerProfileState(
        profile=data["profile"],
        reading=data["reading"],
        ai_available=configured,
        upload_available=configured and _upload_available(request) and bool(data["can_upload"]),
    )


# --- The profile ---------------------------------------------------------------


@router.get(
    "/profile",
    response_model=CareerProfileState,
    responses=error_responses(401, 403),
    summary="My career profile and the latest reading of my resume",
    dependencies=_OPEN,
)
async def get_career_profile(request: Request, ctx: CtxDep) -> CareerProfileState:
    return await _state(request, ctx)


@router.put(
    "/profile",
    response_model=CareerProfileState,
    responses=error_responses(401, 403, 422, 429),
    summary="Save my career profile as I reviewed it",
    dependencies=_OPEN,
)
async def save_career_profile(
    body: SaveCareerProfile, request: Request, ctx: CtxDep
) -> CareerProfileState:
    """Nothing is matched unless `use_for_matching` is true. Saving replaces
    the profile and clears the matches and explanations of the old one."""
    _limit(request, ctx, "save")
    try:
        clean = career_profile.normalise_profile(body.model_dump())
    except OutputError as exc:
        raise AppError(422, "profile_not_valid", "Check the profile and try again.") from exc
    if not clean["target_roles"]:
        raise AppError(422, "profile_not_valid", "Add at least one role you are looking for.")
    await ctx.db.fetchval(
        "select app.save_career_profile($1, $2::text[], $3::jsonb, $4, $5::text[], $6::text[], "
        "$7::text[], $8, $9, $10::text[], $11)",
        body.source,
        clean["skills"],
        clean["education"],
        clean["experience_level"],
        clean["past_roles"],
        clean["target_roles"],
        clean["locations"],
        clean["remote_ok"],
        clean["wants"],
        clean["seniority"],
        body.use_for_matching,
    )
    return await _state(request, ctx)


@router.delete(
    "/profile",
    status_code=204,
    responses=error_responses(401, 403, 429),
    summary="Delete my career profile, its matches and everything made from my resume",
    dependencies=[DeviceDep],
)
async def delete_career_profile(request: Request, ctx: CtxDep) -> Response:
    """Works even when the section is no longer open to the caller, so their
    data can always be removed."""
    _limit(request, ctx, "delete")
    await ctx.db.execute("select app.delete_my_career_profile()")
    return Response(status_code=204)


@router.post(
    "/profile/readings",
    response_model=ResumeReading,
    status_code=201,
    responses=error_responses(401, 403, 422, 429, 503),
    summary="Have my resume read: an uploaded file, or pasted text",
    dependencies=_OPEN,
)
async def start_resume_reading(body: StartReading, request: Request, ctx: CtxDep) -> ResumeReading:
    """A file is read in the background (10 pages, 30 seconds, 30,000
    characters); ask for the profile again until the reading is `text_ready`
    or `failed`. Pasted text is ready at once. A reading that was not
    finished is replaced, so sending this twice leaves one.

    Errors: 422 `resume_file_unusable`, 429 `resume_readings_limit`,
    503 `ai_not_configured` (use the form instead).
    """
    _limit(request, ctx, "reading")
    grounded.require_configured(request)
    if body.upload_id is not None and not _upload_available(request):
        raise AppError(
            503, "resume_reader_not_configured", "Files cannot be read yet. Paste the text instead."
        )
    await ctx.db.fetchval("select app.request_career_extraction($1, $2)", body.upload_id, body.text)
    state = await _state(request, ctx)
    assert state.reading is not None  # just created
    return state.reading


@router.post(
    "/profile/readings/{reading_id}/draft",
    response_model=ResumeReading,
    responses=error_responses(401, 403, 404, 409, 422, 429, 503),
    summary="Turn the text of my resume into a profile draft to review",
    dependencies=_OPEN,
)
async def draft_career_profile(reading_id: UUID, request: Request, ctx: CtxDep) -> ResumeReading:
    """One AI call, on the resume text with email addresses, phone numbers,
    links, long numbers and the caller's own name removed. Other names and a
    street address are not recognised and may remain (`app/core/ai_safety.py`).
    The draft is for the student to review
    and edit: nothing is saved as their profile here. The resume text is
    cleared once the draft is made.

    Errors: 404 `not_found` (no reading of the caller's is ready),
    429 `ai_daily_limit`, 503 `ai_busy` (try again). When the model did not
    answer nothing is used; a reply that could not be read as a profile counts
    as one of today's, so text written to fail cannot be sent without limit.
    """
    _limit(request, ctx, "draft")
    grounded.require_configured(request)
    await grounded.one_at_a_time(ctx)
    text = await ctx.db.fetchval("select app.career_draft_context($1)", reading_id)
    result = await grounded.generate(
        request,
        ctx,
        feature="career_profile",
        prompt_version=career_profile.PROMPT_VERSION,
        prompt=career_profile.draft_prompt(text, grounded.identity_of(ctx)),
        validate=career_profile.validate_draft,
        charge_unusable_reply=True,
    )
    await ctx.db.execute("select app.store_career_draft($1, $2::jsonb)", reading_id, result.value)
    state = await _state(request, ctx)
    assert state.reading is not None
    return state.reading


# --- Listings ------------------------------------------------------------------


@router.get(
    "",
    response_model=OpportunityPage,
    responses=error_responses(401, 403, 422),
    summary="Live internships or jobs: my matches first, then the newest",
    dependencies=_OPEN,
)
async def list_opportunities(
    ctx: CtxDep,
    tab: Annotated[Tab, Query()] = "internships",
    location: Annotated[Where, Query(description="india: open to India or worldwide")] = "india",
    remote: Annotated[bool | None, Query()] = None,
    kind: Annotated[Literal["full_time", "part_time", "contract"] | None, Query()] = None,
    skill: Annotated[str | None, Query(max_length=40)] = None,
    all_levels: Annotated[bool, Query(description="include mid-level and senior roles")] = False,
    limit: LimitParam = 20,
    offset: OffsetParam = 0,
) -> OpportunityPage:
    data = await ctx.db.fetchval(
        "select app.my_opportunities($1, $2, $3, $4, $5, $6, $7, $8)",
        tab,
        location,
        remote,
        kind,
        skill,
        all_levels,
        limit,
        offset,
    )
    return OpportunityPage(
        items=data["items"],
        page=PageMeta(total=data["total"], limit=limit, offset=offset),
        profile_state=data["profile_state"],
        matched=data["matched"],
        search_links=_search_links(data.get("search_role"), data.get("search_location")),
    )


@router.get(
    "/{job_id}",
    response_model=OpportunityDetail,
    responses=error_responses(401, 403, 404, 422),
    summary="One live listing in full",
    dependencies=_OPEN,
)
async def get_opportunity(job_id: UUID, request: Request, ctx: CtxDep) -> OpportunityDetail:
    """404 for a listing that is closed, hidden or does not exist: the same answer."""
    data = await ctx.db.fetchval("select app.my_opportunity($1)", job_id)
    return OpportunityDetail(**data, explain_available=grounded.configured(request))


@router.post(
    "/{job_id}/explanation",
    response_model=JobExplanation,
    responses=error_responses(401, 403, 404, 409, 422, 429, 503),
    summary="Why this fits and how to improve my chances",
    dependencies=_OPEN,
)
async def explain_opportunity(job_id: UUID, request: Request, ctx: CtxDep) -> JobExplanation:
    """Written once for each listing and version of the profile, from the
    profile and that listing's text only; asking again returns what is stored
    and uses nothing.

    Errors: 409 `career_profile_needed`, 429 `ai_daily_limit`, 503 `ai_busy`
    (try later; the listing and its match still show).
    """
    _limit(request, ctx, "explain")
    context = await ctx.db.fetchval("select app.job_explain_context($1)", job_id)
    if context.get("cached") is not None:
        return JobExplanation(**context["cached"])
    grounded.require_configured(request)
    await grounded.one_at_a_time(ctx)
    result = await grounded.generate(
        request,
        ctx,
        feature="job_explain",
        prompt_version=job_fit.PROMPT_VERSION,
        prompt=job_fit.explain_prompt(context, grounded.identity_of(ctx)),
        validate=job_fit.validate_explanation,
        charge_unusable_reply=True,
    )
    stored = await ctx.db.fetchval(
        "select app.store_job_explanation($1, $2, $3::jsonb, $4, $5, $6)",
        job_id,
        context["profile_version"],
        result.value,
        result.provider,
        result.model,
        job_fit.PROMPT_VERSION,
    )
    return JobExplanation(**stored)
