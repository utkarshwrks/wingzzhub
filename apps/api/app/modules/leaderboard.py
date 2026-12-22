"""Leaderboard: real rankings from submitted quiz attempts.

Students cannot select other students' attempts or profiles (row-level
security stops that). The database functions used here are the only window,
and they return a display name, a score and a time: never an email, a phone
number or a user id. The response models below have no field for those either.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query, Request

from app.auth.context import CtxDep, FeatureDep, log_denied
from app.core.errors import error_responses, not_found
from app.core.schemas import LimitParam, OffsetParam, PageMeta, ResponseModel

router = APIRouter(prefix="/leaderboard", tags=["Leaderboard"])

Level = Literal["basic", "intermediate", "advanced"]

_LEADERBOARD = [FeatureDep("leaderboard")]


class LeaderboardQuiz(ResponseModel):
    id: UUID
    title: str
    course_id: UUID
    course_title: str
    level: Level | None
    starts_at: datetime
    ends_at: datetime
    # false while the quiz is still open: the ranking can still change
    is_closed: bool
    # the caller's own result, when they have one
    my_score: int | None
    my_total: int | None


class LeaderboardQuizPage(ResponseModel):
    items: list[LeaderboardQuiz]
    page: PageMeta


class LeaderboardEntry(ResponseModel):
    rank: int
    display_name: str
    score: int
    total: int
    time_seconds: int
    is_me: bool


class QuizLeaderboard(ResponseModel):
    quiz_id: UUID
    # the top `limit`, plus the caller's own row when it is further down
    entries: list[LeaderboardEntry]
    # the caller's own row, or null when they have no submitted attempt
    me: LeaderboardEntry | None


class Topper(ResponseModel):
    rank: int
    display_name: str
    score: int
    total: int
    time_seconds: int


class QuizToppers(ResponseModel):
    quiz_id: UUID
    quiz_title: str
    course_id: UUID
    course_title: str
    level: Level | None
    closed_at: datetime
    toppers: list[Topper]


@router.get(
    "/quizzes",
    response_model=LeaderboardQuizPage,
    responses=error_responses(401, 403, 422),
    summary="Quizzes whose leaderboard the caller may see, newest first",
    dependencies=_LEADERBOARD,
)
async def list_leaderboard_quizzes(
    ctx: CtxDep, limit: LimitParam = 25, offset: OffsetParam = 0
) -> LeaderboardQuizPage:
    """Published quizzes that have opened, in the caller's courses."""
    rows = await ctx.db.fetch(
        """
        select q.id, q.title, q.course_id, c.title as course_title, q.level,
               q.starts_at, q.ends_at, now() >= q.ends_at as is_closed,
               a.score as my_score, a.total as my_total,
               count(*) over () as full_count
        from app.quizzes q
        join app.courses c on c.id = q.course_id
        left join app.quiz_attempts a
          on a.quiz_id = q.id and a.user_id = app.current_user_id()
         and a.submitted_at is not null
        where q.is_published and q.starts_at <= now() and app.can_see_quiz_results(q.id)
        order by q.starts_at desc, q.id
        limit $1 offset $2
        """,
        limit,
        offset,
    )
    if rows:
        total: int = rows[0]["full_count"]
    else:
        total = await ctx.db.fetchval(
            """
            select count(*) from app.quizzes q
            join app.courses c on c.id = q.course_id
            where q.is_published and q.starts_at <= now() and app.can_see_quiz_results(q.id)
            """
        )
    return LeaderboardQuizPage(
        items=[LeaderboardQuiz(**dict(r)) for r in rows],
        page=PageMeta(total=total, limit=limit, offset=offset),
    )


@router.get(
    "/quizzes/{quiz_id}",
    response_model=QuizLeaderboard,
    responses=error_responses(401, 403, 404, 422),
    summary="The ranking of one quiz: score first, then the faster time",
    dependencies=_LEADERBOARD,
)
async def quiz_leaderboard(
    quiz_id: UUID,
    request: Request,
    ctx: CtxDep,
    limit: Annotated[int, Query(ge=1, le=100, description="How many top rows (max 100)")] = 50,
) -> QuizLeaderboard:
    """Errors: 404 `not_found` (no such quiz, a draft, or not one of the
    caller's courses: the three look the same on purpose). Staff previews and
    blocked accounts are left out of the ranking.
    """
    if not await ctx.db.fetchval("select app.can_see_quiz_results($1)", quiz_id):
        log_denied(request, "leaderboard_not_visible", ctx.principal.user_id)
        raise not_found("Quiz not found.")
    # Rows are narrowed to the listed columns here as well as in the function.
    rows = await ctx.db.fetch(
        """
        select rank, display_name, score, total, time_seconds, is_me
        from app.quiz_leaderboard($1, $2)
        """,
        quiz_id,
        limit,
    )
    entries = [LeaderboardEntry(**dict(r)) for r in rows]
    return QuizLeaderboard(
        quiz_id=quiz_id, entries=entries, me=next((e for e in entries if e.is_me), None)
    )


@router.get(
    "/toppers",
    response_model=list[QuizToppers],
    responses=error_responses(401, 403, 422),
    summary="Toppers of the quizzes that closed recently, for the home page",
    dependencies=_LEADERBOARD,
)
async def recent_toppers(
    ctx: CtxDep,
    days: Annotated[int, Query(ge=1, le=31, description="Quizzes closed in the last N days")] = 7,
    top: Annotated[int, Query(ge=1, le=10, description="Rows per quiz")] = 3,
) -> list[QuizToppers]:
    """An empty list, not an error, when the caller has no such quiz."""
    rows = await ctx.db.fetch(
        """
        select quiz_id, quiz_title, course_id, course_title, level, closed_at,
               rank, display_name, score, total, time_seconds
        from app.recent_toppers($1, $2)
        """,
        days,
        top,
    )
    groups: dict[UUID, QuizToppers] = {}
    for row in rows:
        group = groups.get(row["quiz_id"])
        if group is None:
            group = QuizToppers(
                quiz_id=row["quiz_id"],
                quiz_title=row["quiz_title"],
                course_id=row["course_id"],
                course_title=row["course_title"],
                level=row["level"],
                closed_at=row["closed_at"],
                toppers=[],
            )
            groups[row["quiz_id"]] = group
        group.toppers.append(
            Topper(
                rank=row["rank"],
                display_name=row["display_name"],
                score=row["score"],
                total=row["total"],
                time_seconds=row["time_seconds"],
            )
        )
    return list(groups.values())
