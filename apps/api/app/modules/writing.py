"""The Writing section, student side: essay, story and PPDT, each with an AI review.

A student picks a published prompt, writes with autosave, and submits. The
database counts the words, locks the text and keeps every clock; this module
never accepts a word count, a time or a score from the client. One attempt
per prompt, plus one revision after the review.

A PPDT runs on the server's clock. The picture link is released once per
attempt and works for under a minute; the response says when each stage
ends, and the database refuses notes and text that arrive after their
deadline (plus ten seconds for a slow network). After the deadline the last
autosave is the answer.

The AI review is made once per submitted attempt and stored; asking again
returns the stored one. The model gets the prompt, the trainer's reviewer
notes and model answer, some words from the academy's word bank and the
student's text with personal details removed. It never gets the picture, the
student's name, or any id. Reviewer notes are never in a response from this
module. With no AI provider configured, writing and submitting still work
and the review shows as "Coming soon".

Attempts and reviews are returned to their owner only.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Query, Request, Response
from pydantic import Field

from app.auth.context import Ctx, CtxDep, DeviceDep, FeatureDep, log_denied
from app.core import grounded, writing_review
from app.core.content import Level
from app.core.errors import (
    error_responses,
    forbidden,
    not_found,
    rate_limited,
    unavailable,
)
from app.core.media_tokens import MediaTokenError
from app.core.ratelimit import RateLimiter
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel
from app.integrations.storage import StorageError, StorageMissingError

router = APIRouter(prefix="/writing", tags=["writing"])

_WRITING = [FeatureDep("writing"), DeviceDep]

Kind = Literal["essay", "story", "ppdt"]
# A PPDT picture is looked at for 30 seconds, 5 seconds after the link is made.
PPDT_LINK_SECONDS = 45
PICTURE_TYPES = frozenset({"image/jpeg", "image/png", "image/webp"})
PICTURE_MAX_BYTES = 1_048_576
AUTOSAVES_PER_MINUTE = 30


def _limit(request: Request, ctx: Ctx, action: str) -> None:
    allowed, retry_after = request.app.state.sensitive_limiter.hit(
        f"writing:{action}:{ctx.principal.user_id}"
    )
    if not allowed:
        raise rate_limited(retry_after)


def _autosave_limit(request: Request, ctx: Ctx) -> None:
    """Autosave is frequent by design, so it has a wider limit of its own."""
    state = request.app.state
    limiter = getattr(state, "writing_autosave_limiter", None)
    if not isinstance(limiter, RateLimiter):
        limiter = RateLimiter(AUTOSAVES_PER_MINUTE)
        state.writing_autosave_limiter = limiter
    allowed, retry_after = limiter.hit(f"writing:save:{ctx.principal.user_id}")
    if not allowed:
        raise rate_limited(retry_after)


# --- Models --------------------------------------------------------------------


class Character(RequestModel):
    sex: Literal["male", "female", "unclear"]
    age: int = Field(ge=1, le=100, strict=True)
    mood: Literal["positive", "negative", "neutral"]


Body = Annotated[str, Field(max_length=6000)]
Action = Annotated[str, Field(max_length=300)]
Characters = Annotated[list[Character], Field(max_length=6)]


class SaveWritingDraft(RequestModel):
    body: Body
    # PPDT only; ignored for an essay or a story.
    characters: Characters | None = None
    action: Action | None = None


class SubmitWritingAttempt(RequestModel):
    """The text on screen when Submit was pressed. Leave empty to submit the last save."""

    body: Body | None = None
    characters: Characters | None = None
    action: Action | None = None


class WritingAttemptSummary(ResponseModel):
    id: UUID
    status: Literal["draft", "submitted"]
    submitted_at: datetime | None
    has_review: bool
    revision_id: UUID | None
    revision_status: Literal["draft", "submitted"] | None


class WritingPromptCard(ResponseModel):
    id: UUID
    kind: Kind
    title: str
    # empty for a PPDT until it is started
    instructions: str
    min_words: int
    max_words: int
    time_limit_minutes: int | None
    level: Level
    has_picture: bool
    attempt: WritingAttemptSummary | None


class WritingPromptPage(ResponseModel):
    items: list[WritingPromptCard]
    page: PageMeta
    # false while no AI provider is set up: the review shows as "Coming soon"
    ai_review_available: bool


class PpdtClock(ResponseModel):
    """When each stage of a PPDT ends, by the server's clock."""

    starts_at: datetime
    view_ends_at: datetime
    notes_end_at: datetime
    story_ends_at: datetime
    grace_seconds: int


