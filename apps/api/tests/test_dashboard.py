"""GET /me/dashboard: the caller's own progress, and nobody else's.

Each test builds its own course through the admin API, so the counts are not
touched by what other tests leave in the seeded courses. Times are written
straight into the database, relative to today in India.
"""

from __future__ import annotations

import datetime as dt
import json
import uuid
from typing import Any
from uuid import UUID

import asyncpg
import httpx
import pytest

from tests.conftest import Actor, AsApi, World, build_course, make_token
from tests.helpers_counselling import make_trainer, use_device
from tests.helpers_people import on_other_device
from tests.helpers_question_bank import set_feature
from tests.helpers_quiz import SECRET_EXPLANATION, close_quiz, make_quiz, record_attempt

URL = "/api/v1/me/dashboard"

TOP_LEVEL = {
    "today", "activity_from", "activity", "streak", "totals", "courses", "recent_quizzes",
    "upcoming", "weekly", "topics_of_week",
}  # fmt: skip


async def india(world: World, days_ago: int, clock: str = "12:00") -> dt.datetime:
    """A moment `days_ago` India days back, at `clock` India time."""
    moment: dt.datetime = await world.db.fetchval(
        "select ((app.today() - $1::int) + $2::time) at time zone 'Asia/Kolkata'",
        days_ago,
        dt.time.fromisoformat(clock),
    )
    return moment


async def india_day(world: World, days_ago: int = 0) -> str:
    day: dt.date = await world.db.fetchval("select app.today() - $1::int", days_ago)
    return day.isoformat()


async def opened(world: World, actor: Actor, lesson: str | UUID, when: dt.datetime) -> None:
    await world.db.execute(
        "insert into app.access_log (user_id, resource_type, resource_id, at) "
        "values ($1, 'lesson', $2, $3)",
        actor.id,
        UUID(str(lesson)),
        when,
    )


async def completed(world: World, actor: Actor, lesson: str | UUID, when: dt.datetime) -> None:
    await world.db.execute(
        "insert into app.lesson_progress (user_id, lesson_id, status, completed_at, updated_at) "
        "values ($1, $2, 'completed', $3, $3)",
        actor.id,
        UUID(str(lesson)),
        when,
    )


async def new_student(
    world: World, client: httpx.AsyncClient, *, lessons: int = 3, **enroll: Any
) -> tuple[Actor, dict[str, Any]]:
    """A student on their device, enrolled in a course of their own."""
    admin = await world.user("admin")
    course = await build_course(client, admin, lessons=lessons)
    student = await world.user("student", full_name="Meera Dashboard")
    await world.enroll(student, course["slug"], **enroll)
    await use_device(world, student)
    return student, course


async def dashboard(client: httpx.AsyncClient, actor: Actor) -> dict[str, Any]:
    response = await client.get(URL, headers=actor.headers)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def code(response: httpx.Response) -> str:
    value: str = response.json()["error"]["code"]
    return value


# --- Shape ----------------------------------------------------------------------


async def test_a_new_student_gets_the_whole_shape_with_nothing_in_it(
    client: httpx.AsyncClient, world: World
) -> None:
    student, course = await new_student(world, client)
    body = await dashboard(client, student)

    assert set(body) == TOP_LEVEL
    assert body["today"] == await india_day(world)
    start = dt.date.fromisoformat(body["activity_from"])
    assert start.isoweekday() == 1  # a Monday
    assert (dt.date.fromisoformat(body["today"]) - start).days in range(25 * 7, 26 * 7)
    assert body["activity"] == []
    assert body["streak"] == {"current": 0, "longest": 0, "active_today": False}
    assert body["totals"] == {
        "lessons_completed": 0,
        "lessons_available": 3,
        "quizzes_taken": 0,
        "average_score_percent": None,
        "best_score_percent": None,
        "practice_questions": 0,
        "ai_sessions": 0,
        "counselling_attended": 0,
    }
    (card,) = body["courses"]
    assert card["course_id"] == course["course"] and card["slug"] == course["slug"]
    assert (card["lessons_total"], card["lessons_completed"], card["percent"]) == (3, 0, 0)
    assert card["days_left"] == 90 and card["last_activity_at"] is None
    assert card["next_lesson"]["id"] == course["lessons"][0]
    assert card["next_lesson"]["module_id"] == course["module"]
    assert card["next_lesson"]["module_title"] == "Module one"
    assert body["recent_quizzes"] == []
    assert body["upcoming"] == {"counselling": None, "quizzes": []}
    assert len(body["weekly"]) == 8
    weeks = [dt.date.fromisoformat(w["week_start"]) for w in body["weekly"]]
    assert all(w.isoweekday() == 1 for w in weeks)
    assert weeks == sorted(weeks) and weeks[-1] <= dt.date.fromisoformat(body["today"])
    assert (dt.date.fromisoformat(body["today"]) - weeks[-1]).days < 7
    assert all(
        (w["lessons"], w["quizzes"], w["practice"], w["counselling"]) == (0, 0, 0, 0)
        for w in body["weekly"]
    )


