"""Admin: movie recommendations.

Add, edit, reorder, feature, publish, unpublish and delete. A film is text
only: no file, no poster, no player. The "where to watch" link must be a plain
https address; the API checks it and the database checks it again.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query, Response
from pydantic import AfterValidator, Field, field_validator

from app.auth.context import AdminDep, Ctx
from app.core.content import HttpsUrl, PlainText, SingleLine, like_pattern
from app.core.errors import error_responses, not_found
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel

router = APIRouter(prefix="/admin/movies", tags=["admin: movies"])

Difficulty = Literal["easy", "medium", "hard"]

Title = Annotated[str, Field(min_length=1, max_length=200), SingleLine]
WhyWatch = Annotated[str, Field(min_length=1, max_length=500), PlainText]
Task = Annotated[str, Field(min_length=1, max_length=500), PlainText]
Phrase = Annotated[str, Field(min_length=1, max_length=120), SingleLine]


def _genre(value: str) -> str:
    """Genres are compared exactly, so they are stored in one shape."""
    return " ".join(value.split()).title()


Genre = Annotated[str, Field(min_length=1, max_length=30), SingleLine, AfterValidator(_genre)]
Genres = Annotated[list[Genre], Field(min_length=1, max_length=5)]
Phrases = Annotated[list[Phrase], Field(min_length=5, max_length=10)]


def _distinct(values: list[str] | None) -> list[str] | None:
    if values is not None and len({v.casefold() for v in values}) != len(values):
        raise ValueError("each entry may appear once")
    return values


class CreateMovie(RequestModel):
    title: Title
    year: int = Field(ge=1900, le=2100)
    genres: Genres
    difficulty: Difficulty
    why_watch: WhyWatch
    phrases: Phrases
    task: Task | None = None
    watch_url: HttpsUrl | None = None
    is_featured: bool = False
    is_published: bool = False

    _unique = field_validator("genres", "phrases")(_distinct)


class UpdateMovie(RequestModel):
    """Only the fields that are sent change. `task: null` and `watch_url: null`
    clear those fields."""

    title: Title | None = None
    year: int | None = Field(default=None, ge=1900, le=2100)
    genres: Genres | None = None
    difficulty: Difficulty | None = None
    why_watch: WhyWatch | None = None
    phrases: Phrases | None = None
    task: Task | None = None
    watch_url: HttpsUrl | None = None
    is_featured: bool | None = None
    is_published: bool | None = None

    _unique = field_validator("genres", "phrases")(_distinct)


class ReorderMovies(RequestModel):
    # the new order; films left out keep their old position numbers
    ids: list[UUID] = Field(min_length=1, max_length=1000)


class AdminMovie(ResponseModel):
    id: UUID
    title: str
    year: int
    genres: list[str]
    difficulty: Difficulty
    why_watch: str
    phrases: list[str]
    task: str | None
    watch_url: str | None
    is_featured: bool
    is_published: bool
    sort_order: int
    created_at: datetime
    updated_at: datetime


class AdminMoviePage(ResponseModel):
    items: list[AdminMovie]
    page: PageMeta


_SELECT = """
    select id, title, year, genres, difficulty, why_watch, phrases, task, watch_url,
           is_featured, is_published, sort_order, created_at, updated_at
    from app.movies
