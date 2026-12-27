"""Staff: the weekly notice board.

One board per week (Monday start, India time), built from the banks: 1 to 5
GD topics, 1 to 5 reading sets and 10 to 30 words. A board is a draft until
published; future weeks can be prepared. `app.save_notice_board` and
`app.publish_notice_board` hold the rules and each runs in one transaction.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Path, Response
from pydantic import Field

from app.auth.context import AdminDep, Ctx, StaffDep
from app.core.content import Level
from app.core.errors import error_responses, not_found
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel

router = APIRouter(prefix="/staff/notice-boards", tags=["staff: notice board"])

WeekStart = Annotated[date, Path(description="The Monday the week starts on")]


class SaveBoard(RequestModel):
    """The three lists are the whole board, in display order. A draft may be
    incomplete; a published board must stay complete."""

    gd_topic_ids: list[UUID] = Field(default_factory=list, max_length=5)
    rc_set_ids: list[UUID] = Field(default_factory=list, max_length=5)
    word_ids: list[UUID] = Field(default_factory=list, max_length=30)


class PublishBoard(RequestModel):
    is_published: bool


class BoardSummary(ResponseModel):
    id: UUID
    week_start: date
    is_published: bool
    published_at: datetime | None
    gd_topic_count: int
    rc_set_count: int
    word_count: int
    updated_at: datetime


class BoardPage(ResponseModel):
    items: list[BoardSummary]
    page: PageMeta
    # the Monday of this week, India time
    current_week: date


class StaffBoardGdTopic(ResponseModel):
    id: UUID
    title: str
    category: str
    is_published: bool


class StaffBoardRcSet(ResponseModel):
    id: UUID
    title: str
    level: Level
    is_published: bool


class StaffBoardWord(ResponseModel):
    id: UUID
    word: str
    meaning: str
    level: Level
    is_published: bool


class StaffBoard(ResponseModel):
    # null while the week has no board yet
    id: UUID | None
    week_start: date
    current_week: date
    is_published: bool
    published_at: datetime | None
    gd_topics: list[StaffBoardGdTopic]
    rc_sets: list[StaffBoardRcSet]
    words: list[StaffBoardWord]
    # what stops the board from being published; null when it is ready
    problem: str | None


_SUMMARY = """
    select b.id, b.week_start, b.is_published, b.published_at, b.updated_at,
           (select count(*) from app.notice_board_gd_topics x where x.board_id = b.id)
             as gd_topic_count,
           (select count(*) from app.notice_board_rc_sets x where x.board_id = b.id)
             as rc_set_count,
           (select count(*) from app.notice_board_words x where x.board_id = b.id) as word_count
    from app.notice_boards b
"""

# One statement: the board of a week with its three lists, or the empty shape.
_BOARD = """
    select b.id, $1::date as week_start, app.week_start(app.today()) as current_week,
           coalesce(b.is_published, false) as is_published, b.published_at,
           coalesce((
             select jsonb_agg(jsonb_build_object(
                      'id', t.id, 'title', t.title, 'category', t.category,
                      'is_published', t.is_published) order by x.position)
             from app.notice_board_gd_topics x join app.gd_topics t on t.id = x.topic_id
             where x.board_id = b.id), '[]'::jsonb) as gd_topics,
           coalesce((
             select jsonb_agg(jsonb_build_object(
                      'id', s.id, 'title', s.title, 'level', s.level,
                      'is_published', s.is_published) order by x.position)
             from app.notice_board_rc_sets x join app.practice_sets s on s.id = x.set_id
             where x.board_id = b.id), '[]'::jsonb) as rc_sets,
           coalesce((
             select jsonb_agg(jsonb_build_object(
                      'id', w.id, 'word', w.word, 'meaning', w.meaning, 'level', w.level,
                      'is_published', w.is_published) order by x.position)
             from app.notice_board_words x join app.words w on w.id = x.word_id
             where x.board_id = b.id), '[]'::jsonb) as words,
           case when b.id is null then 'the board is empty'
                else app.notice_board_problem(b.id) end as problem
    from (select 1) one
    left join app.notice_boards b on b.week_start = $1::date
