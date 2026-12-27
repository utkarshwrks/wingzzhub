"""The signed-in user's own progress: activity by day, streak, totals, courses.

One route, one database statement (`app.my_dashboard()`), the caller's own
rows only. There is no user id anywhere in the request: the function reads
the caller from the transaction, the route takes no parameters and refuses
any query string, so there is nothing to change to ask about someone else.

All days are India days (Asia/Kolkata), worked out in the database.
"""

from __future__ import annotations

from datetime import date, datetime
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from pydantic import Field

from app.auth.context import CtxDep, DeviceDep
from app.core.errors import AppError, ErrorDetail, error_responses
from app.core.schemas import ResponseModel

router = APIRouter(prefix="/me", tags=["me"])


class ActivityDay(ResponseModel):
    """One India calendar day on which the caller did something."""

    date: date
    lessons: int = Field(
        description="Lessons opened, continued or completed that day; each lesson once a day"
    )
    quizzes: int = Field(description="Quiz attempts submitted that day")
    practice: int = Field(
        description=(
            "Question-bank questions revealed or marked as known that day, "
            "plus AI practice sessions finished"
        )
    )
    counselling: int = Field(description="Counselling sessions attended that day")
    total: int = Field(description="The four numbers added up; use it to shade the heatmap")


class Streak(ResponseModel):
    current: int = Field(
        description=(
            "Days in a row with activity, ending today; or ending yesterday when "
            "today has none yet, so a streak is not lost until a whole day is missed"
        )
    )
    longest: int = Field(description="The longest run of days ever, not only in the window")
    active_today: bool


class Totals(ResponseModel):
    lessons_completed: int = Field(description="In the courses the caller can open now")
    lessons_available: int = Field(description="Published lessons in those courses")
    quizzes_taken: int = Field(description="The caller's submitted attempts")
    average_score_percent: int | None = Field(
        description="Mean of the caller's own scores, 0 to 100; null with no attempts"
    )
    best_score_percent: int | None
    practice_questions: int = Field(description="Questions revealed or marked as known")
    ai_sessions: int = Field(description="AI practice sessions finished")
    counselling_attended: int


class NextLesson(ResponseModel):
    id: UUID
    title: str
    module_id: UUID
    module_title: str


class CourseProgress(ResponseModel):
    course_id: UUID
    slug: str
    title: str
    icon: str | None
    lessons_total: int
    lessons_completed: int
    percent: int = Field(description="Rounded down: 100 means every lesson is completed")
    access_until: date | None = Field(description="Last day of access; null when it has no end")
    days_left: int | None = Field(description="Days until access_until; 0 on the last day")
    last_activity_at: datetime | None
    next_lesson: NextLesson | None = Field(
        description="The first published lesson not yet completed; null when all are done"
    )


class RecentQuiz(ResponseModel):
    quiz_id: UUID
    title: str
    course_title: str
    score: int
    total: int = Field(description="The most that could be scored")
    percent: int | None
    submitted_at: datetime
    rank: int | None = Field(
        description=(
            "The caller's place on that quiz's leaderboard, where the leaderboard "
            "is open to them; otherwise null. It can still change while the quiz is open"
        )
    )


class UpcomingSession(ResponseModel):
    booking_id: UUID
    starts_at: datetime = Field(description="UTC")
    ends_at: datetime
    trainer_name: str


class OpenQuiz(ResponseModel):
    id: UUID
    title: str
    course_title: str
    closes_at: datetime


class Upcoming(ResponseModel):
    counselling: UpcomingSession | None = Field(
        description="The caller's next booked session. The meeting link is not here"
    )
    quizzes: list[OpenQuiz] = Field(
        description="Open now, in the caller's courses, not started by them; at most 3"
    )


class WeekActivity(ResponseModel):
    week_start: date = Field(description="The Monday the week starts on, India time")
    lessons: int
    quizzes: int
    practice: int
    counselling: int


class WeekTopic(ResponseModel):
    id: UUID
    title: str


class TopicsOfWeek(ResponseModel):
    """This week's notice board, in brief, for the home page card."""

    week_start: date = Field(description="The Monday of this week, India time")
    gd_topics: list[WeekTopic]
    rc_sets: list[WeekTopic]
    word_count: int = Field(description="Words in the weekly vocabulary")


class Dashboard(ResponseModel):
    today: date = Field(description="Today in India")
    activity_from: date = Field(
        description="The Monday 25 weeks before this week: the first day of the heatmap"
    )
    activity: list[ActivityDay] = Field(
        description=(
            "Only days with activity, oldest first, from activity_from to today. "
            "Fill the other days with zero"
        )
    )
    streak: Streak
    totals: Totals
    courses: list[CourseProgress] = Field(
        description="Active enrolments the caller can open today; ended or paused ones are left out"
    )
    recent_quizzes: list[RecentQuiz] = Field(description="The last 5 submitted, newest first")
    upcoming: Upcoming
    weekly: list[WeekActivity] = Field(
        description="The last 8 weeks, oldest first, this week last; always 8 entries"
    )
    topics_of_week: TopicsOfWeek | None = Field(
        default=None,
        description=(
            "Null when the notice board is not open to the caller or this week "
            "has no published board"
        ),
    )


def no_query_parameters(request: Request, ctx: CtxDep) -> None:
    """This route takes no parameters: any query string is refused, not ignored.

    A `?user_id=` that is silently ignored looks, to someone probing, like a
    filter that might one day work. Asked after the sign-in check, so a caller
    with no session learns nothing about the route.
    """
    if request.url.query:
        raise AppError(
            422,
            "validation_error",
            "The request is not valid.",
            details=[ErrorDetail(field="query", message="This route takes no parameters.")],
        )


@router.get(
    "/dashboard",
    response_model=Dashboard,
    responses=error_responses(401, 403, 422),
    summary="My progress: activity by day, streak, totals, courses, quizzes, what is next",
    dependencies=[Depends(no_query_parameters), DeviceDep],
)
async def my_dashboard(ctx: CtxDep) -> Dashboard:
    """Everything the student dashboard shows, for the signed-in user only.

    It takes no parameters and always answers about the caller. A general user
    or a member of staff gets the same shape, mostly empty. A student whose
    enrolment has ended or is paused gets no courses, quizzes or next lesson.
    Like the quiz and counselling routes, a student is answered only on their
    current device (403 `device_not_current`).

    Days and weeks are India time (Asia/Kolkata); weeks start on Monday.
    """
    data = await ctx.db.fetchval("select app.my_dashboard()")
    return Dashboard.model_validate(data)