async def test_a_general_user_and_staff_get_the_same_shape_empty(
    client: httpx.AsyncClient, world: World
) -> None:
    for role in ("user", "trainer", "admin"):
        body = await dashboard(client, await world.user(role))
        assert set(body) == TOP_LEVEL
        assert body["activity"] == [] and body["courses"] == [] and body["recent_quizzes"] == []
        assert body["streak"]["current"] == 0 and body["totals"]["lessons_available"] == 0
        assert body["upcoming"] == {"counselling": None, "quizzes": []}
        assert len(body["weekly"]) == 8


async def test_it_is_one_statement(
    client: httpx.AsyncClient, world: World, caplog: pytest.LogCaptureFixture
) -> None:
    import logging

    student, _ = await new_student(world, client)
    with caplog.at_level(logging.INFO, logger="wingz.access"):
        response = await client.get(URL, headers=student.headers)
    assert response.status_code == 200
    (line,) = [r for r in caplog.records if r.name == "wingz.access"]
    # BEGIN, who is calling (with the device check), the dashboard, COMMIT.
    assert line.db_statements == 4  # type: ignore[attr-defined]


# --- Activity and streaks -------------------------------------------------------


async def test_a_day_is_an_india_day(client: httpx.AsyncClient, world: World) -> None:
    student, course = await new_student(world, client)
    first, second, _ = course["lessons"]
    three_days_ago = dt.date.fromisoformat(await india_day(world, 3))
    # 18:15 UTC is 23:45 in India: still that day. 18:45 UTC is 00:15 the next day.
    late_evening = dt.datetime.combine(three_days_ago, dt.time(18, 15), dt.UTC)
    after_midnight = dt.datetime.combine(three_days_ago, dt.time(18, 45), dt.UTC)
    await completed(world, student, first, late_evening)
    await completed(world, student, second, after_midnight)

    body = await dashboard(client, student)
    assert [(d["date"], d["lessons"]) for d in body["activity"]] == [
        (three_days_ago.isoformat(), 1),
        ((three_days_ago + dt.timedelta(days=1)).isoformat(), 1),
    ]


