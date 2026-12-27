"""Staff: the GD topic bank.

A topic has two halves. What students read (title, category, background) is
in `app.gd_topics`. The trainer notes (arguments for and against, facts worth
knowing) are in `app.gd_topic_notes`, which students have no policy on; they
are returned only by the routes in this file.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Query, Response
from pydantic import Field

from app.auth.context import AdminDep, Ctx, StaffDep
from app.core.content import PlainText, SingleLine, like_pattern
from app.core.errors import conflict, error_responses, not_found
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel

router = APIRouter(prefix="/staff/gd-topics", tags=["staff: GD topics"])

Title = Annotated[str, Field(min_length=1, max_length=200), SingleLine]
Category = Annotated[str, Field(min_length=1, max_length=60), SingleLine]
Background = Annotated[str, Field(min_length=0, max_length=1000), PlainText]
Notes = Annotated[str, Field(min_length=0, max_length=4000), PlainText]


class CreateGdTopic(RequestModel):
    title: Title
    category: Category
    background: Background = ""
    arguments_for: Notes = ""
    arguments_against: Notes = ""
    facts: Notes = ""
    is_published: bool = False


class UpdateGdTopic(RequestModel):
    """Only the fields that are sent change."""

    title: Title | None = None
    category: Category | None = None
    background: Background | None = None
    arguments_for: Notes | None = None
    arguments_against: Notes | None = None
    facts: Notes | None = None
    is_published: bool | None = None


class StaffGdTopic(ResponseModel):
    id: UUID
    title: str
    category: str
    background: str
    # trainer notes: never sent to students
    arguments_for: str
    arguments_against: str
    facts: str
    is_published: bool
    # how many notice boards the topic is on
    board_count: int
    created_at: datetime
    updated_at: datetime


class StaffGdTopicPage(ResponseModel):
    items: list[StaffGdTopic]
    page: PageMeta
    categories: list[str]


_SELECT = """
    select t.id, t.title, t.category, t.background,
           coalesce(n.arguments_for, '') as arguments_for,
           coalesce(n.arguments_against, '') as arguments_against,
           coalesce(n.facts, '') as facts,
           t.is_published,
           (select count(*) from app.notice_board_gd_topics x where x.topic_id = t.id)
             as board_count,
           t.created_at, greatest(t.updated_at, n.updated_at) as updated_at
    from app.gd_topics t
    left join app.gd_topic_notes n on n.topic_id = t.id