class SeenCharacter(ResponseModel):
    sex: str
    age: int
    mood: str


class WritingAttempt(ResponseModel):
    id: UUID
    prompt_id: UUID
    kind: Kind
    status: Literal["draft", "submitted"]
    body: str
    characters: list[SeenCharacter]
    action: str
    # counted by the server on submit
    word_count: int | None
    started_at: datetime
    saved_at: datetime | None
    submitted_at: datetime | None
    # the time ran out and the last autosave was taken
    late: bool
    revision_of: UUID | None
    picture_issued: bool
    clock: PpdtClock | None
    # when writing ends for a timed attempt
    closes_at: datetime | None
    server_now: datetime


class WritingAttemptPrompt(ResponseModel):
    id: UUID
    kind: Kind
    title: str
    instructions: str
    min_words: int
    max_words: int
    time_limit_minutes: int | None
    level: Level
    has_picture: bool


class Score(ResponseModel):
    score: int
    comment: str


class Improvement(ResponseModel):
    quote: str
    problem: str
    better: str


class VocabularySuggestion(ResponseModel):
    # from the academy's word bank, never from the model
    word: str
    part_of_speech: str
    meaning: str
    why: str


class WritingReview(ResponseModel):
    """An AI review. It can be wrong: the interface says so next to it."""

    scores: dict[str, Score]
    strengths: list[str]
    improvements: list[Improvement]
    vocabulary: list[VocabularySuggestion]
    summary: str
    created_at: datetime


class WritingAttemptDetail(ResponseModel):
    attempt: WritingAttempt
    prompt: WritingAttemptPrompt
    review: WritingReview | None
    # the trainer's model answer, once the attempt is submitted
    model_answer: str | None
    revision_id: UUID | None
    min_review_words: int
    ai_review_available: bool


class WritingDraftSaved(ResponseModel):
    saved_at: datetime
    closes_at: datetime | None
    server_now: datetime


class WritingPictureLink(ResponseModel):
    url: str
    expires_at: datetime


class PpdtPicture(ResponseModel):
    """The one link to the picture of this attempt, and the clock it started."""

    url: str
    expires_at: datetime
    clock: PpdtClock
    server_now: datetime


class MyWritingItem(ResponseModel):
    id: UUID
    prompt_id: UUID
    title: str
    kind: Kind
    status: Literal["draft", "submitted"]
    word_count: int | None
    started_at: datetime
    submitted_at: datetime | None
    is_revision: bool
    has_review: bool
    average_score: float | None


class MyWritingPage(ResponseModel):
    items: list[MyWritingItem]
    page: PageMeta


# --- Helpers -------------------------------------------------------------------


def _review(stored: dict[str, Any] | None) -> WritingReview | None:
    if not stored:
        return None
    return WritingReview.model_validate({**stored["review"], "created_at": stored["created_at"]})


async def _detail(request: Request, ctx: Ctx, attempt_id: UUID) -> WritingAttemptDetail:
    data = await ctx.db.fetchval("select app.writing_attempt_detail($1)", attempt_id)
    return WritingAttemptDetail.model_validate(
        {
            **data,
            "review": _review(data.get("review")),
            "ai_review_available": grounded.configured(request),
        }
    )


def _characters(items: list[Character] | None) -> list[dict[str, Any]] | None:
    return None if items is None else [item.model_dump() for item in items]