async def test_every_kind_of_activity_is_counted_on_its_day(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any], counselling_open: None
) -> None:
    student, course = await new_student(world, client)
    first, second, _ = course["lessons"]
    day = await india(world, 2)

    # Lessons: one opened twice and completed (once), another only opened.
    await opened(world, student, first, day)
    await opened(world, student, first, day + dt.timedelta(hours=1))
    await completed(world, student, first, day + dt.timedelta(hours=2))
    await opened(world, student, second, day)
    # A quiz.
    quiz = await make_quiz(world, course["slug"])
    attempt = await record_attempt(world, quiz, student, score=2)
    await world.db.execute(
        "update app.quiz_attempts set submitted_at = $2 where id = $1", attempt, day
    )
    # Practice: one question revealed, one only bookmarked (not practice), one AI session.
    questions = [
        await world.db.fetchval(
            "insert into app.questions (topic, kind, source_url, prompt, content_hash) "
            "values ('Aptitude', (enum_range(null::app.question_kind))[1], "
            "'https://example.com/q', 'What is 2 + 2?', $1) returning id",
            uuid.uuid4().hex * 2,
        )
        for _ in range(2)
    ]
    await world.db.execute(
        "insert into app.question_progress "
        "(user_id, question_id, revealed_count, bookmarked, first_seen_at, updated_at) "
        "values ($1, $2, 1, false, $4, $4), ($1, $3, 0, true, $4, $4)",
        student.id,
        *questions,
        day,
    )
    await world.db.execute(
        "insert into app.ai_sessions (user_id, kind, topic, status, started_at, finished_at) "
        "values ($1, 'extempore', 'My city', 'finished', $2, $2), "
        "       ($1, 'extempore', 'My school', 'abandoned', $2, $2)",
        student.id,
        day,
    )
    # Counselling: one attended, one missed.
    trainer = await make_trainer(world, admin_db)
    for status, hours in (("completed", 3), ("no_show", 5)):
        await world.db.execute(
            "insert into app.bookings (series_id, trainer_id, student_id, starts_at, ends_at, status) "
            "values (gen_random_uuid(), $1, $2, $3::timestamptz, "
            "$3::timestamptz + interval '30 minutes', "
            "$4::app.booking_status)",
            trainer.id,
            student.id,
            day + dt.timedelta(hours=hours),
            status,
        )

    body = await dashboard(client, student)
    assert body["activity"] == [
        {
            "date": await india_day(world, 2),
            "lessons": 2,
            "quizzes": 1,
            "practice": 2,
            "counselling": 1,
            "total": 6,
        }
    ]
    totals = body["totals"]
    assert (totals["lessons_completed"], totals["lessons_available"]) == (1, 3)
    assert (totals["quizzes_taken"], totals["average_score_percent"]) == (1, 67)
    assert totals["best_score_percent"] == 67
    assert (totals["practice_questions"], totals["ai_sessions"]) == (1, 1)
    assert totals["counselling_attended"] == 1
    assert sum(w["lessons"] for w in body["weekly"]) == 2
    assert sum(w["quizzes"] + w["practice"] + w["counselling"] for w in body["weekly"]) == 4
    (card,) = body["courses"]
    assert (card["lessons_completed"], card["percent"]) == (1, 33)
    assert card["next_lesson"]["id"] == second
    assert card["last_activity_at"] is not None


@pytest.mark.parametrize(
    ("active_days_ago", "current", "longest", "active_today"),
    [
        ([0, 1, 2], 3, 3, True),
        # Nothing yet today: yesterday's run still counts.
        ([1, 2, 3, 4], 4, 4, False),
        # A whole day missed: the run is over.
        ([2, 3, 4], 0, 3, False),
        # A gap splits the run; the longer, older one is the longest.
        ([0, 1, 3, 4, 5, 6], 2, 4, True),
        ([0], 1, 1, True),
        # The longest run can be older than the 26 weeks shown.
        ([0, 300, 301, 302], 1, 3, True),
    ],
)
async def test_streaks(
    client: httpx.AsyncClient,
    world: World,
    active_days_ago: list[int],
    current: int,
    longest: int,
    active_today: bool,
) -> None:
    student, course = await new_student(world, client, lessons=1)
    for days_ago in active_days_ago:
        await opened(world, student, course["lesson"], await india(world, days_ago))
    body = await dashboard(client, student)
    assert body["streak"] == {"current": current, "longest": longest, "active_today": active_today}
    shown = [d for d in active_days_ago if d < 175]
    assert len(body["activity"]) == len(shown)
    assert all(d["date"] >= body["activity_from"] for d in body["activity"])


async def test_the_weekly_chart_puts_days_in_their_monday_week(
    client: httpx.AsyncClient, world: World
) -> None:
    student, course = await new_student(world, client, lessons=1)
    today = dt.date.fromisoformat(await india_day(world))
    monday = today - dt.timedelta(days=today.isoweekday() - 1)
    # The Sunday before this week belongs to last week.
    sunday_ago = (today - monday).days + 1
    await opened(world, student, course["lesson"], await india(world, sunday_ago, "23:30"))
    await opened(world, student, course["lesson"], await india(world, 0, "00:10"))
    weekly = (await dashboard(client, student))["weekly"]
    assert weekly[-1] == {
        "week_start": monday.isoformat(), "lessons": 1, "quizzes": 0, "practice": 0,
        "counselling": 0,
    }  # fmt: skip
    assert weekly[-2]["week_start"] == (monday - dt.timedelta(days=7)).isoformat()
    assert weekly[-2]["lessons"] == 1


# --- Courses, quizzes, what is next ----------------------------------------------


