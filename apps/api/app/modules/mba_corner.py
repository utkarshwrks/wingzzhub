"""The MBA corner, student side: case studies, presentation topics and
effective presentations, with the MBA courses.

Open only to the people the `mba_corner` feature is open to (the MBA course,
once an admin picks it). Published rows only. A PDF is opened through a
short-lived link bound to this user and this session, like a lesson file; the
storage location never leaves the server.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Query, Request
from fastapi.responses import RedirectResponse

from app.auth.context import CtxDep, DeviceDep, FeatureDep, log_denied
from app.core.errors import error_responses, forbidden, not_found, unavailable
from app.core.media_tokens import MediaTokenError
from app.core.schemas import LimitParam, OffsetParam, PageMeta, ResponseModel

router = APIRouter(prefix="/mba", tags=["mba corner"])

_MBA = [FeatureDep("mba_corner"), DeviceDep]

DocumentKind = Literal["case-studies", "presentations"]


class CaseStudyCard(ResponseModel):
    id: UUID
    title: str
    topic: str
    summary: str
    question_count: int
    has_body: bool
    has_pdf: bool


class CaseStudy(CaseStudyCard):
    body: str | None
    questions: list[str]
    pdf_name: str | None
    pdf_size_bytes: int | None


class PresentationTopic(ResponseModel):
    id: UUID
    title: str
    category: str
    brief: str
    points: list[str]
    suggested_minutes: int | None


class Presentation(ResponseModel):
    id: UUID
    title: str
    what_works: str
    tips: list[str]
    # always https; open it in a new tab
    slides_url: str | None
    has_pdf: bool
    pdf_name: str | None
    pdf_size_bytes: int | None


class MbaCourse(ResponseModel):
    id: UUID
    slug: str
    title: str
    description: str
    icon: str | None
    has_access: bool
    lesson_count: int


class MbaCorner(ResponseModel):
    """The first `limit` rows of each section, with each section's total."""

    case_studies: list[CaseStudyCard]
    case_studies_total: int
    presentation_topics: list[PresentationTopic]
    presentation_topics_total: int
    presentations: list[Presentation]
    presentations_total: int
    courses: list[MbaCourse]


class CaseStudyPage(ResponseModel):
    items: list[CaseStudyCard]
    page: PageMeta
    topics: list[str]


class PresentationTopicPage(ResponseModel):
    items: list[PresentationTopic]
    page: PageMeta


class PresentationPage(ResponseModel):
    items: list[Presentation]
    page: PageMeta


class MbaFileLink(ResponseModel):
    url: str
    expires_at: datetime


_ORDER = "sort_order, created_at, id"
_CASE = """jsonb_build_object(
    'id', id, 'title', title, 'topic', topic, 'summary', summary,
    'question_count', cardinality(questions), 'has_body', body is not null,
    'has_pdf', storage_key is not null)"""
_TOPIC = """jsonb_build_object(
    'id', id, 'title', title, 'category', category, 'brief', brief, 'points', points,
    'suggested_minutes', suggested_minutes)"""
_PRESENTATION = """jsonb_build_object(
    'id', id, 'title', title, 'what_works', what_works, 'tips', tips,
    'slides_url', slides_url, 'has_pdf', storage_key is not null,
    'pdf_name', original_name, 'pdf_size_bytes', size_bytes)"""


def _page(table: str, shape: str, where: str = "") -> str:
    """One page of a published list as a jsonb array, in the staff's order."""
    return f"""coalesce((
        select jsonb_agg(p.item order by p.sort_order, p.created_at, p.id)
        from (select {shape} as item, sort_order, created_at, id
              from app.{table} where is_published {where}
              order by {_ORDER} limit $1 offset $2) p), '[]'::jsonb)"""  # noqa: S608


@router.get(
    "",
    response_model=MbaCorner,
    responses=error_responses(401, 403, 422),
    summary="The MBA corner: its three sections and the MBA courses",
    dependencies=_MBA,
)
async def mba_corner(ctx: CtxDep, limit: LimitParam = 20) -> MbaCorner:
    row = await ctx.db.fetchrow(
        f"""
        select {_page("mba_case_studies", _CASE)} as case_studies,
               (select count(*) from app.mba_case_studies where is_published)
                 as case_studies_total,
               {_page("mba_presentation_topics", _TOPIC)} as presentation_topics,
               (select count(*) from app.mba_presentation_topics where is_published)
                 as presentation_topics_total,
               {_page("mba_presentations", _PRESENTATION)} as presentations,
               (select count(*) from app.mba_presentations where is_published)
                 as presentations_total,
               app.corner_courses('mba') as courses
        """,  # noqa: S608  (fixed fragments, bound values)
        limit,
        0,
    )
    assert row is not None
    return MbaCorner.model_validate(dict(row))


@router.get(
    "/case-studies",
    response_model=CaseStudyPage,
    responses=error_responses(401, 403, 422),
    summary="Case studies, a page at a time",
    dependencies=_MBA,
)
async def list_case_studies(
    ctx: CtxDep,
    topic: Annotated[str | None, Query(min_length=1, max_length=60)] = None,
    limit: LimitParam = 20,
    offset: OffsetParam = 0,
) -> CaseStudyPage:
    where = "and ($3::text is null or topic = $3)"
    row = await ctx.db.fetchrow(
        f"""
        select {_page("mba_case_studies", _CASE, where)} as items,
               (select count(*) from app.mba_case_studies where is_published {where}) as total,
               array(select distinct topic from app.mba_case_studies
                     where is_published order by topic) as topics
        """,  # noqa: S608
        limit,
        offset,
        topic,
    )
    assert row is not None
    return CaseStudyPage(
        items=[CaseStudyCard.model_validate(i) for i in row["items"]],
        page=PageMeta(total=row["total"], limit=limit, offset=offset),
        topics=row["topics"],
    )