def _media_link(request: Request, ctx: Ctx, prompt_id: UUID, ttl: int) -> tuple[str, datetime]:
    state = request.app.state
    grant = state.media_signer.issue(
        prompt_id, ctx.principal.user_id, ctx.principal.session_id, ttl, purpose="writing"
    )
    return (
        f"/api/v1/writing/media?token={state.media_signer.encode(grant)}",
        datetime.fromtimestamp(grant.expires_at, UTC),
    )


# --- Prompts and attempts ----------------------------------------------------------


@router.get(
    "/prompts",
    response_model=WritingPromptPage,
    responses=error_responses(401, 403, 422),
    summary="Published prompts of one kind, each with the state of my attempt",
    dependencies=_WRITING,
)
async def list_prompts(
    request: Request,
    ctx: CtxDep,
    kind: Annotated[Kind, Query()],
    limit: LimitParam = 50,
    offset: OffsetParam = 0,
) -> WritingPromptPage:
    """One round trip. `kind=ppdt` is refused (403) while PPDT is not open to the caller."""
    data = await ctx.db.fetchval(
        "select app.writing_prompts_for_me($1::app.writing_kind, $2, $3)", kind, limit, offset
    )
    return WritingPromptPage(
        items=[WritingPromptCard.model_validate(item) for item in data["items"]],
        page=PageMeta(total=data["total"], limit=limit, offset=offset),
        ai_review_available=grounded.configured(request),
    )


@router.post(
    "/prompts/{prompt_id}/attempt",
    response_model=WritingAttemptDetail,
    responses=error_responses(401, 403, 404, 422, 429),
    summary="Start my attempt at a prompt, or get the one I have",
    dependencies=_WRITING,
)
async def start_attempt(prompt_id: UUID, request: Request, ctx: CtxDep) -> WritingAttemptDetail:
    """One attempt per prompt: calling again returns the same attempt."""
    _limit(request, ctx, "start")
    attempt_id: UUID = await ctx.db.fetchval("select app.start_writing_attempt($1)", prompt_id)
    return await _detail(request, ctx, attempt_id)


@router.get(
    "/attempts",
    response_model=MyWritingPage,
    responses=error_responses(401, 403, 422),
    summary="My writing: attempts, revisions and whether each has a review",
    dependencies=_WRITING,
)
async def my_writing(ctx: CtxDep, limit: LimitParam = 50, offset: OffsetParam = 0) -> MyWritingPage:
    data = await ctx.db.fetchval("select app.my_writing($1, $2)", limit, offset)
    return MyWritingPage(
        items=[MyWritingItem.model_validate(item) for item in data["items"]],
        page=PageMeta(total=data["total"], limit=limit, offset=offset),
    )


@router.get(
    "/attempts/{attempt_id}",
    response_model=WritingAttemptDetail,
    responses=error_responses(401, 403, 404, 422),
    summary="One of my attempts, with its review and, once submitted, the model answer",
    dependencies=_WRITING,
)
async def get_attempt(attempt_id: UUID, request: Request, ctx: CtxDep) -> WritingAttemptDetail:
    return await _detail(request, ctx, attempt_id)


@router.put(
    "/attempts/{attempt_id}/draft",
    response_model=WritingDraftSaved,
    responses=error_responses(401, 403, 404, 409, 422, 429),
    summary="Autosave my draft",
    dependencies=_WRITING,
)
async def save_draft(
    attempt_id: UUID, body: SaveWritingDraft, request: Request, ctx: CtxDep
) -> WritingDraftSaved:
    """Errors: 409 `writing_already_submitted`, `ppdt_picture_not_opened`,
    `writing_time_up` (the last save stands: submit now)."""
    _autosave_limit(request, ctx)
    data = await ctx.db.fetchval(
        "select app.save_writing_draft($1, $2, $3::jsonb, $4)",
        attempt_id,
        body.body,
        _characters(body.characters),
        body.action,
    )
    return WritingDraftSaved.model_validate(data)


