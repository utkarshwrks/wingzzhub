"""Admin: the library manager."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import APIRouter, Query, Response
from pydantic import Field, field_validator

from app.auth.context import AdminDep, Ctx
from app.core.errors import error_responses, not_found
from app.core.schemas import RequestModel, ResponseModel
from app.modules.library import LibraryKind

router = APIRouter(prefix="/admin/library", tags=["admin: library"])


def https_url(value: str) -> str:
    """Library links open in the student's browser, so only plain https links."""
    message = "Enter a link that starts with https://"
    if any(c.isspace() or ord(c) < 32 for c in value):
        raise ValueError(message)
    try:
        parts = urlsplit(value)
        host = parts.hostname
    except ValueError as exc:
        raise ValueError(message) from exc
    if parts.scheme.lower() != "https" or not host or "." not in host or parts.username:
        raise ValueError(message)
    return "https://" + value[value.index("://") + 3 :]


Title = Annotated[str, Field(min_length=1, max_length=200)]
Url = Annotated[str, Field(min_length=1, max_length=2000)]
Author = Annotated[str, Field(min_length=1, max_length=120)]
Description = Annotated[str, Field(min_length=1, max_length=1000)]


class CreateLibraryItem(RequestModel):
    kind: LibraryKind
    title: Title
    url: Url
    author: Author | None = None
    description: Description | None = None
    is_published: bool = True

    _https = field_validator("url")(https_url)


class UpdateLibraryItem(RequestModel):
    """Only the fields that are sent change. `is_published: false` hides the item."""

    title: Title | None = None
    url: Url | None = None
    author: Author | None = None
    description: Description | None = None
    is_published: bool | None = None

    @field_validator("url")
    @classmethod
    def _https(cls, value: str | None) -> str | None:
        return None if value is None else https_url(value)


class ReorderLibrary(RequestModel):
    kind: LibraryKind
    # Every id must belong to the section; the list is the new order.
    ids: list[UUID] = Field(min_length=1, max_length=1000)


class AdminLibraryItem(ResponseModel):
    id: UUID
    kind: LibraryKind
    title: str
    url: str
    author: str | None
    description: str | None
    sort_order: int
    is_published: bool
    created_at: datetime
    updated_at: datetime


_SELECT = """
    select id, kind, title, url, author, description, sort_order, is_published,
           created_at, updated_at
    from app.library_items
"""
_ORDER = " order by kind, sort_order, created_at desc, id"


async def _one(ctx: Ctx, item_id: UUID) -> AdminLibraryItem:
    row = await ctx.db.fetchrow(_SELECT + " where id = $1", item_id)
    if row is None:
        raise not_found("Library item not found.")
    return AdminLibraryItem(**dict(row))


@router.get(
    "",
    response_model=list[AdminLibraryItem],
    responses=error_responses(401, 403, 422),
    summary="Every library item, hidden ones included",
)
async def admin_list_library(
    ctx: AdminDep, kind: Annotated[LibraryKind | None, Query()] = None
) -> list[AdminLibraryItem]:
    rows = await ctx.db.fetch(
        _SELECT
        + " where ($1::app.library_kind is null or kind = $1::app.library_kind)"
        + _ORDER
        + " limit 4000",
        kind,
    )
    return [AdminLibraryItem(**dict(r)) for r in rows]


@router.post(
    "",
    response_model=AdminLibraryItem,
    status_code=201,
    responses=error_responses(401, 403, 422),
    summary="Add a library item at the end of its section",
)
async def admin_create_library_item(body: CreateLibraryItem, ctx: AdminDep) -> AdminLibraryItem:
    item_id: UUID = await ctx.db.fetchval(
        """
        insert into app.library_items
          (kind, title, url, author, description, is_published, created_by, sort_order)
        values ($1::app.library_kind, $2, $3, $4, $5, $6, $7,
                coalesce((select max(sort_order) from app.library_items
                          where kind = $1::app.library_kind), 0) + 10)
        returning id
        """,
        body.kind,
        body.title,
        body.url,
        body.author,
        body.description,
        body.is_published,
        ctx.principal.user_id,
    )
    await ctx.audit(
        "library.created",
        entity_type="library_item",
        entity_id=item_id,
        details={"kind": body.kind},
    )
    return await _one(ctx, item_id)


@router.put(
    "/order",
    response_model=list[AdminLibraryItem],
    responses=error_responses(401, 403, 422),
    summary="Set the order of one section",
)
async def admin_reorder_library(body: ReorderLibrary, ctx: AdminDep) -> list[AdminLibraryItem]:
    """Items of the section that are left out keep their old position numbers."""
    await ctx.db.execute(
        "select app.reorder_library($1::app.library_kind, $2::uuid[])", body.kind, body.ids
    )
    await ctx.audit("library.reordered", details={"kind": body.kind, "count": len(body.ids)})
    return await admin_list_library(ctx, body.kind)


@router.patch(
    "/{item_id}",
    response_model=AdminLibraryItem,
    responses=error_responses(401, 403, 404, 422),
    summary="Edit, hide or show a library item",
)
async def admin_update_library_item(
    item_id: UUID, body: UpdateLibraryItem, ctx: AdminDep
) -> AdminLibraryItem:
    sent = body.model_fields_set
    updated = await ctx.db.execute(
        """
        update app.library_items
        set title = coalesce($2, title),
            url = coalesce($3, url),
            author = case when $4::boolean then $5::text else author end,
            description = case when $6::boolean then $7::text else description end,
            is_published = coalesce($8, is_published)
        where id = $1
        """,
        item_id,
        body.title,
        body.url,
        "author" in sent,
        body.author,
        "description" in sent,
        body.description,
        body.is_published,
    )
    if updated != "UPDATE 1":
        raise not_found("Library item not found.")
    await ctx.audit(
        "library.updated",
        entity_type="library_item",
        entity_id=item_id,
        details={"fields": sorted(sent)},
    )
    return await _one(ctx, item_id)


@router.delete(
    "/{item_id}",
    status_code=204,
    responses=error_responses(401, 403, 404, 422),
    summary="Delete a library item",
)
async def admin_delete_library_item(item_id: UUID, ctx: AdminDep) -> Response:
    deleted = await ctx.db.execute("delete from app.library_items where id = $1", item_id)
    if deleted != "DELETE 1":
        raise not_found("Library item not found.")
    await ctx.audit("library.deleted", entity_type="library_item", entity_id=item_id)
    return Response(status_code=204)
