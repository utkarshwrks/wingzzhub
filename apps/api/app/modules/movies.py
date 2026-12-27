"""Movie recommendations, student side: published films only.

Text and one optional https link to where the film can be watched. Featured
films come first, then the admin's order (newest first until they change it).
"""

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query

from app.auth.context import CtxDep, FeatureDep
from app.core.errors import error_responses, not_found
from app.core.schemas import LimitParam, OffsetParam, PageMeta, ResponseModel

router = APIRouter(prefix="/movies", tags=["movies"])

Difficulty = Literal["easy", "medium", "hard"]

_MOVIES = [FeatureDep("movies")]


class MovieCard(ResponseModel):
    id: UUID
    title: str
    year: int
    genres: list[str]
    difficulty: Difficulty
    why_watch: str
    is_featured: bool


class Movie(MovieCard):
    # words or phrases to notice while watching
    phrases: list[str]
    task: str | None
    # always https; open it in a new tab
    watch_url: str | None


class MoviePage(ResponseModel):
    items: list[MovieCard]
    page: PageMeta
    # every genre a published film has, for the filter
    genres: list[str]


_CARD = "id, title, year, genres, difficulty, why_watch, is_featured"
_WHERE = """
    where is_published
      and ($1::app.movie_difficulty is null or difficulty = $1::app.movie_difficulty)
      and ($2::text is null or genres @> array[$2::text])
"""


@router.get(
    "",
    response_model=MoviePage,
    responses=error_responses(401, 403, 422),
    summary="Recommended films: featured first, then the newest",
    dependencies=_MOVIES,
)
async def list_movies(
    ctx: CtxDep,
    difficulty: Annotated[Difficulty | None, Query()] = None,
    genre: Annotated[str | None, Query(min_length=1, max_length=30)] = None,
    limit: LimitParam = 24,
    offset: OffsetParam = 0,
) -> MoviePage:
    # One statement: the page, the total and the genres for the filter.
    row = await ctx.db.fetchrow(
        f"""
        select coalesce((
                 select jsonb_agg(to_jsonb(p) order by p.is_featured desc, p.sort_order,
                                  p.created_at desc, p.id)
                 from (
                   select {_CARD}, sort_order, created_at from app.movies {_WHERE}
                   order by is_featured desc, sort_order, created_at desc, id
                   limit $3 offset $4
                 ) p), '[]'::jsonb) as items,
               (select count(*) from app.movies {_WHERE}) as total,
               array(select distinct g from app.movies m, unnest(m.genres) as g
                     where m.is_published order by g) as genres
        """,  # noqa: S608  (fixed fragments, bound values)
        difficulty,
        genre,
        limit,
        offset,
    )
    assert row is not None
    return MoviePage(
        items=[MovieCard.model_validate(item) for item in row["items"]],
        page=PageMeta(total=row["total"], limit=limit, offset=offset),
        genres=row["genres"],
    )


@router.get(
    "/{movie_id}",
    response_model=Movie,
    responses=error_responses(401, 403, 404, 422),
    summary="One recommended film",
    dependencies=_MOVIES,
)
async def get_movie(movie_id: UUID, ctx: CtxDep) -> Movie:
    """404 `not_found` for a film that is hidden, for everyone, staff included."""
    row = await ctx.db.fetchrow(
        f"select {_CARD}, phrases, task, watch_url from app.movies "  # noqa: S608
        "where id = $1 and is_published",
        movie_id,
    )
    if row is None:
        raise not_found("Movie not found.")
    return Movie(**dict(row))