@router.post(
    "/attempts/{attempt_id}/submit",
    response_model=WritingAttemptDetail,
    responses=error_responses(401, 403, 404, 409, 422, 429),
    summary="Submit my attempt: the server counts the words and locks the text",
    dependencies=_WRITING,
)
async def submit_attempt(
    attempt_id: UUID, request: Request, ctx: CtxDep, body: SubmitWritingAttempt | None = None
) -> WritingAttemptDetail:
    """Inside the time limit the text sent here is saved first. After it, what
    is sent is ignored and the last autosave is the answer. Submitting twice
    returns the same attempt."""
    _limit(request, ctx, "submit")
    sent = body or SubmitWritingAttempt()
    await ctx.db.fetchval(
        "select app.submit_writing_attempt($1, $2, $3::jsonb, $4)",
        attempt_id,
        sent.body,
        _characters(sent.characters),
        sent.action,
    )
    return await _detail(request, ctx, attempt_id)


@router.post(
    "/attempts/{attempt_id}/revision",
    response_model=WritingAttemptDetail,
    responses=error_responses(401, 403, 404, 409, 422, 429),
    summary="Start my one revision of a reviewed attempt",
    dependencies=_WRITING,
)
async def start_revision(attempt_id: UUID, request: Request, ctx: CtxDep) -> WritingAttemptDetail:
    """The revision starts with the text of the first attempt. Errors: 409
    `writing_review_first`, `writing_revision_used`."""
    _limit(request, ctx, "revise")
    revision_id: UUID = await ctx.db.fetchval("select app.start_writing_revision($1)", attempt_id)
    return await _detail(request, ctx, revision_id)


# --- Pictures ----------------------------------------------------------------------


@router.post(
    "/attempts/{attempt_id}/picture",
    response_model=PpdtPicture,
    responses=error_responses(401, 403, 404, 409, 422, 429),
    summary="Open the picture of a PPDT attempt: once, and the clock starts",
    dependencies=[*_WRITING, FeatureDep("ppdt")],
)
async def open_ppdt_picture(attempt_id: UUID, request: Request, ctx: CtxDep) -> PpdtPicture:
    """The link is made once per attempt and works for under a minute, for this
    user in this session. Errors: 409 `ppdt_picture_already_shown`."""
    _limit(request, ctx, "picture")
    data = await ctx.db.fetchval("select app.issue_ppdt_picture($1)", attempt_id)
    url, expires_at = _media_link(request, ctx, UUID(data["prompt_id"]), PPDT_LINK_SECONDS)
    return PpdtPicture(
        url=url,
        expires_at=expires_at,
        clock=PpdtClock.model_validate(data["clock"]),
        server_now=data["server_now"],
    )


@router.post(
    "/prompts/{prompt_id}/picture-link",
    response_model=WritingPictureLink,
    responses=error_responses(401, 403, 404, 422),
    summary="Get a short-lived link to the picture of an essay or story prompt",
    dependencies=_WRITING,
)
async def create_picture_link(prompt_id: UUID, request: Request, ctx: CtxDep) -> WritingPictureLink:
    """Not for a PPDT: its picture opens once, through the attempt."""
    kind = await ctx.db.fetchval(
        "select kind::text from app.writing_prompts where id = $1 and image_key is not null",
        prompt_id,
    )
    if kind is None or (kind == "ppdt" and ctx.principal.role not in ("admin", "trainer")):
        raise not_found("Picture not found.")
    url, expires_at = _media_link(
        request, ctx, prompt_id, request.app.state.settings.media_token_ttl_seconds
    )
    return WritingPictureLink(url=url, expires_at=expires_at)


