"""The CAT preparation corner, student side.

One database statement (`app.cat_corner`): the caller's own progress by kind,
one page of the practice sets tagged CAT with the caller's best score, and
the courses marked for the corner. A set is opened through the practice-set
routes; a course through the course routes, with their enrolment rules.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query

from app.auth.context import CtxDep, DeviceDep, FeatureDep
from app.core.content import Level
from app.core.errors import error_responses
from app.core.schemas import LimitParam, OffsetParam, PageMeta, ResponseModel

router = APIRouter(prefix="/cat", tags=["CAT corner"])

PracticeKind = Literal["rc", "parajumble"]


class KindProgress(ResponseModel):
    # published CAT sets of this kind
    sets_total: int
    # how many of them the caller has submitted at least once
    sets_attempted: int
    # mean of the caller's attempts of this kind, 0 to 100; null with none
    average_percent: int | None


class CatProgress(ResponseModel):
    rc: KindProgress
    parajumble: KindProgress


class CatSet(ResponseModel):
    id: UUID
    kind: PracticeKind
    title: str
    level: Level
    time_limit_minutes: int | None
    question_count: int
    # the caller's own submitted attempts
    attempts: int
    best_percent: int | None
    last_attempt_at: datetime | None


class CornerCourse(ResponseModel):
    id: UUID
    slug: str
    title: str
    description: str
    icon: str | None
    lesson_count: int
    # false: the course is listed, and opens only once the caller is enrolled
    has_access: bool


class CatCorner(ResponseModel):
    progress: CatProgress
    sets: list[CatSet]
    page: PageMeta
    courses: list[CornerCourse]


@router.get(
    "",
    response_model=CatCorner,
    responses=error_responses(401, 403, 422),
    summary="The CAT corner: my progress, the VARC practice sets and the CAT courses",
    dependencies=[FeatureDep("cat_corner"), DeviceDep],
)
async def get_cat_corner(
    ctx: CtxDep,
    kind: Annotated[PracticeKind | None, Query()] = None,
    level: Annotated[Level | None, Query()] = None,
    limit: LimitParam = 25,
    offset: OffsetParam = 0,
) -> CatCorner:
    """`kind` and `level` filter the list of sets; progress always covers
    every CAT set. Newest sets first."""
    data = await ctx.db.fetchval(
        "select app.cat_corner($1::app.practice_kind, $2::app.level, $3, $4)",
        kind,
        level,
        limit,
        offset,
    )
    return CatCorner(
        progress=data["progress"],
        sets=data["sets"],
        page=PageMeta(total=data["sets_total"], limit=limit, offset=offset),
        courses=data["courses"],
    )
