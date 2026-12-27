"""Fun Fact: three vocabulary games on the word bank.

A round is two calls: start (questions, no answers) and submit (every answer
-> score, right answers, each word's meaning and example). The database picks
the words, holds the answers, scores, and enforces the daily cap and the
"first 5 rounds earn points" rule. Nothing here decides a score.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Request
from pydantic import Field

from app.auth.context import Ctx, CtxDep, DeviceDep, FeatureDep
from app.core.errors import error_responses, rate_limited
from app.core.schemas import RequestModel, ResponseModel

router = APIRouter(prefix="/fun-fact", tags=["fun fact"])

Game = Literal["meaning_match", "fill_blank", "scramble"]
Mode = Literal["all", "week"]

_FUN_FACT = [FeatureDep("fun_fact"), DeviceDep]


def _limit(request: Request, ctx: Ctx, action: str) -> None:
    allowed, retry_after = request.app.state.sensitive_limiter.hit(
        f"fun_fact:{action}:{ctx.principal.user_id}"
    )
    if not allowed:
        raise rate_limited(retry_after)


# --- Models --------------------------------------------------------------------


class StartRound(RequestModel):
    game: Game
    # "week": only this week's notice board words
    mode: Mode = "all"


# A choice (0 to 3), or the word typed for a scramble. Strict: "1" is not 1.
Choice = Annotated[int, Field(strict=True, ge=0, le=3)]
Typed = Annotated[str, Field(strict=True, max_length=60)]
Position = Annotated[int, Field(ge=1, le=10)]


class SubmitRound(RequestModel):
    """`answers` maps a question's position to the choice or the typed word.
    A question left out is wrong."""

    answers: dict[Position, Choice | Typed] = Field(max_length=10)


class Question(ResponseModel):
    position: int
    # the word (meaning match), the sentence with a gap (fill the blank), or
    # the meaning (scramble)
    prompt: str
    # four choices; null for a scramble
    options: list[str] | None
    # the word's letters mixed up; scramble only
    scrambled: str | None


class Round(ResponseModel):
    round_id: UUID
    game: Game
    mode: Mode
    total: int
    started_at: datetime
    questions: list[Question]


class RoundReviewItem(Question):
    # what was sent; null when not answered
    given: str | None
    is_correct: bool
    correct_index: int | None
    word: str
    meaning: str
    example: str


class RoundResult(ResponseModel):
    round_id: UUID
    game: Game
    mode: Mode
    score: int
    total: int
    submitted_at: datetime
    # the score, or 0 once today's point rounds are used up
    points_earned: int
    items: list[RoundReviewItem]


class GameState(ResponseModel):
    game: Game
    # words this game can ask, in the whole bank and in this week's list
    words: int
    week_words: int
    can_play: bool
    can_play_week: bool


class OpenRound(ResponseModel):
    round_id: UUID
    game: Game
    mode: Mode


class LeaderboardRow(ResponseModel):
    rank: int
    display_name: str
    points: int
    is_me: bool


class FunFactHome(ResponseModel):
    today: date
    week_start: date
    rounds_today: int
    rounds_limit: int
    rounds_left: int
    # rounds started today that can still earn points
    point_rounds_left: int
    points_today: int
    points_week: int
    points_total: int
    # days played in a row
    streak: int
    # best score in a round, per game played
    best: dict[Game, int]
    games: list[GameState]
    has_week_words: bool
    # an unfinished round to go back to
    open_round: OpenRound | None
    # this week's top 10, and the caller's own row when outside it
    leaderboard: list[LeaderboardRow]


# --- Routes --------------------------------------------------------------------


@router.get(
    "",
    response_model=FunFactHome,
    responses=error_responses(401, 403),
    summary="My Fun Fact page: games, points, streak, best and the weekly top 10",
    dependencies=_FUN_FACT,
)
async def fun_fact_home(ctx: CtxDep) -> FunFactHome:
    data = await ctx.db.fetchval("select app.fun_fact_home()")
    return FunFactHome.model_validate(data)


@router.post(
    "/rounds",
    response_model=Round,
    responses=error_responses(401, 403, 409, 422, 429),
    summary="Start a round, or get back the unfinished one",
    dependencies=_FUN_FACT,
)
async def start_round(body: StartRound, request: Request, ctx: CtxDep) -> Round:
    """Calling again within 30 minutes (a double tap, a reload) returns the
    same round. Starting a different game closes the unfinished round unscored.

    Errors: 409 `fun_fact_not_enough_words`, 409 `fun_fact_no_weekly_words`,
    429 `fun_fact_daily_limit`.
    """
    _limit(request, ctx, "start")
    data = await ctx.db.fetchval(
        "select app.start_fun_fact_round($1::app.word_game, $2::app.word_game_mode)",
        body.game,
        body.mode,
    )
    return Round.model_validate(data)


@router.post(
    "/rounds/{round_id}/submit",
    response_model=RoundResult,
    responses=error_responses(401, 403, 404, 409, 422, 429),
    summary="Submit every answer and get the score and the right answers",
    dependencies=_FUN_FACT,
)
async def submit_round(
    round_id: UUID, body: SubmitRound, request: Request, ctx: CtxDep
) -> RoundResult:
    """Scored by the database. Submitting again returns the stored result.

    Errors: 404 `not_found` (not the caller's round), 409 `fun_fact_round_closed`.
    """
    _limit(request, ctx, "submit")
    data = await ctx.db.fetchval(
        "select app.submit_fun_fact_round($1, $2::jsonb)",
        round_id,
        {str(position): answer for position, answer in body.answers.items()},
    )
    return RoundResult.model_validate(data)