@router.get(
    "/media",
    response_class=Response,
    responses={
        200: {"content": {"image/jpeg": {}, "image/png": {}, "image/webp": {}}},
        **error_responses(401, 403, 404, 422, 503),
    },
    summary="Open a prompt picture from a link",
    dependencies=[DeviceDep],
)
async def open_picture(
    request: Request,
    ctx: CtxDep,
    token: Annotated[str, Query(min_length=20, max_length=600)],
) -> Response:
    """Checks the link again, then sends the picture itself.

    The database decides whether the caller may see this picture now: staff,
    a student the section is open to, and for a PPDT only just after their own
    attempt's picture was released. The bytes come through the API (a picture
    is at most 1 MB), so the browser is never given an address in file storage
    that would go on working after the viewing time, and nothing is cached.
    """
    state = request.app.state
    try:
        grant = state.media_signer.decode(token, purpose="writing")
    except MediaTokenError as exc:
        log_denied(request, f"media_token:{exc}", ctx.principal.user_id)
        raise forbidden("media_link_invalid", "This link has expired.") from exc
    if grant.user_id != ctx.principal.user_id or grant.session_id != ctx.principal.session_id:
        log_denied(request, "media_token:other_session", ctx.principal.user_id)
        raise forbidden("media_link_invalid", "This link has expired.")

    row = await ctx.db.fetchrow("select * from app.writing_picture($1)", grant.asset_id)
    if row is None or row["content_type"] not in PICTURE_TYPES:
        raise not_found("Picture not found.")
    if state.storage is None:
        raise unavailable("storage_not_configured", "File storage is not set up yet.")
    try:
        data = await state.storage.read_range(row["storage_key"], 0, PICTURE_MAX_BYTES)
    except StorageMissingError as exc:
        raise not_found("Picture not found.") from exc
    except StorageError as exc:
        raise unavailable("storage_unavailable", "The picture could not be opened.") from exc
    return Response(
        content=data,
        media_type=row["content_type"],
        headers={
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": "inline",
        },
    )


# --- The AI review -------------------------------------------------------------------


@router.post(
    "/attempts/{attempt_id}/review",
    response_model=WritingReview,
    responses=error_responses(401, 403, 404, 409, 422, 429, 503),
    summary="Get the AI review of my submitted attempt (made once, then stored)",
    dependencies=_WRITING,
)
async def review_writing_attempt(attempt_id: UUID, request: Request, ctx: CtxDep) -> WritingReview:
    """Asking again returns the stored review and uses no allowance.

    Errors: 409 `writing_not_submitted`, `ai_in_progress`; 422
    `writing_too_short`, `ai_rephrase`; 429 `ai_daily_limit`,
    `ai_academy_limit`; 503 `ai_not_configured`, `ai_busy` (try again later:
    nothing was used).
    """
    _limit(request, ctx, "review")
    await grounded.one_at_a_time(ctx)
    context = await ctx.db.fetchval("select app.writing_review_context($1)", attempt_id)
    stored = _review(context.get("stored"))
    if stored is not None:
        return stored
    grounded.require_configured(request)

    vector = await grounded.query_vector(request, ctx, context["body"])
    rows = await ctx.db.fetch(
        "select * from app.writing_vocabulary($1, $2::real[], $3, $4, $5)",
        attempt_id,
        vector.values if vector else None,
        vector.model if vector else None,
        vector.version if vector else None,
        float(request.app.state.settings.retrieval_min_similarity),
    )
    words = [
        writing_review.BankWord(f"W{n}", r["word"], r["part_of_speech"], r["meaning"])
        for n, r in enumerate(rows, start=1)
    ]
    prompt, sent_text = writing_review.review_prompt(context, words, grounded.identity_of(ctx))

    result = await grounded.generate(
        request,
        ctx,
        feature="writing_review",
        prompt_version=writing_review.PROMPT_VERSION,
        prompt=prompt,
        validate=lambda raw: writing_review.validate_review(
            raw,
            kind=context["kind"],
            sent_text=sent_text,
            words=words,
            private=[context["reviewer_notes"]],
        ),
        notes=[grounded.Note(r["word"], r["meaning"], r["chunk_id"], r["score"]) for r in rows],
    )
    kept = await ctx.db.fetchval(
        "select app.store_writing_review($1, $2::jsonb, $3, $4, $5, $6::uuid[])",
        attempt_id,
        result.value,
        result.provider,
        result.model,
        writing_review.PROMPT_VERSION,
        [r["chunk_id"] for r in rows],
    )
    review = _review(kept)
    assert review is not None
    return review