"""


async def _one(ctx: Ctx, movie_id: UUID) -> AdminMovie:
    row = await ctx.db.fetchrow(_SELECT + " where id = $1", movie_id)
    if row is None:
        raise not_found("Movie not found.")
    return AdminMovie(**dict(row))


@router.get(
    "",
    response_model=AdminMoviePage,
    responses=error_responses(401, 403, 422),
    summary="Every film, hidden ones included, in the order students see",
)
async def admin_list_movies(
    ctx: AdminDep,
    q: Annotated[str | None, Query(max_length=100)] = None,
    limit: LimitParam = 100,
    offset: OffsetParam = 0,
) -> AdminMoviePage:
    pattern = like_pattern(q)
    rows = await ctx.db.fetch(
        _SELECT
        + " where ($1::text is null or title ilike $1)"
        + " order by is_featured desc, sort_order, created_at desc, id limit $2 offset $3",
        pattern,
        limit,
        offset,
    )
    total: int = await ctx.db.fetchval(
        "select count(*) from app.movies where ($1::text is null or title ilike $1)", pattern
    )
    return AdminMoviePage(
        items=[AdminMovie(**dict(r)) for r in rows],
        page=PageMeta(total=total, limit=limit, offset=offset),
    )


@router.post(
    "",
    response_model=AdminMovie,
    status_code=201,
    responses=error_responses(401, 403, 422),
    summary="Add a film at the top of the list",
)
async def admin_create_movie(body: CreateMovie, ctx: AdminDep) -> AdminMovie:
    movie_id: UUID = await ctx.db.fetchval(
        """
        insert into app.movies
          (title, year, genres, difficulty, why_watch, phrases, task, watch_url,
           is_featured, is_published, created_by, sort_order)
        values ($1, $2, $3::text[], $4::app.movie_difficulty, $5, $6::text[], $7, $8, $9, $10, $11,
                coalesce((select min(sort_order) from app.movies), 0) - 10)
        returning id
        """,
        body.title,
        body.year,
        body.genres,
        body.difficulty,
        body.why_watch,
        body.phrases,
        body.task,
        body.watch_url,
        body.is_featured,
        body.is_published,
        ctx.principal.user_id,
    )
    await ctx.audit(
        "movie.created",
        entity_type="movie",
        entity_id=movie_id,
        details={"is_published": body.is_published, "is_featured": body.is_featured},
    )
    return await _one(ctx, movie_id)


@router.put(
    "/order",
    response_model=AdminMoviePage,
    responses=error_responses(401, 403, 422),
    summary="Set the order of the films",
)
async def admin_reorder_movies(body: ReorderMovies, ctx: AdminDep) -> AdminMoviePage:
    """Featured films stay ahead of the rest; the order applies within each."""
    await ctx.db.execute("select app.reorder_movies($1::uuid[])", body.ids)
    await ctx.audit("movie.reordered", entity_type="movie", details={"count": len(body.ids)})
    return await admin_list_movies(ctx, None, 100, 0)


@router.patch(
    "/{movie_id}",
    response_model=AdminMovie,
    responses=error_responses(401, 403, 404, 422),
    summary="Edit, feature, publish or hide a film",
)
async def admin_update_movie(movie_id: UUID, body: UpdateMovie, ctx: AdminDep) -> AdminMovie:
    sent = body.model_fields_set
    updated = await ctx.db.execute(
        """
        update app.movies
        set title = coalesce($2, title),
            year = coalesce($3, year),
            genres = coalesce($4::text[], genres),
            difficulty = coalesce($5::app.movie_difficulty, difficulty),
            why_watch = coalesce($6, why_watch),
            phrases = coalesce($7::text[], phrases),
            task = case when $8::boolean then $9::text else task end,
            watch_url = case when $10::boolean then $11::text else watch_url end,
            is_featured = coalesce($12, is_featured),
            is_published = coalesce($13, is_published)
        where id = $1
        """,
        movie_id,
        body.title,
        body.year,
        body.genres,
        body.difficulty,
        body.why_watch,
        body.phrases,
        "task" in sent,
        body.task,
        "watch_url" in sent,
        body.watch_url,
        body.is_featured,
        body.is_published,
    )
    if updated != "UPDATE 1":
        raise not_found("Movie not found.")
    await ctx.audit(
        "movie.updated", entity_type="movie", entity_id=movie_id, details={"fields": sorted(sent)}
    )
    return await _one(ctx, movie_id)


@router.delete(
    "/{movie_id}",
    status_code=204,
    responses=error_responses(401, 403, 404, 422),
    summary="Delete a film",
)
async def admin_delete_movie(movie_id: UUID, ctx: AdminDep) -> Response:
    deleted = await ctx.db.execute("delete from app.movies where id = $1", movie_id)
    if deleted != "DELETE 1":
        raise not_found("Movie not found.")
    await ctx.audit("movie.deleted", entity_type="movie", entity_id=movie_id)
    return Response(status_code=204)