"""


def _monday(week_start: date) -> date:
    if week_start.isoweekday() != 1:
        raise not_found("A week starts on a Monday.")
    return week_start


async def _board(ctx: Ctx, week_start: date) -> StaffBoard:
    row = await ctx.db.fetchrow(_BOARD, week_start)
    assert row is not None
    return StaffBoard(**dict(row))


@router.get(
    "",
    response_model=BoardPage,
    responses=error_responses(401, 403, 422),
    summary="Every week's board, drafts and future weeks included, newest first",
)
async def staff_list_notice_boards(
    ctx: StaffDep, limit: LimitParam = 25, offset: OffsetParam = 0
) -> BoardPage:
    rows = await ctx.db.fetch(
        _SUMMARY + " order by b.week_start desc limit $1 offset $2", limit, offset
    )
    head = await ctx.db.fetchrow(
        "select (select count(*) from app.notice_boards) as total, "
        "app.week_start(app.today()) as current_week"
    )
    assert head is not None
    return BoardPage(
        items=[BoardSummary(**dict(r)) for r in rows],
        page=PageMeta(total=head["total"], limit=limit, offset=offset),
        current_week=head["current_week"],
    )


@router.get(
    "/{week_start}",
    response_model=StaffBoard,
    responses=error_responses(401, 403, 404, 422),
    summary="The board of one week, or the empty shape when there is none yet",
)
async def staff_get_notice_board(week_start: WeekStart, ctx: StaffDep) -> StaffBoard:
    return await _board(ctx, _monday(week_start))


@router.put(
    "/{week_start}",
    response_model=StaffBoard,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Create the week's board or replace what is on it",
)
async def staff_save_notice_board(
    week_start: WeekStart, body: SaveBoard, ctx: StaffDep
) -> StaffBoard:
    """Idempotent: the lists sent are the whole board.

    Errors: 422 `invalid_request` (an id that is not in its bank, a set that
    is not a reading set, a repeated id, a week too far away), 409
    `notice_board_not_ready` (the board is published and the change would
    leave it incomplete or with an unpublished part).
    """
    board_id: UUID = await ctx.db.fetchval(
        "select app.save_notice_board($1, $2::uuid[], $3::uuid[], $4::uuid[])",
        _monday(week_start),
        body.gd_topic_ids,
        body.rc_set_ids,
        body.word_ids,
    )
    await ctx.audit(
        "notice_board.saved",
        entity_type="notice_board",
        entity_id=board_id,
        details={
            "week_start": week_start.isoformat(),
            "gd_topics": len(body.gd_topic_ids),
            "rc_sets": len(body.rc_set_ids),
            "words": len(body.word_ids),
        },
    )
    return await _board(ctx, week_start)


@router.put(
    "/{week_start}/published",
    response_model=StaffBoard,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Publish or hide the week's board",
)
async def staff_publish_notice_board(
    week_start: WeekStart, body: PublishBoard, ctx: StaffDep
) -> StaffBoard:
    """Publishing is one transaction: 409 `notice_board_not_ready` unless the
    board has 1 to 5 GD topics, 1 to 5 reading sets and 10 to 30 words, every
    one of them published. A board of a future week can be published ahead;
    students see it from its Monday."""
    board_id: UUID | None = await ctx.db.fetchval(
        "select id from app.notice_boards where week_start = $1", _monday(week_start)
    )
    if board_id is None:
        raise not_found("This week has no board yet.")
    await ctx.db.fetchval("select app.publish_notice_board($1, $2)", board_id, body.is_published)
    await ctx.audit(
        "notice_board.published" if body.is_published else "notice_board.unpublished",
        entity_type="notice_board",
        entity_id=board_id,
        details={"week_start": week_start.isoformat()},
    )
    return await _board(ctx, week_start)


@router.delete(
    "/{week_start}",
    status_code=204,
    responses=error_responses(401, 403, 404, 422),
    summary="Delete the week's board (admins only)",
)
async def admin_delete_notice_board(week_start: WeekStart, ctx: AdminDep) -> Response:
    """The bank items that were on it are untouched."""
    board_id: UUID | None = await ctx.db.fetchval(
        "delete from app.notice_boards where week_start = $1 returning id", _monday(week_start)
    )
    if board_id is None:
        raise not_found("This week has no board.")
    await ctx.audit(
        "notice_board.deleted",
        entity_type="notice_board",
        entity_id=board_id,
        details={"week_start": week_start.isoformat()},
    )
    return Response(status_code=204)