async def test_the_next_lesson_skips_what_is_done_and_what_is_not_published(
    client: httpx.AsyncClient, world: World
) -> None:
    student, course = await new_student(world, client, lessons=3)
    first, second, third = course["lessons"]
    await completed(world, student, first, await india(world, 1))
    await world.db.execute(
        "update app.lessons set is_published = false where id = $1", UUID(second)
    )
    body = await dashboard(client, student)
    (card,) = body["courses"]
    assert card["next_lesson"]["id"] == third
    assert (card["lessons_total"], card["lessons_completed"], card["percent"]) == (2, 1, 50)

    await completed(world, student, third, await india(world, 0))
    (card,) = (await dashboard(client, student))["courses"]
    assert card["next_lesson"] is None and card["percent"] == 100

    # A module that is taken down takes its lessons with it.
    await world.db.execute(
        "update app.course_modules set is_published = false where id = $1", UUID(course["module"])
    )
    (card,) = (await dashboard(client, student))["courses"]
    assert (card["lessons_total"], card["next_lesson"]) == (0, None)
    # A course that is taken down is not listed at all.
    await world.db.execute(
        "update app.courses set is_published = false where id = $1", UUID(course["course"])
    )
    assert (await dashboard(client, student))["courses"] == []


async def test_recent_quizzes_are_my_last_five_with_my_rank(
    client: httpx.AsyncClient, world: World
) -> None:
    student, course = await new_student(world, client)
    rival = await world.user("student", full_name="Rival Topper")
    await world.enroll(rival, course["slug"])
    trainer = await world.user("trainer")
    blocked = await world.user("student", full_name="Blocked Person")

    quizzes = [await make_quiz(world, course["slug"], title=f"Quiz {n}") for n in range(6)]
    for n, quiz in enumerate(quizzes):
        attempt = await record_attempt(world, quiz, student, score=2, seconds=100)
        await world.db.execute(
            "update app.quiz_attempts set submitted_at = now() - make_interval(hours => $2) "
            "where id = $1",
            attempt,
            6 - n,
        )
    newest = quizzes[-1]
    # A better score beats me; a staff preview and a blocked account are not ranked.
    await record_attempt(world, newest, rival, score=3)
    await record_attempt(world, newest, trainer, score=3)
    await record_attempt(world, newest, blocked, score=3)
    await world.db.execute("update app.profiles set status = 'blocked' where id = $1", blocked.id)

    body = await dashboard(client, student)
    recent = body["recent_quizzes"]
    assert [r["title"] for r in recent] == ["Quiz 5", "Quiz 4", "Quiz 3", "Quiz 2", "Quiz 1"]
    assert recent[0] == {
        "quiz_id": str(newest.id),
        "title": "Quiz 5",
        "course_title": "Test course",
        "score": 2,
        "total": 3,
        "percent": 67,
        "submitted_at": recent[0]["submitted_at"],
        "rank": 2,
    }
    assert recent[1]["rank"] == 1
    assert body["totals"]["quizzes_taken"] == 6

    # The same place the leaderboard gives.
    board = await client.get(f"/api/v1/leaderboard/quizzes/{newest.id}", headers=student.headers)
    assert board.status_code == 200 and board.json()["me"]["rank"] == 2


