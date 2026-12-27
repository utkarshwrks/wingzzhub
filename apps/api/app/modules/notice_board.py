"""The notice board: topics of the week, student side.

One database statement per screen. `app.notice_board()` returns the board of
the week asked for (the current one by default) and a page of the weeks that
have one. It answers only with a published board whose week has begun, and
only with its published parts; a draft, a week still to come and a week with
no board all look the same: `board: null`.

The weekly vocabulary is the one place a student reads the word bank as a
list. GD topics carry the title, category and background, never the trainer
notes.
"""

from __future__ import annotations

from datetime import date
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query

from app.auth.context import CtxDep, DeviceDep, FeatureDep
from app.core.content import Level
from app.core.errors import error_responses
from app.core.schemas import ResponseModel

router = APIRouter(prefix="/notice-board", tags=["notice board"])

_BOARD = [FeatureDep("notice_board"), DeviceDep]


class BoardGdTopic(ResponseModel):
    id: UUID
    title: str
    category: str


class BoardRcSet(ResponseModel):
    id: UUID
    title: str
    level: Level
    track: Literal["general", "cat"]
    time_limit_minutes: int | None
    question_count: int
    # the caller's best result so far, 0 to 100; null before a first attempt
    best_percent: int | None


class BoardWord(ResponseModel):
    id: UUID
    word: str
    part_of_speech: str
    meaning: str
    example: str
    level: Level


class Board(ResponseModel):
    gd_topics: list[BoardGdTopic]
    rc_sets: list[BoardRcSet]
    words: list[BoardWord]


class NoticeBoard(ResponseModel):
    # the Monday of this week, India time
    current_week: date
    # the Monday of the week this answer is about
    week_start: date
    # null when that week has no published board, or has not begun
    board: Board | None
    # Mondays of the weeks that have a board, newest first: one page of them
    weeks: list[date]
    weeks_total: int


class GdTopicPage(ResponseModel):
    id: UUID
    title: str
    category: str
    background: str
    # the weeks this topic was on the board, newest first
    weeks: list[date]


@router.get(
    "",
    response_model=NoticeBoard,
    responses=error_responses(401, 403, 422),
    summary="Topics of the week: GD topics, reading sets and the weekly vocabulary",
    dependencies=_BOARD,
)
async def get_notice_board(
    ctx: CtxDep,
    week: Annotated[
        date | None, Query(description="Any day of the week wanted; default this week")
    ] = None,
    limit: Annotated[int, Query(ge=1, le=100, description="Weeks per page (max 100)")] = 12,
    offset: Annotated[int, Query(ge=0, le=100_000)] = 0,
) -> NoticeBoard:
    data = await ctx.db.fetchval("select app.notice_board($1, $2, $3)", week, limit, offset)
    return NoticeBoard.model_validate(data)


@router.get(
    "/gd-topics/{topic_id}",
    response_model=GdTopicPage,
    responses=error_responses(401, 403, 404, 422),
    summary="One GD topic that has been on the board",
    dependencies=_BOARD,
)
async def get_board_gd_topic(topic_id: UUID, ctx: CtxDep) -> GdTopicPage:
    """404 `not_found` for a topic that is a draft or has never been on a
    published board: students reach topics only through the board."""
    data = await ctx.db.fetchval("select app.notice_gd_topic($1)", topic_id)
    return GdTopicPage.model_validate(data)
