"""The library: newsletters, articles, YouTube channels and novels, as links."""

from __future__ import annotations

from typing import Literal, get_args
from uuid import UUID

from fastapi import APIRouter

from app.auth.context import CtxDep, FeatureDep
from app.core.errors import error_responses
from app.core.schemas import ResponseModel

router = APIRouter(prefix="/library", tags=["library"])

LibraryKind = Literal["newsletter", "article", "youtube", "novel"]
LIBRARY_KINDS: tuple[LibraryKind, ...] = get_args(LibraryKind)


class LibraryItem(ResponseModel):
    id: UUID
    title: str
    url: str
    author: str | None
    description: str | None


class LibrarySection(ResponseModel):
    kind: LibraryKind
    items: list[LibraryItem]


class Library(ResponseModel):
    # Always the four sections, in display order; a section may be empty.
    sections: list[LibrarySection]


@router.get(
    "",
    response_model=Library,
    responses=error_responses(401, 403),
    summary="The library, grouped by section",
    dependencies=[FeatureDep("library")],
)
async def get_library(ctx: CtxDep) -> Library:
    """Published items only, for everyone, staff included."""
    rows = await ctx.db.fetch(
        """
        select id, kind, title, url, author, description
        from app.library_items
        where is_published
        order by kind, sort_order, created_at desc, id
        limit 2000
        """
    )
    by_kind: dict[str, list[LibraryItem]] = {kind: [] for kind in LIBRARY_KINDS}
    for row in rows:
        data = dict(row)
        by_kind[data.pop("kind")].append(LibraryItem(**data))
    return Library(
        sections=[LibrarySection(kind=kind, items=by_kind[kind]) for kind in LIBRARY_KINDS]
    )
