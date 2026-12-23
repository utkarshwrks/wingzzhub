"""Weekly quiz, student side.

The database owns the rules: `app.start_quiz` starts the clock and fixes the
deadline, `app.save_quiz_answer` autosaves one answer, `app.submit_quiz`
scores what was saved. This module never computes a score or a deadline and
never accepts one from the client.

Questions are handed out only through a started attempt, and no response
carries an answer key, an explanation or a score while the attempt is running.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

import asyncpg
from fastapi import APIRouter
from pydantic import Field

from app.auth.context import Ctx, CtxDep, DeviceDep, FeatureDep
from app.core.errors import error_responses, not_found
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel

router = APIRouter(prefix="/quizzes", tags=["quizzes"])

Level = Literal["basic", "intermediate", "advanced"]
QuizStatus = Literal["upcoming", "live", "in_progress", "submitted", "time_over", "closed"]

_QUIZ = [FeatureDep("quiz"), DeviceDep]


class NoBody(RequestModel):
    """These actions take no input. Anything sent (a score, a time) is rejected."""


class QuizQuestion(ResponseModel):
    id: UUID
    position: int
    prompt: str
    options: list[str]


class QuizListItem(ResponseModel):
    id: UUID
    title: str
    course_id: UUID
    course_title: str
    # null = for every level of the course
    level: Level | None
    starts_at: datetime
    ends_at: datetime
    duration_minutes: int
    # null while the quiz has not opened: the questions are not readable yet
    question_count: int | None
    status: QuizStatus
    attempt_id: UUID | None
    # only while status is in_progress
    deadline_at: datetime | None
    remaining_seconds: int | None
    # only once the attempt is closed (submitted or time_over)
    score: int | None
    total: int | None
    time_seconds: int | None
    submitted_at: datetime | None


class QuizListPage(ResponseModel):
    items: list[QuizListItem]
    page: PageMeta
    server_time: datetime


class AttemptResult(ResponseModel):
    attempt_id: UUID
    quiz_id: UUID
    score: int
    total: int
    time_seconds: int
    submitted_at: datetime
    # true when the server closed the attempt because time ran out
    auto_submitted: bool


class SavedAnswer(ResponseModel):
    question_id: UUID
    selected_index: int


class QuizAttempt(ResponseModel):
    attempt_id: UUID
    quiz_id: UUID
    title: str
    duration_minutes: int
    started_at: datetime
    deadline_at: datetime
    server_time: datetime
    remaining_seconds: int
    # false when this call resumed an attempt that already existed
    is_new: bool
    # true when the attempt is already closed: questions and answers are then
    # empty and `result` is filled
    submitted: bool
    result: AttemptResult | None
    questions: list[QuizQuestion]
    answers: list[SavedAnswer]


class SaveAnswer(RequestModel):
    # required; null clears the answer
    selected_index: int | None = Field(ge=0, le=5)


class AnswerSaved(ResponseModel):
    question_id: UUID
    selected_index: int | None
    deadline_at: datetime
    remaining_seconds: int


class ReviewItem(ResponseModel):
    question_id: UUID
    position: int
    prompt: str
    options: list[str]
    selected_index: int | None
    # all three null until the quiz itself has closed
    is_correct: bool | None
    correct_index: int | None
    explanation: str | None


class QuizReview(ResponseModel):
    attempt_id: UUID
    quiz_id: UUID
    title: str
    # null only for a staff member looking at an attempt that is still running
    score: int | None
    total: int | None
    time_seconds: int | None
    submitted_at: datetime | None
    auto_submitted: bool
    # the correct options and explanations are included from this moment on
    key_available: bool
    key_available_at: datetime
    items: list[ReviewItem]


def _status(row: asyncpg.Record) -> QuizStatus:
    now: datetime = row["server_time"]
    if row["attempt_id"] is not None:
        if row["submitted_at"] is not None:
            return "time_over" if row["auto_submitted"] else "submitted"
        return "in_progress" if now <= row["deadline_at"] else "time_over"
    if now < row["starts_at"]:
        return "upcoming"
    return "closed" if now >= row["ends_at"] else "live"


async def _questions(ctx: Ctx, quiz_id: UUID) -> list[QuizQuestion]:
    # Selects the question columns only. Keys live in another table that a
    # student has no policy on.
    rows = await ctx.db.fetch(
        """
        select id, position, prompt, options
        from app.quiz_questions
        where quiz_id = $1
        order by position
        """,
        quiz_id,
    )
    return [QuizQuestion(**dict(r)) for r in rows]


@router.get(
    "",
    response_model=QuizListPage,
    responses=error_responses(401, 403, 422),
    summary="The caller's quizzes, each with a status worked out on the server",
    dependencies=_QUIZ,
)
async def list_quizzes(
    ctx: CtxDep, limit: LimitParam = 25, offset: OffsetParam = 0
) -> QuizListPage:
    """Published quizzes of the caller's courses, newest first.

    status: `upcoming` (not open yet), `live` (open, not started), `in_progress`
    (started, time left), `submitted`, `time_over` (the server closed the
    attempt at its deadline), `closed` (ended and never started).
    """
    # An attempt whose time ran out is closed first, so the list never shows a
    # running attempt that can no longer be answered.
    # The overdue attempts, the total and the clock come in one statement:
    # each statement is a round trip to the database.
    head = await ctx.db.fetchrow(
        """
        select array(
                 select a.id from app.quiz_attempts a
                 where a.user_id = app.current_user_id()
                   and a.submitted_at is null and a.deadline_at < now()
               ) as overdue,
               (select count(*) from app.quizzes q
                join app.courses c on c.id = q.course_id
                where q.is_published) as total,
               now() as server_time
        """
    )
    assert head is not None
    for attempt_id in head["overdue"]:
        await ctx.db.fetch("select * from app.submit_quiz($1)", attempt_id)

    rows = await ctx.db.fetch(
        """
        select q.id, q.title, q.course_id, c.title as course_title, q.level,
               q.starts_at, q.ends_at, q.duration_minutes,
               app.quiz_question_count(q.id) as question_count,
               a.id as attempt_id, a.deadline_at, a.submitted_at,
               coalesce(a.auto_submitted, false) as auto_submitted,
               a.score, a.total, a.time_seconds,
               greatest(0, floor(extract(epoch from a.deadline_at - now())))::integer
                 as remaining_seconds,
               now() as server_time
        from app.quizzes q
        join app.courses c on c.id = q.course_id
        left join app.quiz_attempts a on a.quiz_id = q.id and a.user_id = app.current_user_id()
        where q.is_published
        order by q.starts_at desc, q.id
        limit $1 offset $2
        """,
        limit,
        offset,
    )
    total: int = head["total"]
    server_time: datetime = head["server_time"]

    items: list[QuizListItem] = []
    for row in rows:
        status = _status(row)
        running = status == "in_progress"
        closed = row["submitted_at"] is not None
        items.append(
            QuizListItem(
                id=row["id"],
                title=row["title"],
                course_id=row["course_id"],
                course_title=row["course_title"],
                level=row["level"],
                starts_at=row["starts_at"],
                ends_at=row["ends_at"],
                duration_minutes=row["duration_minutes"],
                question_count=None if status == "upcoming" else row["question_count"],
                status=status,
                attempt_id=row["attempt_id"],
                deadline_at=row["deadline_at"] if running else None,
                remaining_seconds=row["remaining_seconds"] if running else None,
                score=row["score"] if closed else None,
                total=row["total"] if closed else None,
                time_seconds=row["time_seconds"] if closed else None,
                submitted_at=row["submitted_at"],
            )
        )
    return QuizListPage(
        items=items,
        page=PageMeta(total=total, limit=limit, offset=offset),
        server_time=server_time,
    )


async def _result(ctx: Ctx, attempt_id: UUID) -> AttemptResult:
    row = await ctx.db.fetchrow(
        """
        select id as attempt_id, quiz_id, score, total, time_seconds, submitted_at, auto_submitted
        from app.quiz_attempts
        where id = $1 and user_id = app.current_user_id() and submitted_at is not null
        """,
        attempt_id,
    )
    if row is None:
        raise not_found("Attempt not found.")
    return AttemptResult(**dict(row))


@router.post(
    "/{quiz_id}/start",
    response_model=QuizAttempt,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Start the quiz, or resume the attempt already started",
    dependencies=_QUIZ,
)
async def start_quiz(quiz_id: UUID, ctx: CtxDep, body: NoBody | None = None) -> QuizAttempt:
    """The clock starts on the server on the first call. Later calls (a refresh,
    a second tab) return the same attempt, the time that is left and the
    answers saved so far. There is one attempt per student per quiz.

    Errors: 404 `not_found` (no such quiz, a draft, or not one of the caller's
    courses), 409 `quiz_not_open`, 409 `quiz_closed` (ended before the caller
    started).
    """
    # Row-level security shows a student only published quizzes of their own
    # courses, so "not yours" and "does not exist" look the same.
    quiz = await ctx.db.fetchrow(
        "select title, duration_minutes from app.quizzes where id = $1", quiz_id
    )
    if quiz is None:
        raise not_found("Quiz not found.")

    attempt = await ctx.db.fetchrow("select * from app.start_quiz($1)", quiz_id)
    assert attempt is not None
    attempt_id: UUID = attempt["attempt_id"]
    submitted = attempt["submitted_at"] is not None
    server_time: datetime = await ctx.db.fetchval("select now()")

    questions: list[QuizQuestion] = []
    answers: list[SavedAnswer] = []
    result: AttemptResult | None = None
    if submitted:
        result = await _result(ctx, attempt_id)
    else:
        questions = await _questions(ctx, quiz_id)
        saved = await ctx.db.fetch(
            "select question_id, selected_index from app.quiz_attempt_answers "
            "where attempt_id = $1",
            attempt_id,
        )
        answers = [SavedAnswer(**dict(r)) for r in saved]

    return QuizAttempt(
        attempt_id=attempt_id,
        quiz_id=quiz_id,
        title=quiz["title"],
        duration_minutes=quiz["duration_minutes"],
        started_at=attempt["started_at"],
        deadline_at=attempt["deadline_at"],
        server_time=server_time,
        remaining_seconds=attempt["remaining_seconds"],
        is_new=attempt["is_new"],
        submitted=submitted,
        result=result,
        questions=questions,
        answers=answers,
    )


@router.put(
    "/attempts/{attempt_id}/answers/{question_id}",
    response_model=AnswerSaved,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Autosave one answer of a running attempt",
    dependencies=_QUIZ,
)
async def save_answer(
    attempt_id: UUID, question_id: UUID, body: SaveAnswer, ctx: CtxDep
) -> AnswerSaved:
    """Idempotent. `selected_index: null` clears the answer.

    Errors: 404 `not_found` (not the caller's attempt), 409 `attempt_submitted`,
    409 `time_over` (the deadline has passed; submit to get the result),
    422 `invalid_request` (the question is not in this quiz, or the index is
    not one of its options).
    """
    await ctx.db.execute(
        "select app.save_quiz_answer($1, $2, $3)", attempt_id, question_id, body.selected_index
    )
    row = await ctx.db.fetchrow(
        """
        select deadline_at,
               greatest(0, floor(extract(epoch from deadline_at - now())))::integer
                 as remaining_seconds
        from app.quiz_attempts
        where id = $1 and user_id = app.current_user_id()
        """,
        attempt_id,
    )
    assert row is not None
    return AnswerSaved(
        question_id=question_id,
        selected_index=body.selected_index,
        deadline_at=row["deadline_at"],
        remaining_seconds=row["remaining_seconds"],
    )


@router.post(
    "/attempts/{attempt_id}/submit",
    response_model=AttemptResult,
    responses=error_responses(401, 403, 404, 422),
    summary="Submit the attempt and get the result",
    dependencies=_QUIZ,
)
async def submit_quiz(attempt_id: UUID, ctx: CtxDep, body: NoBody | None = None) -> AttemptResult:
    """Scores the answers that were saved. Takes no input.

    Calling it again returns the same result. Calling it after the deadline
    scores what was saved in time, with `auto_submitted: true` and the time
    capped at the deadline.
    """
    await ctx.db.fetch("select * from app.submit_quiz($1)", attempt_id)
    return await _result(ctx, attempt_id)


@router.get(
    "/attempts/{attempt_id}/review",
    response_model=QuizReview,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="The caller's answers after submitting; the key once the quiz has closed",
    dependencies=_QUIZ,
)
async def review_attempt(attempt_id: UUID, ctx: CtxDep) -> QuizReview:
    """Errors: 404 `not_found` (not the caller's attempt), 409
    `attempt_not_submitted`.

    `is_correct`, `correct_index` and `explanation` stay null until the quiz
    itself has closed (`key_available`), so a student who finishes early
    cannot tell anyone which choices were right. Until then the review shows
    the score, the total and the caller's own selections. Staff may open any
    attempt and always get everything.
    """
    items = await ctx.db.fetch("select * from app.quiz_review($1)", attempt_id)
    head = await ctx.db.fetchrow(
        """
        select a.id as attempt_id, a.quiz_id, q.title, a.score, a.total, a.time_seconds,
               a.submitted_at, a.auto_submitted,
               (app.is_staff() or now() >= q.ends_at) as key_available,
               q.ends_at as key_available_at
        from app.quiz_attempts a
        join app.quizzes q on q.id = a.quiz_id
        where a.id = $1
        """,
        attempt_id,
    )
    if head is None:
        raise not_found("Attempt not found.")
    return QuizReview(**dict(head), items=[ReviewItem(**dict(r)) for r in items])