async def test_no_rank_where_the_leaderboard_is_not_open_to_me(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    student, course = await new_student(world, client)
    quiz = await make_quiz(world, course["slug"])
    await record_attempt(world, quiz, student, score=3)
    assert (await dashboard(client, student))["recent_quizzes"][0]["rank"] == 1
    await set_feature(admin_db, "leaderboard", "coming_soon")
    try:
        (recent,) = (await dashboard(client, student))["recent_quizzes"]
        assert recent["rank"] is None and recent["score"] == 3
        # With quizzes themselves switched off, the list is empty; my count stays.
        await set_feature(admin_db, "quiz", "coming_soon")
        try:
            body = await dashboard(client, student)
            assert body["recent_quizzes"] == [] and body["upcoming"]["quizzes"] == []
            assert body["totals"]["quizzes_taken"] == 1
        finally:
            await set_feature(admin_db, "quiz", "enrolled")
    finally:
        await set_feature(admin_db, "leaderboard", "enrolled")


async def test_upcoming_lists_open_quizzes_i_have_not_started(
    client: httpx.AsyncClient, world: World
) -> None:
    student, course = await new_student(world, client)
    admin = await world.user("admin")
    other_course = await build_course(client, admin)

    open_now = [
        await make_quiz(world, course["slug"], title=f"Open {n}", open_for_minutes=60 + n)
        for n in range(4)
    ]
    taken = await make_quiz(world, course["slug"], title="Already taken")
    await record_attempt(world, taken, student, score=1)
    await make_quiz(world, course["slug"], title="Not yet", opens_in_minutes=30)
    await make_quiz(world, course["slug"], title="Draft", published=False)
    await close_quiz(world, await make_quiz(world, course["slug"], title="Closed"))
    await make_quiz(world, other_course["slug"], title="Another course")

    quizzes = (await dashboard(client, student))["upcoming"]["quizzes"]
    # The three that close soonest.
    assert [q["title"] for q in quizzes] == ["Open 0", "Open 1", "Open 2"]
    assert quizzes[0]["id"] == str(open_now[0].id) and quizzes[0]["course_title"] == "Test course"
    assert set(quizzes[0]) == {"id", "title", "course_title", "closes_at"}


async def test_upcoming_shows_my_next_session_without_its_link(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any], counselling_open: None
) -> None:
    student, _ = await new_student(world, client)
    trainer = await make_trainer(world, admin_db, name="Kavita Rao")
    for days, status in ((5, "booked"), (2, "booked"), (1, "cancelled")):
        await world.db.execute(
            "insert into app.bookings "
            "(series_id, trainer_id, student_id, starts_at, ends_at, status, cancelled_at) "
            "values (gen_random_uuid(), $1, $2, now() + make_interval(days => $3), "
            "now() + make_interval(days => $3, mins => 30), $4::app.booking_status, "
            "case when $4 = 'cancelled' then now() end)",
            trainer.id,
            student.id,
            days,
            status,
        )
    response = await client.get(URL, headers=student.headers)
    session = response.json()["upcoming"]["counselling"]
    assert set(session) == {"booking_id", "starts_at", "ends_at", "trainer_name"}
    assert session["trainer_name"] == "Kavita Rao"
    starts = dt.datetime.fromisoformat(session["starts_at"])
    assert (
        dt.timedelta(days=1, hours=23)
        < starts - dt.datetime.now(dt.UTC)
        < dt.timedelta(days=2, hours=1)
    )
    assert "meet.example.com" not in response.text and trainer.email not in response.text

    # Counselling switched off again: the session is not shown.
    await set_feature(admin_db, "counselling", "coming_soon")
    assert (await dashboard(client, student))["upcoming"]["counselling"] is None


# --- Who gets what --------------------------------------------------------------


async def test_another_students_activity_never_appears(
    client: httpx.AsyncClient, world: World
) -> None:
    me, course = await new_student(world, client)
    other = await world.user("student", full_name="Zubin Otherperson")
    await world.enroll(other, course["slug"])
    await use_device(world, other)
    quiz = await make_quiz(world, course["slug"])
    for lesson in course["lessons"]:
        await opened(world, other, lesson, await india(world, 1))
        await completed(world, other, lesson, await india(world, 0))
    await record_attempt(world, quiz, other, score=3)

    response = await client.get(URL, headers=me.headers)
    body = response.json()
    assert body["activity"] == [] and body["recent_quizzes"] == []
    assert body["streak"]["longest"] == 0 and body["totals"]["quizzes_taken"] == 0
    assert body["courses"][0]["lessons_completed"] == 0
    for private in ("Zubin", other.email, str(other.id)):
        assert private not in response.text

    theirs = await dashboard(client, other)
    assert theirs["totals"]["lessons_completed"] == 3 and theirs["streak"]["current"] == 2


async def test_an_ended_or_paused_enrolment_shows_no_course_content(
    client: httpx.AsyncClient, world: World
) -> None:
    for enroll in ({"access_days": -2}, {"status": "paused"}, {"status": "cancelled"}):
        student, course = await new_student(world, client, **enroll)
        quiz = await make_quiz(world, course["slug"], title="Hidden quiz title")
        await record_attempt(world, quiz, student, score=3)
        await make_quiz(world, course["slug"], title="Open hidden quiz")
        await completed(world, student, course["lesson"], await india(world, 1))

        response = await client.get(URL, headers=student.headers)
        assert response.status_code == 200
        body = response.json()
        assert body["courses"] == [] and body["recent_quizzes"] == []
        assert body["upcoming"]["quizzes"] == []
        assert body["totals"]["lessons_available"] == 0
        assert body["totals"]["lessons_completed"] == 0
        assert "hidden quiz" not in response.text.lower()
        assert "Lesson 1" not in response.text and "Module one" not in response.text
        # Their own history is theirs: the days they studied and the quiz they
        # took (yesterday and today) are still counted, as numbers.
        assert body["streak"]["longest"] == 2 and body["totals"]["quizzes_taken"] == 1


