"""Admin: AI health.

One screen's worth of facts about the AI foundation: whether a text model and
an embedding model are set up, the state of the search index queue, the items
that failed (to retry), and today's use of each allowance. Numbers, ids and
short reason codes only: never the text of a document, a prompt or a reply,
and never who made a call.

An admin can also work the queue now, without waiting for the background
worker, and send a failed item round again.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Request
from pydantic import Field

from app.auth.context import AdminDep, Ctx
from app.core import indexer
from app.core.errors import error_responses, rate_limited
from app.core.schemas import RequestModel, ResponseModel
from app.integrations.ai.registry import get_chain, get_embedder

router = APIRouter(prefix="/admin/ai", tags=["Admin: AI health"])

# A request waits for the embedding provider, so it works a few items at a time.
RUN_NOW_MAX = 20
SourceType = Literal["gd_topic", "writing_prompt", "word", "case_study"]


def _limit(request: Request, ctx: Ctx, action: str) -> None:
    allowed, retry_after = request.app.state.sensitive_limiter.hit(
        f"admin_ai:{action}:{ctx.principal.user_id}"
    )
    if not allowed:
        raise rate_limited(retry_after)


class EmbeddingState(ResponseModel):
    active_model: str
    active_version: int
    target_model: str
    target_version: int
    # true while content is being re-embedded for a new model or version
    moving: bool


class ChunkCounts(ResponseModel):
    total: int
    with_vector: int
    sources: int


class QueueCounts(ResponseModel):
    pending: int
    running: int
    failed: int
    oldest_pending_at: datetime | None


class FailedJob(ResponseModel):
    id: UUID
    source_type: str
    source_id: UUID
    attempts: int
    # a short reason code, never text from a document or a provider
    last_error: str | None
    updated_at: datetime


class FeatureUsage(ResponseModel):
    feature: Literal["writing_review", "gd_review", "embedding"]
    used: int
    cap: int
    per_student: int


class ProviderUsage(ResponseModel):
    provider: str
    model: str
    requests: int


class CallOutcome(ResponseModel):
    feature: str
    outcome: str
    calls: int
    average_ms: int


class AiHealth(ResponseModel):
    today: date
    # a text model can answer: without it reviews show as "Coming soon"
    text_configured: bool
    text_providers: list[str]
    # the embedding provider in use, or null: search then matches words only
    embedding_provider: str | None
    # the background worker has a key and an interval
    worker_configured: bool
    embedding: EmbeddingState | None
    chunks: ChunkCounts
    queue: QueueCounts
    failed_jobs: list[FailedJob]
    usage: list[FeatureUsage]
    providers: list[ProviderUsage]
    calls_24h: list[CallOutcome]


class RunIndex(RequestModel):
    limit: int = Field(default=10, ge=1, le=RUN_NOW_MAX)


class RunIndexResult(ResponseModel):
    claimed: int
    done: int
    removed: int
    retried: int
    failed: int
    embedded: int
    embeddings_on: bool


def _worker_configured(request: Request) -> bool:
    settings: Any = request.app.state.settings
    key = settings.indexer_worker_key
    return bool(key and len(key.get_secret_value()) >= 32 and settings.indexer_interval_seconds > 0)


@router.get(
    "/health",
    response_model=AiHealth,
    responses=error_responses(401, 403),
    summary="The search index, failures and today's AI usage",
)
async def ai_health(request: Request, ctx: AdminDep) -> AiHealth:
    data = await ctx.db.fetchval("select app.ai_health()")
    chain = get_chain(request.app.state)
    embedder = get_embedder(request.app.state)
    return AiHealth.model_validate(
        {
            **data,
            "text_configured": chain.configured,
            "text_providers": chain.provider_names,
            "embedding_provider": embedder.name if embedder else None,
            "worker_configured": _worker_configured(request),
        }
    )


@router.post(
    "/index/run",
    response_model=RunIndexResult,
    responses=error_responses(401, 403, 422, 429),
    summary="Work the search index queue now",
)
async def run_index(
    request: Request, ctx: AdminDep, body: RunIndex | None = None
) -> RunIndexResult:
    """Indexes up to `limit` due items and answers with numbers only.

    The work runs in its own short transactions (not this request's), so what
    was indexed stays indexed whatever happens afterwards.
    """
    _limit(request, ctx, "run")
    embedder = get_embedder(request.app.state)
    report = await indexer.run_once(
        request.app.state.pool,
        embedder,
        None,
        limit=body.limit if body else 10,
        actor=indexer.IndexActor(ctx.principal.user_id, ctx.principal.session_id),
    )
    await ctx.audit("ai_index.run_requested", details=report.as_dict())
    return RunIndexResult(**report.as_dict(), embeddings_on=embedder is not None)


@router.post(
    "/index-jobs/{job_id}/retry",
    status_code=204,
    responses=error_responses(401, 403, 404, 429),
    summary="Try a failed index item again",
)
async def retry_index_job(request: Request, job_id: UUID, ctx: AdminDep) -> None:
    """Errors: 404 `not_found` (no such failed item)."""
    _limit(request, ctx, "retry")
    await ctx.db.execute("select app.retry_index_job($1)", job_id)
    await ctx.audit("ai_index.job_retried", entity_type="ai_index_job", entity_id=job_id)
