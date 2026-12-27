"""Staff: the three lists of the MBA corner.

Case studies, presentation topics and effective presentations. Admins and
trainers add, edit, order, publish and hide; only admins delete. A PDF is
uploaded through /uploads (purpose `mba_document`) and then attached here; the
database, not this module, writes the file's columns.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Response
from pydantic import Field, field_validator

from app.auth.context import AdminDep, Ctx, StaffDep
from app.core.content import HttpsUrl, PlainText, SingleLine
from app.core.errors import conflict, error_responses, not_found
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel

router = APIRouter(prefix="/staff/mba", tags=["staff: mba corner"])

Title = Annotated[str, Field(min_length=1, max_length=200), SingleLine]
Tag = Annotated[str, Field(min_length=1, max_length=60), SingleLine]
Summary = Annotated[str, Field(min_length=1, max_length=500), PlainText]
Body = Annotated[str, Field(min_length=1, max_length=20000), PlainText]
Brief = Annotated[str, Field(min_length=1, max_length=1000), PlainText]
WhatWorks = Annotated[str, Field(min_length=1, max_length=1500), PlainText]
Question = Annotated[str, Field(min_length=1, max_length=300), SingleLine]
Point = Annotated[str, Field(min_length=1, max_length=200), SingleLine]
Questions = Annotated[list[Question], Field(max_length=10)]
Points = Annotated[list[Point], Field(max_length=8)]
Minutes = Annotated[int, Field(ge=1, le=120)]

DocumentKind = Literal["case-studies", "presentations"]
ListKind = Literal["case-studies", "presentation-topics", "presentations"]

_TABLE = {
    "case-studies": "mba_case_studies",
    "presentation-topics": "mba_presentation_topics",
    "presentations": "mba_presentations",
}
_DB_KIND = {
    "case-studies": "case_study",
    "presentation-topics": "presentation_topic",
    "presentations": "presentation",
}
_ENTITY = {
    "case-studies": "mba_case_study",
    "presentation-topics": "mba_presentation_topic",
    "presentations": "mba_presentation",
}
_NOT_READY = conflict(
    "mba_case_study_not_ready", "A published case study needs a body or a PDF. Add one first."
)


# --- Models --------------------------------------------------------------------


class CreateCaseStudy(RequestModel):
    title: Title
    topic: Tag
    summary: Summary
    body: Body | None = None
    questions: Questions = Field(default_factory=list)
    is_published: bool = False


class UpdateCaseStudy(RequestModel):
    """Only the fields that are sent change. `body: null` clears the body."""

    title: Title | None = None
    topic: Tag | None = None
    summary: Summary | None = None
    body: Body | None = None
    questions: Questions | None = None
    is_published: bool | None = None


class CreatePresentationTopic(RequestModel):
    title: Title
    category: Tag
    brief: Brief
    points: Points = Field(default_factory=list)
    suggested_minutes: Minutes | None = None
    is_published: bool = False


class UpdatePresentationTopic(RequestModel):
    """Only the fields that are sent change. `suggested_minutes: null` clears it."""

    title: Title | None = None
    category: Tag | None = None
    brief: Brief | None = None
    points: Points | None = None
    suggested_minutes: Minutes | None = None
    is_published: bool | None = None


class CreatePresentation(RequestModel):
    title: Title
    what_works: WhatWorks
    tips: Points = Field(default_factory=list)
    slides_url: HttpsUrl | None = None
    is_published: bool = False


class UpdatePresentation(RequestModel):
    """Only the fields that are sent change. `slides_url: null` clears the link."""

    title: Title | None = None
    what_works: WhatWorks | None = None
    tips: Points | None = None
    slides_url: HttpsUrl | None = None
    is_published: bool | None = None


class Reorder(RequestModel):
    # the new order; rows left out keep their old position numbers
    ids: list[UUID] = Field(min_length=1, max_length=1000)

    @field_validator("ids")
    @classmethod
    def _once(cls, ids: list[UUID]) -> list[UUID]:
        if len(set(ids)) != len(ids):
            raise ValueError("each id may appear once")
        return ids


class AttachDocument(RequestModel):
    # a completed upload with the purpose mba_document
    upload_id: UUID


class _Row(ResponseModel):
    id: UUID
    title: str
    is_published: bool
    sort_order: int
    created_at: datetime
    updated_at: datetime


class _Document(ResponseModel):
    has_pdf: bool
    pdf_name: str | None
    pdf_size_bytes: int | None


class StaffCaseStudy(_Row, _Document):
    topic: str
    summary: str
    body: str | None
    questions: list[str]


class StaffPresentationTopic(_Row):
    category: str
    brief: str
    points: list[str]
    suggested_minutes: int | None


class StaffPresentation(_Row, _Document):
    what_works: str
    tips: list[str]
    slides_url: str | None


class StaffCaseStudyPage(ResponseModel):
    items: list[StaffCaseStudy]
    page: PageMeta


class StaffPresentationTopicPage(ResponseModel):
    items: list[StaffPresentationTopic]
    page: PageMeta


class StaffPresentationPage(ResponseModel):
    items: list[StaffPresentation]
    page: PageMeta


class Reordered(ResponseModel):
    count: int


# --- Shared pieces -------------------------------------------------------------

_COMMON = "id, title, is_published, sort_order, created_at, updated_at"
_FILE = (
    "storage_key is not null as has_pdf, original_name as pdf_name, size_bytes as pdf_size_bytes"
)
_COLUMNS = {
    "case-studies": f"{_COMMON}, topic, summary, body, questions, {_FILE}",
    "presentation-topics": f"{_COMMON}, category, brief, points, suggested_minutes",
    "presentations": f"{_COMMON}, what_works, tips, slides_url, {_FILE}",
}
_ORDER = "sort_order, created_at, id"


async def _rows(ctx: Ctx, kind: ListKind, limit: int, offset: int) -> tuple[list[Any], PageMeta]:
    table = _TABLE[kind]
    rows = await ctx.db.fetch(
        f"select {_COLUMNS[kind]} from app.{table} "  # noqa: S608  (fixed names)
        f"order by {_ORDER} limit $1 offset $2",
        limit,
        offset,
    )
    total: int = await ctx.db.fetchval(f"select count(*) from app.{table}")  # noqa: S608
    return [dict(r) for r in rows], PageMeta(total=total, limit=limit, offset=offset)


async def _one(ctx: Ctx, kind: ListKind, item_id: UUID) -> dict[str, Any]:
    row = await ctx.db.fetchrow(
        f"select {_COLUMNS[kind]} from app.{_TABLE[kind]} where id = $1",  # noqa: S608
        item_id,
    )
    if row is None:
        raise not_found("Not found.")
    return dict(row)


def _next_position(kind: ListKind) -> str:
    return f"coalesce((select max(sort_order) from app.{_TABLE[kind]}), 0) + 10"  # noqa: S608


async def _created(ctx: Ctx, kind: ListKind, item_id: UUID, published: bool) -> None:
    await ctx.audit(
        f"{_ENTITY[kind]}.created",
        entity_type=_ENTITY[kind],
        entity_id=item_id,
        details={"is_published": published},
    )


async def _updated(ctx: Ctx, kind: ListKind, item_id: UUID, status: str, sent: set[str]) -> None:
    if status != "UPDATE 1":
        raise not_found("Not found.")
    await ctx.audit(
        f"{_ENTITY[kind]}.updated",
        entity_type=_ENTITY[kind],
        entity_id=item_id,
        details={"fields": sorted(sent)},
    )


# --- Case studies --------------------------------------------------------------


@router.get(
    "/case-studies",
    response_model=StaffCaseStudyPage,
    responses=error_responses(401, 403, 422),
    summary="Every case study, drafts included, in the order students see",
)
async def staff_list_case_studies(
    ctx: StaffDep, limit: LimitParam = 100, offset: OffsetParam = 0
) -> StaffCaseStudyPage:
    rows, page = await _rows(ctx, "case-studies", limit, offset)
    return StaffCaseStudyPage(items=[StaffCaseStudy(**r) for r in rows], page=page)


@router.post(
    "/case-studies",
    response_model=StaffCaseStudy,
    status_code=201,
    responses=error_responses(401, 403, 409, 422),
    summary="Add a case study at the end of the list",
)
async def staff_create_case_study(body: CreateCaseStudy, ctx: StaffDep) -> StaffCaseStudy:
    """409 `mba_case_study_not_ready`: published with no body (a PDF comes after creating)."""
    if body.is_published and body.body is None:
        raise _NOT_READY
    item_id: UUID = await ctx.db.fetchval(
        f"""
        insert into app.mba_case_studies
          (title, topic, summary, body, questions, is_published, created_by, sort_order)
        values ($1, $2, $3, $4, $5::text[], $6, $7, {_next_position("case-studies")})
        returning id
        """,  # noqa: S608
        body.title,
        body.topic,
        body.summary,
        body.body,
        body.questions,
        body.is_published,
        ctx.principal.user_id,
    )
    await _created(ctx, "case-studies", item_id, body.is_published)
    return StaffCaseStudy(**await _one(ctx, "case-studies", item_id))


@router.patch(
    "/case-studies/{item_id}",
    response_model=StaffCaseStudy,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Edit, publish or hide a case study",
)
async def staff_update_case_study(
    item_id: UUID, body: UpdateCaseStudy, ctx: StaffDep
) -> StaffCaseStudy:
    sent = body.model_fields_set
    try:
        status = await ctx.db.execute(
            """
            update app.mba_case_studies
            set title = coalesce($2, title),
                topic = coalesce($3, topic),
                summary = coalesce($4, summary),
                body = case when $5::boolean then $6::text else body end,
                questions = coalesce($7::text[], questions),
                is_published = coalesce($8, is_published)
            where id = $1
            """,
            item_id,
            body.title,
            body.topic,
            body.summary,
            "body" in sent,
            body.body,
            body.questions,
            body.is_published,
        )
    except asyncpg.CheckViolationError as exc:
        if exc.constraint_name == "mba_case_studies_readable":
            raise _NOT_READY from exc
        raise
    await _updated(ctx, "case-studies", item_id, status, sent)
    return StaffCaseStudy(**await _one(ctx, "case-studies", item_id))


# --- Presentation topics -------------------------------------------------------


@router.get(
    "/presentation-topics",
    response_model=StaffPresentationTopicPage,
    responses=error_responses(401, 403, 422),
    summary="Every presentation topic, drafts included",
)
async def staff_list_presentation_topics(
    ctx: StaffDep, limit: LimitParam = 100, offset: OffsetParam = 0
) -> StaffPresentationTopicPage:
    rows, page = await _rows(ctx, "presentation-topics", limit, offset)
    return StaffPresentationTopicPage(items=[StaffPresentationTopic(**r) for r in rows], page=page)


@router.post(
    "/presentation-topics",
    response_model=StaffPresentationTopic,
    status_code=201,
    responses=error_responses(401, 403, 422),
    summary="Add a presentation topic at the end of the list",
)
async def staff_create_presentation_topic(
    body: CreatePresentationTopic, ctx: StaffDep
) -> StaffPresentationTopic:
    item_id: UUID = await ctx.db.fetchval(
        f"""
        insert into app.mba_presentation_topics
          (title, category, brief, points, suggested_minutes, is_published, created_by, sort_order)
        values ($1, $2, $3, $4::text[], $5, $6, $7, {_next_position("presentation-topics")})
        returning id
        """,  # noqa: S608
        body.title,
        body.category,
        body.brief,
        body.points,
        body.suggested_minutes,
        body.is_published,
        ctx.principal.user_id,
    )
    await _created(ctx, "presentation-topics", item_id, body.is_published)
    return StaffPresentationTopic(**await _one(ctx, "presentation-topics", item_id))


@router.patch(
    "/presentation-topics/{item_id}",
    response_model=StaffPresentationTopic,
    responses=error_responses(401, 403, 404, 422),
    summary="Edit, publish or hide a presentation topic",
)
async def staff_update_presentation_topic(
    item_id: UUID, body: UpdatePresentationTopic, ctx: StaffDep
) -> StaffPresentationTopic:
    sent = body.model_fields_set
    status = await ctx.db.execute(
        """
        update app.mba_presentation_topics
        set title = coalesce($2, title),
            category = coalesce($3, category),
            brief = coalesce($4, brief),
            points = coalesce($5::text[], points),
            suggested_minutes = case when $6::boolean then $7::integer else suggested_minutes end,
            is_published = coalesce($8, is_published)
        where id = $1
        """,
        item_id,
        body.title,
        body.category,
        body.brief,
        body.points,
        "suggested_minutes" in sent,
        body.suggested_minutes,
        body.is_published,
    )
    await _updated(ctx, "presentation-topics", item_id, status, sent)
    return StaffPresentationTopic(**await _one(ctx, "presentation-topics", item_id))


# --- Effective presentations ---------------------------------------------------


@router.get(
    "/presentations",
    response_model=StaffPresentationPage,
    responses=error_responses(401, 403, 422),
    summary="Every effective presentation, drafts included",
)
async def staff_list_presentations(
    ctx: StaffDep, limit: LimitParam = 100, offset: OffsetParam = 0
) -> StaffPresentationPage:
    rows, page = await _rows(ctx, "presentations", limit, offset)
    return StaffPresentationPage(items=[StaffPresentation(**r) for r in rows], page=page)


@router.post(
    "/presentations",
    response_model=StaffPresentation,
    status_code=201,
    responses=error_responses(401, 403, 422),
    summary="Add an effective presentation at the end of the list",
)
async def staff_create_presentation(body: CreatePresentation, ctx: StaffDep) -> StaffPresentation:
    item_id: UUID = await ctx.db.fetchval(
        f"""
        insert into app.mba_presentations
          (title, what_works, tips, slides_url, is_published, created_by, sort_order)
        values ($1, $2, $3::text[], $4, $5, $6, {_next_position("presentations")})
        returning id
        """,  # noqa: S608
        body.title,
        body.what_works,
        body.tips,
        body.slides_url,
        body.is_published,
        ctx.principal.user_id,
    )
    await _created(ctx, "presentations", item_id, body.is_published)
    return StaffPresentation(**await _one(ctx, "presentations", item_id))


@router.patch(
    "/presentations/{item_id}",
    response_model=StaffPresentation,
    responses=error_responses(401, 403, 404, 422),
    summary="Edit, publish or hide an effective presentation",
)
async def staff_update_presentation(
    item_id: UUID, body: UpdatePresentation, ctx: StaffDep
) -> StaffPresentation:
    sent = body.model_fields_set
    status = await ctx.db.execute(
        """
        update app.mba_presentations
        set title = coalesce($2, title),
            what_works = coalesce($3, what_works),
            tips = coalesce($4::text[], tips),
            slides_url = case when $5::boolean then $6::text else slides_url end,
            is_published = coalesce($7, is_published)
        where id = $1
        """,
        item_id,
        body.title,
        body.what_works,
        body.tips,
        "slides_url" in sent,
        body.slides_url,
        body.is_published,
    )
    await _updated(ctx, "presentations", item_id, status, sent)
    return StaffPresentation(**await _one(ctx, "presentations", item_id))


# --- All three: order and delete; the two with files: attach and remove ----------


@router.put(
    "/{kind}/order",
    response_model=Reordered,
    responses=error_responses(401, 403, 422),
    summary="Set the order of one of the three lists",
)
async def staff_reorder_mba(kind: ListKind, body: Reorder, ctx: StaffDep) -> Reordered:
    count: int = await ctx.db.fetchval(
        "select app.reorder_mba($1, $2::uuid[])", _DB_KIND[kind], body.ids
    )
    await ctx.audit(
        f"{_ENTITY[kind]}.reordered", entity_type=_ENTITY[kind], details={"count": count}
    )
    return Reordered(count=count)


@router.delete(
    "/{kind}/{item_id}",
    status_code=204,
    responses=error_responses(401, 403, 404, 422),
    summary="Delete a row of one of the three lists (admins only)",
)
async def admin_delete_mba(kind: ListKind, item_id: UUID, ctx: AdminDep) -> Response:
    """A PDF the row had is queued for deletion from storage."""
    status = await ctx.db.execute(
        f"delete from app.{_TABLE[kind]} where id = $1",  # noqa: S608
        item_id,
    )
    if status != "DELETE 1":
        raise not_found("Not found.")
    await ctx.audit(f"{_ENTITY[kind]}.deleted", entity_type=_ENTITY[kind], entity_id=item_id)
    return Response(status_code=204)


@router.put(
    "/{kind}/{item_id}/document",
    response_model=StaffCaseStudy | StaffPresentation,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Attach an uploaded PDF, replacing the one it had",
)
async def staff_attach_mba_document(
    kind: DocumentKind, item_id: UUID, body: AttachDocument, ctx: StaffDep
) -> StaffCaseStudy | StaffPresentation:
    """The upload must be your own, finished, and started with the purpose
    `mba_document`. 409 `upload_state` otherwise."""
    await ctx.db.execute(
        "select app.attach_mba_upload($1, $2, $3)", body.upload_id, _DB_KIND[kind], item_id
    )
    await ctx.audit(
        f"{_ENTITY[kind]}.document_attached",
        entity_type=_ENTITY[kind],
        entity_id=item_id,
        details={"upload_id": str(body.upload_id)},
    )
    return await _document_row(ctx, kind, item_id)


@router.delete(
    "/{kind}/{item_id}/document",
    response_model=StaffCaseStudy | StaffPresentation,
    responses=error_responses(401, 403, 404, 422),
    summary="Remove the PDF from a case study or a presentation",
)
async def staff_remove_mba_document(
    kind: DocumentKind, item_id: UUID, ctx: StaffDep
) -> StaffCaseStudy | StaffPresentation:
    """422 when a published case study has no body: it would have nothing to read."""
    removed: bool = await ctx.db.fetchval(
        "select app.remove_mba_document($1, $2)", _DB_KIND[kind], item_id
    )
    if removed:
        await ctx.audit(
            f"{_ENTITY[kind]}.document_removed", entity_type=_ENTITY[kind], entity_id=item_id
        )
    return await _document_row(ctx, kind, item_id)


async def _document_row(
    ctx: Ctx, kind: DocumentKind, item_id: UUID
) -> StaffCaseStudy | StaffPresentation:
    row = await _one(ctx, kind, item_id)
    return StaffCaseStudy(**row) if kind == "case-studies" else StaffPresentation(**row)
