"""GD brainstorming: a student writes a point of view on a GD topic and the bot reviews it.

A session is one topic and up to three turns: the first point of view, then
two more answers or revisions. Each turn is reviewed once, so a session makes
at most three AI calls. The database keeps that rule, the weekly limit on
sessions, and who owns what; this module never accepts a turn number, a
count or a score from the client.

The bot is grounded in the topic's trainer notes, which are always given to
it, and the closest trainer notes from other GD topics. The student's text
goes to the model with personal details removed and without their name or
any id. Trainer notes are never in a response from this module.

The turn and its review are written in one transaction. When the review
fails (the provider is busy, or its reply cannot be used) nothing is kept:
the student sends the turn again, and neither their daily allowance nor
their weekly sessions are used. Sessions are saved under "My GD notes" for
their owner only.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Request, Response
from pydantic import Field

from app.auth.context import Ctx, CtxDep, DeviceDep, FeatureDep
from app.core import gd_review, grounded, idempotency
from app.core.errors import error_responses, rate_limited
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel

router = APIRouter(prefix="/gd", tags=["GD brainstorming"])

_GD = [FeatureDep("gd_brainstorm"), DeviceDep]


def _limit(request: Request, ctx: Ctx, action: str) -> None:
    allowed, retry_after = request.app.state.sensitive_limiter.hit(
        f"gd:{action}:{ctx.principal.user_id}"
    )
    if not allowed:
        raise rate_limited(retry_after)


# --- Models --------------------------------------------------------------------


class PointOfView(RequestModel):
    # typed, or spoken through the browser's speech input and sent as text
    point: str = Field(min_length=50, max_length=2000)


class StartSession(PointOfView):
    topic_id: UUID


class BrainstormTopic(ResponseModel):
    id: UUID
    title: str
    category: str
    background: str
    # on this week's notice board
    this_week: bool


class BrainstormTopicPage(ResponseModel):
    items: list[BrainstormTopic]
    page: PageMeta
    sessions_this_week: int
    weekly_limit: int
    # false while no AI provider is set up: the bot shows as "Coming soon"
    bot_available: bool


class GdScore(ResponseModel):
    score: int
    reasons: list[str]


class MissedAngle(ResponseModel):
    side: Literal["for", "against", "other"]
    point: str


class GdReview(ResponseModel):
    """An AI review. It can be wrong: the interface says so next to it."""

    kind: Literal["full", "follow_up"]
    validity: GdScore
    effectiveness: GdScore
    # the student's own phrases that the trainer notes do not support
    check_these: list[str]
    # first turn
    strengths: list[str] = Field(default_factory=list)
    missed_angles: list[MissedAngle] = Field(default_factory=list)
    counter_arguments: list[str] = Field(default_factory=list)
    opening_line: str | None = None
    follow_up_question: str | None = None
    # later turns
    improved: list[str] = Field(default_factory=list)
    still_missing: list[str] = Field(default_factory=list)
    next_step: str | None = None


class GdTurn(ResponseModel):
    turn_no: int
    point: str
    review: GdReview | None
    created_at: datetime
    reviewed_at: datetime | None


class GdSession(ResponseModel):
    id: UUID
    topic_id: UUID | None
    topic_title: str
    created_at: datetime
    turns: list[GdTurn]
    max_turns: int
    # the last turn has its review and there is room for another
    can_continue: bool
    # the last turn is still waiting for its review: ask for it again
    review_pending: bool


class GdSessionCard(ResponseModel):
    id: UUID
    topic_id: UUID | None
    topic_title: str
    created_at: datetime
    turns: int
    reviews: int
    validity: int | None
    effectiveness: int | None


class GdSessionPage(ResponseModel):
    items: list[GdSessionCard]
    page: PageMeta


# --- Helpers -------------------------------------------------------------------


def _session(data: dict[str, Any]) -> GdSession:
    turns = data["turns"]
    pending = bool(turns) and turns[-1]["review"] is None
    return GdSession.model_validate(
        {
            **data,
            "review_pending": pending,
            "can_continue": bool(turns) and not pending and len(turns) < data["max_turns"],
        }
    )


async def _review_pending_turn(request: Request, ctx: Ctx, session_id: UUID) -> GdSession:
    """Ask the bot about the turn that is waiting, store the review, return the session."""
    context = await ctx.db.fetchval("select app.gd_review_context($1)", session_id)
    if not context.get("pending"):
        return _session(await ctx.db.fetchval("select app.gd_session_detail($1)", session_id))

    vector = await grounded.query_vector(request, ctx, context["point"])
    rows = await ctx.db.fetch(
        "select * from app.gd_related_notes($1, $2::real[], $3, $4, $5)",
        session_id,
        vector.values if vector else None,
        vector.model if vector else None,
        vector.version if vector else None,
        float(request.app.state.settings.retrieval_min_similarity),
    )
    related = [grounded.Note(r["title"], r["body"][:1000], r["chunk_id"], r["score"]) for r in rows]
    first = int(context["turn_no"]) == 1
    prompt, sent_text = gd_review.review_prompt(context, related, grounded.identity_of(ctx))
    private = [n.text for n in (*gd_review.topic_notes(context), *related)]

    result = await grounded.generate(
        request,
        ctx,
        feature="gd_review",
        prompt_version=gd_review.PROMPT_VERSION,
        prompt=prompt,
        validate=lambda raw: gd_review.validate_review(
            raw, first=first, sent_text=sent_text, private=private
        ),
        notes=related,
    )
    data = await ctx.db.fetchval(
        "select app.store_gd_review($1, $2, $3::jsonb, $4, $5, $6, $7::uuid[])",
        session_id,
        int(context["turn_no"]),
        result.value,
        result.provider,
        result.model,
        gd_review.PROMPT_VERSION,
        [r["chunk_id"] for r in rows],
    )
    return _session(data)


async def _replayed(ctx: Ctx, key: str, route: str, digest: str) -> GdSession | None:
    """The session a request with this key already made, or None when the key is new.

    Requests with the same key are taken one after the other. Only the session's
    id is kept with the key; the session is read again for its owner.
    """
    await ctx.db.execute(
        "select pg_advisory_xact_lock(hashtextextended($1, 0))",
        f"app.idempotency_keys:{ctx.principal.user_id}:{key}",
    )
    replay = await idempotency.find_replay(ctx, key, route, digest)
    if replay is None:
        return None
    return _session(await ctx.db.fetchval("select app.gd_session_detail($1)", UUID(replay["id"])))


# --- Routes --------------------------------------------------------------------


@router.get(
    "/topics",
    response_model=BrainstormTopicPage,
    responses=error_responses(401, 403, 422),
    summary="Published GD topics, this week's first, and my sessions left this week",
    dependencies=_GD,
)
async def list_gd_topics_for_me(
    request: Request, ctx: CtxDep, limit: LimitParam = 50, offset: OffsetParam = 0
) -> BrainstormTopicPage:
    """One round trip. Never the trainer notes."""
    data = await ctx.db.fetchval("select app.gd_topics_for_me($1, $2)", limit, offset)
    return BrainstormTopicPage(
        items=[BrainstormTopic.model_validate(item) for item in data["items"]],
        page=PageMeta(total=data["total"], limit=limit, offset=offset),
        sessions_this_week=data["sessions_this_week"],
        weekly_limit=data["weekly_limit"],
        bot_available=grounded.configured(request),
    )


@router.get(
    "/sessions",
    response_model=GdSessionPage,
    responses=error_responses(401, 403, 422),
    summary="My GD notes: my sessions with the bot, newest first",
    dependencies=_GD,
)
async def my_gd_sessions(
    ctx: CtxDep, limit: LimitParam = 50, offset: OffsetParam = 0
) -> GdSessionPage:
    data = await ctx.db.fetchval("select app.my_gd_sessions($1, $2)", limit, offset)
    return GdSessionPage(
        items=[GdSessionCard.model_validate(item) for item in data["items"]],
        page=PageMeta(total=data["total"], limit=limit, offset=offset),
    )


@router.get(
    "/sessions/{session_id}",
    response_model=GdSession,
    responses=error_responses(401, 403, 404, 422),
    summary="One of my sessions with its turns and reviews",
    dependencies=_GD,
)
async def get_gd_session(session_id: UUID, ctx: CtxDep) -> GdSession:
    return _session(await ctx.db.fetchval("select app.gd_session_detail($1)", session_id))


@router.post(
    "/sessions",
    response_model=GdSession,
    status_code=201,
    responses=error_responses(401, 403, 404, 409, 422, 429, 503),
    summary="Start a session: my point of view on a topic, reviewed by the bot",
    dependencies=_GD,
)
async def start_gd_session(
    body: StartSession,
    request: Request,
    response: Response,
    ctx: CtxDep,
    idempotency_key: idempotency.IdempotencyKey,
) -> GdSession:
    """Errors: 404 (no such published topic); 409 `ai_in_progress`; 422
    `ai_rephrase`; 429 `gd_weekly_limit`, `ai_daily_limit`,
    `ai_academy_limit`; 503 `ai_not_configured`, `ai_busy`.

    When the bot is busy nothing is kept and nothing is used: send it again.
    Sending the same Idempotency-Key again (a double tap, a retry after a
    timeout) returns the session the first request made, without a second
    session or a second AI call.
    """
    route = "POST /gd/sessions"
    digest = idempotency.request_hash(body.model_dump(mode="json"))
    replay = await _replayed(ctx, idempotency_key, route, digest)
    if replay is not None:
        response.status_code = 200
        return replay
    _limit(request, ctx, "start")
    grounded.require_configured(request)
    await grounded.one_at_a_time(ctx)
    session_id: UUID = await ctx.db.fetchval(
        "select app.start_gd_session($1, $2)", body.topic_id, body.point
    )
    session = await _review_pending_turn(request, ctx, session_id)
    await idempotency.remember(ctx, idempotency_key, route, digest, 201, {"id": str(session_id)})
    return session


@router.post(
    "/sessions/{session_id}/turns",
    response_model=GdSession,
    responses=error_responses(401, 403, 404, 409, 422, 429, 503),
    summary="Answer the bot or revise my point of view (two more turns a session)",
    dependencies=_GD,
)
async def add_gd_turn(
    session_id: UUID,
    body: PointOfView,
    request: Request,
    ctx: CtxDep,
    idempotency_key: idempotency.IdempotencyKey,
) -> GdSession:
    """Errors: 409 `gd_session_complete` after the third turn; otherwise as for
    starting a session. When the bot is busy the turn is not kept: send it again.
    The same Idempotency-Key sent again returns the session as the first request left it."""
    route = f"POST /gd/sessions/{session_id}/turns"
    digest = idempotency.request_hash(body.model_dump(mode="json"))
    replay = await _replayed(ctx, idempotency_key, route, digest)
    if replay is not None:
        return replay
    _limit(request, ctx, "turn")
    grounded.require_configured(request)
    await grounded.one_at_a_time(ctx)
    await ctx.db.fetchval("select app.add_gd_turn($1, $2)", session_id, body.point)
    session = await _review_pending_turn(request, ctx, session_id)
    await idempotency.remember(ctx, idempotency_key, route, digest, 200, {"id": str(session_id)})
    return session