"""


async def _one(ctx: Ctx, topic_id: UUID) -> StaffGdTopic:
    row = await ctx.db.fetchrow(_SELECT + " where t.id = $1", topic_id)
    if row is None:
        raise not_found("GD topic not found.")
    return StaffGdTopic(**dict(row))


@router.get(
    "",
    response_model=StaffGdTopicPage,
    responses=error_responses(401, 403, 422),
    summary="The GD topic bank, drafts included, newest first",
)
async def staff_list_gd_topics(
    ctx: StaffDep,
    q: Annotated[str | None, Query(max_length=100)] = None,
    category: Annotated[str | None, Query(max_length=60)] = None,
    published: Annotated[bool | None, Query()] = None,
    limit: LimitParam = 25,
    offset: OffsetParam = 0,
) -> StaffGdTopicPage:
    where = """
        where ($1::text is null or t.title ilike $1 or t.category ilike $1)
          and ($2::text is null or t.category = $2)
          and ($3::boolean is null or t.is_published = $3)
    """
    args = (like_pattern(q), category, published)
    rows = await ctx.db.fetch(
        _SELECT + where + " order by t.created_at desc, t.id limit $4 offset $5",
        *args,
        limit,
        offset,
    )
    head = await ctx.db.fetchrow(
        "select (select count(*) from app.gd_topics t "  # noqa: S608
        + where
        + ") as total, array(select distinct category from app.gd_topics order by 1) as categories",
        *args,
    )
    assert head is not None
    return StaffGdTopicPage(
        items=[StaffGdTopic(**dict(r)) for r in rows],
        page=PageMeta(total=head["total"], limit=limit, offset=offset),
        categories=head["categories"],
    )


@router.post(
    "",
    response_model=StaffGdTopic,
    status_code=201,
    responses=error_responses(401, 403, 422),
    summary="Add a GD topic",
)
async def staff_create_gd_topic(body: CreateGdTopic, ctx: StaffDep) -> StaffGdTopic:
    topic_id: UUID = await ctx.db.fetchval(
        """
        insert into app.gd_topics (title, category, background, is_published, created_by)
        values ($1, $2, $3, $4, $5)
        returning id
        """,
        body.title,
        body.category,
        body.background,
        body.is_published,
        ctx.principal.user_id,
    )
    await ctx.db.execute(
        """
        insert into app.gd_topic_notes (topic_id, arguments_for, arguments_against, facts)
        values ($1, $2, $3, $4)
        """,
        topic_id,
        body.arguments_for,
        body.arguments_against,
        body.facts,
    )
    await ctx.audit(
        "gd_topic.created",
        entity_type="gd_topic",
        entity_id=topic_id,
        details={"is_published": body.is_published},
    )
    return await _one(ctx, topic_id)


@router.get(
    "/{topic_id}",
    response_model=StaffGdTopic,
    responses=error_responses(401, 403, 404, 422),
    summary="One GD topic with its trainer notes",
)
async def staff_get_gd_topic(topic_id: UUID, ctx: StaffDep) -> StaffGdTopic:
    return await _one(ctx, topic_id)


@router.patch(
    "/{topic_id}",
    response_model=StaffGdTopic,
    responses=error_responses(401, 403, 404, 422),
    summary="Edit, publish or hide a GD topic",
)
async def staff_update_gd_topic(topic_id: UUID, body: UpdateGdTopic, ctx: StaffDep) -> StaffGdTopic:
    sent = body.model_fields_set
    updated = await ctx.db.execute(
        """
        update app.gd_topics
        set title = coalesce($2, title),
            category = coalesce($3, category),
            background = coalesce($4, background),
            is_published = coalesce($5, is_published)
        where id = $1
        """,
        topic_id,
        body.title,
        body.category,
        body.background,
        body.is_published,
    )
    if updated != "UPDATE 1":
        raise not_found("GD topic not found.")
    if sent & {"arguments_for", "arguments_against", "facts"}:
        await ctx.db.execute(
            """
            insert into app.gd_topic_notes as n (topic_id, arguments_for, arguments_against, facts)
            values ($1, coalesce($2, ''), coalesce($3, ''), coalesce($4, ''))
            on conflict (topic_id) do update
              set arguments_for = coalesce($2, n.arguments_for),
                  arguments_against = coalesce($3, n.arguments_against),
                  facts = coalesce($4, n.facts)
            """,
            topic_id,
            body.arguments_for,
            body.arguments_against,
            body.facts,
        )
    await ctx.audit(
        "gd_topic.updated",
        entity_type="gd_topic",
        entity_id=topic_id,
        details={"fields": sorted(sent)},
    )
    return await _one(ctx, topic_id)


@router.delete(
    "/{topic_id}",
    status_code=204,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Delete a GD topic (admins only)",
)
async def admin_delete_gd_topic(topic_id: UUID, ctx: AdminDep) -> Response:
    """409 `gd_topic_in_use` while the topic is on a notice board."""
    try:
        deleted = await ctx.db.fetchval(
            "delete from app.gd_topics where id = $1 returning id", topic_id
        )
    except asyncpg.ForeignKeyViolationError as exc:
        raise conflict(
            "gd_topic_in_use",
            "This topic is on a notice board. Take it off the board, or unpublish it instead.",
        ) from exc
    if deleted is None:
        raise not_found("GD topic not found.")
    await ctx.audit("gd_topic.deleted", entity_type="gd_topic", entity_id=topic_id)
    return Response(status_code=204)