async def test_blocked_signed_out_and_unfinished_accounts_are_refused(
    client: httpx.AsyncClient, world: World
) -> None:
    student, _ = await new_student(world, client)
    assert (await client.get(URL, headers=student.headers)).status_code == 200

    assert (await client.get(URL)).status_code == 401
    forged = make_token(
        student.id, student.session_id, secret="not-the-real-secret-0123456789abcdef"
    )
    assert (await client.get(URL, headers={"Authorization": f"Bearer {forged}"})).status_code == 401

    waiting = await world.user("student", must_change_password=True)
    await use_device(world, waiting)
    refused = await client.get(URL, headers=waiting.headers)
    assert (refused.status_code, code(refused)) == (403, "password_change_required")

    # Signed out: the same token, already checked once, stops working at once.
    await world.db.execute("delete from auth.sessions where id = $1", student.session_id)
    refused = await client.get(URL, headers=student.headers)
    assert (refused.status_code, code(refused)) == (401, "session_revoked")

    blocked, _ = await new_student(world, client)
    assert (await client.get(URL, headers=blocked.headers)).status_code == 200
    await world.db.execute("update app.profiles set status = 'blocked' where id = $1", blocked.id)
    refused = await client.get(URL, headers=blocked.headers)
    assert (refused.status_code, code(refused)) == (403, "account_blocked")
    assert "activity" not in refused.text


async def test_a_student_is_answered_only_on_their_current_device(
    client: httpx.AsyncClient, world: World
) -> None:
    """The same rule as the quiz and counselling routes, whose results it shows."""
    student, _ = await new_student(world, client)
    elsewhere = await client.get(URL, headers=on_other_device(student).headers)
    assert (elsewhere.status_code, code(elsewhere)) == (403, "device_not_current")
    no_device = await client.get(URL, headers={"Authorization": f"Bearer {student.token}"})
    assert (no_device.status_code, code(no_device)) == (403, "device_not_current")

    # Signing in on a second device makes that one current, and the first one stale.
    second = on_other_device(student)
    assert await world.register_device(client, second) == "ok"
    assert (await client.get(URL, headers=second.headers)).status_code == 200
    stale = await client.get(URL, headers=student.headers)
    assert (stale.status_code, code(stale)) == (403, "device_not_current")

    # Staff and general users are not bound to a device.
    visitor = await world.user("user")
    assert (
        await client.get(URL, headers={"Authorization": f"Bearer {visitor.token}"})
    ).status_code == 200


# --- Attacks --------------------------------------------------------------------


async def test_there_is_no_way_to_ask_about_someone_else(
    client: httpx.AsyncClient, world: World
) -> None:
    me, _ = await new_student(world, client)
    other, course = await new_student(world, client)
    await completed(world, other, course["lesson"], await india(world, 0))

    for query in (
        f"user_id={other.id}", f"student_id={other.id}", f"id={other.id}", "days=3650", "x=1",
        f"user_id={other.id}&user_id={me.id}",
    ):  # fmt: skip
        refused = await client.get(f"{URL}?{query}", headers=me.headers)
        assert (refused.status_code, code(refused)) == (422, "validation_error"), query
        assert str(other.id) not in refused.text

    # No id in the path, no body, no other method.
    assert (await client.get(f"{URL}/{other.id}", headers=me.headers)).status_code == 404
    for method in ("POST", "PUT", "PATCH", "DELETE"):
        response = await client.request(
            method, URL, json={"user_id": str(other.id)}, headers=me.headers
        )
        assert response.status_code == 405, method
    # A header that names someone else changes nothing.
    spoofed = await client.get(URL, headers={**me.headers, "X-User-Id": str(other.id)})
    assert spoofed.status_code == 200 and spoofed.json()["activity"] == []
    # A signed-out caller is told to sign in before anything about the query.
    assert (await client.get(f"{URL}?user_id={other.id}")).status_code == 401