@router.get(
    "/case-studies/{case_id}",
    response_model=CaseStudy,
    responses=error_responses(401, 403, 404, 422),
    summary="One case study with its discussion questions",
    dependencies=_MBA,
)
async def get_case_study(case_id: UUID, ctx: CtxDep) -> CaseStudy:
    row = await ctx.db.fetchrow(
        """
        select id, title, topic, summary, cardinality(questions) as question_count,
               body is not null as has_body, storage_key is not null as has_pdf,
               body, questions, original_name as pdf_name, size_bytes as pdf_size_bytes
        from app.mba_case_studies
        where id = $1 and is_published
        """,
        case_id,
    )
    if row is None:
        raise not_found("Case study not found.")
    return CaseStudy(**dict(row))


async def _simple_page(
    ctx: CtxDep, table: str, shape: str, limit: int, offset: int
) -> tuple[list[Any], PageMeta]:
    row = await ctx.db.fetchrow(
        f"select {_page(table, shape)} as items, "  # noqa: S608
        f"(select count(*) from app.{table} where is_published) as total",
        limit,
        offset,
    )
    assert row is not None
    return row["items"], PageMeta(total=row["total"], limit=limit, offset=offset)


@router.get(
    "/presentation-topics",
    response_model=PresentationTopicPage,
    responses=error_responses(401, 403, 422),
    summary="Presentation topics, a page at a time",
    dependencies=_MBA,
)
async def list_presentation_topics(
    ctx: CtxDep, limit: LimitParam = 20, offset: OffsetParam = 0
) -> PresentationTopicPage:
    items, page = await _simple_page(ctx, "mba_presentation_topics", _TOPIC, limit, offset)
    return PresentationTopicPage(
        items=[PresentationTopic.model_validate(i) for i in items], page=page
    )


@router.get(
    "/presentations",
    response_model=PresentationPage,
    responses=error_responses(401, 403, 422),
    summary="Effective presentations, a page at a time",
    dependencies=_MBA,
)
async def list_presentations(
    ctx: CtxDep, limit: LimitParam = 20, offset: OffsetParam = 0
) -> PresentationPage:
    items, page = await _simple_page(ctx, "mba_presentations", _PRESENTATION, limit, offset)
    return PresentationPage(items=[Presentation.model_validate(i) for i in items], page=page)


# Row-level security decides which rows answer: published ones while the
# corner is open to the caller, and every row for staff (who preview drafts).
_DOCUMENT_SQL = """
    select storage_key, original_name, content_type from app.mba_case_studies where id = $1
    union all
    select storage_key, original_name, content_type from app.mba_presentations where id = $1
"""
_DOCUMENT_TABLE = {"case-studies": "mba_case_studies", "presentations": "mba_presentations"}


@router.post(
    "/{kind}/{item_id}/document-link",
    response_model=MbaFileLink,
    responses=error_responses(401, 403, 404, 422),
    summary="Get a short-lived link to a case study's or a presentation's PDF",
    dependencies=_MBA,
)
async def create_document_link(
    kind: DocumentKind, item_id: UUID, request: Request, ctx: CtxDep
) -> MbaFileLink:
    """The link works only for this user, in this session, for a few minutes."""
    has_file = await ctx.db.fetchval(
        f"select storage_key is not null from app.{_DOCUMENT_TABLE[kind]} "  # noqa: S608
        "where id = $1",
        item_id,
    )
    if not has_file:
        raise not_found("File not found.")
    state = request.app.state
    grant = state.media_signer.issue(
        item_id,
        ctx.principal.user_id,
        ctx.principal.session_id,
        state.settings.media_token_ttl_seconds,
        purpose="mba",
    )
    ip = ctx.ip if ctx.ip and ctx.ip != "unknown" else None
    await ctx.db.execute("select app.log_access('asset', $1, $2::inet)", item_id, ip)
    return MbaFileLink(
        url=f"/api/v1/mba/media?token={state.media_signer.encode(grant)}",
        expires_at=datetime.fromtimestamp(grant.expires_at, UTC),
    )


@router.get(
    "/media",
    status_code=307,
    response_class=RedirectResponse,
    responses=error_responses(401, 403, 404, 422, 503),
    summary="Open a PDF from an MBA corner link",
    dependencies=_MBA,
)
async def open_document(
    request: Request,
    ctx: CtxDep,
    token: Annotated[str, Query(min_length=20, max_length=600)],
) -> RedirectResponse:
    """Checks the link again, then redirects to storage with a URL that lasts about a minute."""
    state = request.app.state
    try:
        grant = state.media_signer.decode(token, purpose="mba")
    except MediaTokenError as exc:
        log_denied(request, f"media_token:{exc}", ctx.principal.user_id)
        raise forbidden(
            "media_link_invalid", "This link has expired. Open the file again."
        ) from exc
    if grant.user_id != ctx.principal.user_id or grant.session_id != ctx.principal.session_id:
        log_denied(request, "media_token:other_session", ctx.principal.user_id)
        raise forbidden("media_link_invalid", "This link has expired. Open the file again.")

    # The row may have been hidden, or the corner closed, since the link was issued.
    row = await ctx.db.fetchrow(_DOCUMENT_SQL, grant.asset_id)
    if row is None or row["storage_key"] is None:
        raise not_found("File not found.")
    if state.storage is None:
        raise unavailable("storage_not_configured", "File storage is not set up yet.")
    url = state.storage.presign_get(
        row["storage_key"],
        state.settings.storage_url_ttl_seconds,
        row["original_name"],
        row["content_type"],
    )
    return RedirectResponse(url, status_code=307, headers={"Cache-Control": "no-store"})
