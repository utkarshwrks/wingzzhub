"""Admin: where the listings come from and how the last sync went.

Shows each job source with its last run (added, updated, closed, rejected, and
a short reason when it failed), lets an admin sync now, switch a source on or
off, and hide any listing from students. A failed run changes nothing that
was stored: the last good data stays, and this page is where the warning
shows.

"Sync now" runs the same code as the scheduled sync, as the admin. It calls
only the job sources on the allow-list, within the page budget in Settings.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query, Request
from pydantic import Field

from app.auth.context import AdminDep, Ctx
from app.core import jobs_sync
from app.core.content import like_pattern
from app.core.errors import error_responses, rate_limited
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel

router = APIRouter(prefix="/admin/opportunities", tags=["Admin: job sources"])


def _limit(request: Request, ctx: Ctx, action: str) -> None:
    allowed, retry_after = request.app.state.sensitive_limiter.hit(
        f"admin-opportunities:{action}:{ctx.principal.user_id}"
    )
    if not allowed:
        raise rate_limited(retry_after)


class JobSource(ResponseModel):
    key: str
    name: str
    is_enabled: bool
    last_started_at: datetime | None
    last_finished_at: datetime | None
    last_ok_at: datetime | None
    # a short reason code when the last run failed; the stored listings are unchanged
    last_error: str | None
    last_added: int
    last_updated: int
    last_closed: int
    last_rejected: int
    open: int
    hidden: int


class SyncRun(ResponseModel):
    source: str
    finished_at: datetime
    ok: bool
    error: str | None
    added: int
    updated: int
    closed: int
    rejected: int


class OpportunitiesOverview(ResponseModel):
    sources: list[JobSource]
    runs: list[SyncRun]
    open: int
    live: int
    max_open: int
    waiting_for_index: int
    # students with a career profile, and how many use it for matching; no names
    profiles: int
    profiles_in_use: int
    readings_waiting: int
    # false: nothing syncs or reads resumes by itself (JOBS_WORKER_KEY is not set)
    worker_configured: bool


class SyncResult(ResponseModel):
    source: str
    status: Literal["ok", "off", "busy", "failed"]
    error: str | None
    pages: int
    added: int
    updated: int
    rejected: int
    capped: int
    checked: int
    gone: int
    closed: int


class SyncNowResult(ResponseModel):
    results: list[SyncResult]


class SetEnabled(RequestModel):
    is_enabled: bool


class SetHidden(RequestModel):
    hidden: bool


class AdminListing(ResponseModel):
    id: UUID
    source: str
    title: str
    company: str
    kind: str
    location: str
    is_remote: bool
    posted_at: datetime
    last_confirmed_at: datetime
    status: Literal["open", "closed"]
    closed_reason: str | None
    is_hidden: bool
    is_duplicate: bool
    is_live: bool
    listing_url: str | None


class AdminListingPage(ResponseModel):
    items: list[AdminListing]
    page: PageMeta


_LISTING = """
    select j.id, j.source, j.title, j.company, j.kind::text as kind, j.location, j.is_remote,
           j.posted_at, j.last_confirmed_at, j.status, j.closed_reason, j.is_hidden,
           j.duplicate_of is not null as is_duplicate, app.job_is_live(j) as is_live,
           j.listing_url
    from app.jobs j
"""


def _worker_configured(request: Request) -> bool:
    key = getattr(request.app.state.settings, "jobs_worker_key", None)
    return bool(key and len(key.get_secret_value()) >= 32)


@router.get(
    "/overview",
    response_model=OpportunitiesOverview,
    responses=error_responses(401, 403),
    summary="Job sources, their last runs and the counts",
)
async def opportunities_overview(request: Request, ctx: AdminDep) -> OpportunitiesOverview:
    data = await ctx.db.fetchval(
        "select app.jobs_admin_overview() || jsonb_build_object('counts', "
        "app.career_profile_counts())"
    )
    counts = data.pop("counts")
    return OpportunitiesOverview(
        **data,
        profiles=counts["profiles"],
        profiles_in_use=counts["in_use"],
        readings_waiting=counts["readings_waiting"],
        worker_configured=_worker_configured(request),
    )


@router.post(
    "/sync",
    response_model=SyncNowResult,
    responses=error_responses(401, 403, 429),
    summary="Sync the job sources now",
)
async def sync_now(request: Request, ctx: AdminDep) -> SyncNowResult:
    """Runs in its own short transactions (not this request's), so what was
    stored stays stored. A source that fails keeps its last good data and is
    reported with a reason. A source already syncing answers `busy`."""
    _limit(request, ctx, "sync")
    adapters = getattr(request.app.state, "job_adapters", None) or []
    reports = await jobs_sync.sync_all(
        request.app.state.pool,
        adapters,
        None,
        jobs_sync.SyncActor(ctx.principal.user_id, ctx.principal.session_id),
    )
    await ctx.audit(
        "job_sync.run_requested",
        details={r.source: {"status": r.status, "added": r.added} for r in reports},
    )
    return SyncNowResult(results=[SyncResult(**r.as_dict()) for r in reports])


@router.put(
    "/sources/{source_key}",
    status_code=204,
    responses=error_responses(401, 403, 404, 422),
    summary="Switch a job source on or off",
)
async def set_source_enabled(
    source_key: Annotated[str, Field(pattern=r"^[a-z_]{2,30}$")], body: SetEnabled, ctx: AdminDep
) -> None:
    """422 for a source that is not connected (the empty slot)."""
    await ctx.db.execute("select app.set_job_source_enabled($1, $2)", source_key, body.is_enabled)
    await ctx.audit(
        "job_source.updated", details={"source": source_key, "is_enabled": body.is_enabled}
    )


@router.get(
    "/listings",
    response_model=AdminListingPage,
    responses=error_responses(401, 403, 422),
    summary="Every stored listing, to find one to hide",
)
async def admin_list_listings(
    ctx: AdminDep,
    q: Annotated[str | None, Query(max_length=100)] = None,
    source: Annotated[str | None, Query(pattern=r"^[a-z_]{2,30}$")] = None,
    hidden: Annotated[bool | None, Query()] = None,
    limit: LimitParam = 25,
    offset: OffsetParam = 0,
) -> AdminListingPage:
    where = """
        where ($1::text is null or j.title ilike $1 or j.company ilike $1)
          and ($2::text is null or j.source = $2)
          and ($3::boolean is null or j.is_hidden = $3)
    """
    args = (like_pattern(q), source, hidden)
    rows = await ctx.db.fetch(
        _LISTING + where + " order by j.posted_at desc, j.id limit $4 offset $5",
        *args,
        limit,
        offset,
    )
    total = await ctx.db.fetchval("select count(*) from app.jobs j " + where, *args)  # noqa: S608
    return AdminListingPage(
        items=[AdminListing(**dict(r)) for r in rows],
        page=PageMeta(total=total, limit=limit, offset=offset),
    )


@router.put(
    "/listings/{job_id}/hidden",
    status_code=204,
    responses=error_responses(401, 403, 404, 422),
    summary="Hide a listing from students, or show it again",
)
async def set_listing_hidden(job_id: UUID, body: SetHidden, ctx: AdminDep) -> None:
    await ctx.db.execute("select app.set_job_hidden($1, $2)", job_id, body.hidden)
    await ctx.audit(
        "job_listing.hidden" if body.hidden else "job_listing.shown",
        entity_type="job_listing",
        entity_id=job_id,
    )