async def test_the_response_holds_no_answer_keys_and_no_one_elses_details(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any], counselling_open: None
) -> None:
    student, course = await new_student(world, client)
    rival = await world.user("student", full_name="Rival Secretname")
    await world.enroll(rival, course["slug"])
    quiz = await make_quiz(world, course["slug"])
    await record_attempt(world, quiz, student, score=1)
    await record_attempt(world, quiz, rival, score=3)
    await make_quiz(world, course["slug"], title="Open quiz")
    trainer = await make_trainer(world, admin_db)
    await world.db.execute(
        "insert into app.bookings (series_id, trainer_id, student_id, starts_at, ends_at) "
        "values (gen_random_uuid(), $1, $2, now() + interval '1 day', "
        "now() + interval '1 day 30 minutes')",
        trainer.id,
        student.id,
    )

    response = await client.get(URL, headers=student.headers)
    assert response.status_code == 200
    text = response.text
    for forbidden in (
        SECRET_EXPLANATION, "correct_index", "explanation", "options", "She goes.",
        "Rival", rival.email, str(rival.id), trainer.email, str(trainer.id), "meet.example.com",
        "meeting_url", student.email, "phone", "storage_key", "body",
    ):  # fmt: skip
        assert forbidden not in text, forbidden

    def keys(value: Any) -> set[str]:
        if isinstance(value, dict):
            return set(value) | {k for v in value.values() for k in keys(v)}
        if isinstance(value, list):
            return {k for v in value for k in keys(v)}
        return set()

    assert keys(json.loads(text)) == {
        *TOP_LEVEL,
        "date", "lessons", "quizzes", "practice", "counselling", "total",
        "current", "longest", "active_today",
        "lessons_completed", "lessons_available", "quizzes_taken", "average_score_percent",
        "best_score_percent", "practice_questions", "ai_sessions", "counselling_attended",
        "course_id", "slug", "title", "icon", "lessons_total", "percent", "access_until",
        "days_left", "last_activity_at", "next_lesson", "id", "module_id", "module_title",
        "quiz_id", "course_title", "score", "submitted_at", "rank",
        "booking_id", "starts_at", "ends_at", "trainer_name", "closes_at",
        "week_start",
    }  # fmt: skip


# --- The database function itself -------------------------------------------------


async def test_the_function_answers_only_for_the_caller_of_the_transaction(
    as_api: AsApi, client: httpx.AsyncClient, world: World
) -> None:
    student, course = await new_student(world, client)
    other, _ = await new_student(world, client)
    await completed(world, student, course["lesson"], await india(world, 0))

    (row,) = await as_api.run(student, "select app.my_dashboard() as d")
    mine = json.loads(row["d"]) if isinstance(row["d"], str) else row["d"]
    assert mine["totals"]["lessons_completed"] == 1 and mine["streak"]["current"] == 1
    (row,) = await as_api.run(other, "select app.my_dashboard() as d")
    theirs = json.loads(row["d"]) if isinstance(row["d"], str) else row["d"]
    assert theirs["totals"]["lessons_completed"] == 0 and theirs["activity"] == []

    # It takes no argument: there is no way to hand it another person's id.
    with pytest.raises(asyncpg.UndefinedFunctionError):
        await as_api.run(other, "select app.my_dashboard($1::uuid)", student.id)
    # No caller, and a blocked caller, get an error and no rows.
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(None, "select app.my_dashboard()")
    await world.db.execute("update app.profiles set status = 'blocked' where id = $1", other.id)
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(other, "select app.my_dashboard()")


async def test_the_function_is_for_the_api_role_only_and_changes_nothing(
    admin_db: asyncpg.Pool[Any],
) -> None:
    row = await admin_db.fetchrow(
        """
        select p.prosecdef, p.provolatile, p.proconfig, p.pronargs,
               has_function_privilege('wingz_api', p.oid, 'execute') as api,
               has_function_privilege('public', p.oid, 'execute') as everyone,
               (select bool_or(has_function_privilege(r.rolname, p.oid, 'execute'))
                from pg_roles r where r.rolname in ('anon', 'authenticated')) as browser
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'app' and p.proname = 'my_dashboard'
        """
    )
    assert row is not None and row["pronargs"] == 0
    assert row["api"] and not row["everyone"] and not row["browser"]
    # Runs as its owner with a fixed search path, and is read-only (stable).
    assert row["prosecdef"] and row["provolatile"] == b"s"
    assert row["proconfig"] == ['search_path=""']
