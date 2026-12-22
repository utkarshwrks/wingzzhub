"""Leaderboard: real rankings, and never anything that identifies a student
beyond their display name."""

from __future__ import annotations

from typing import Any

import asyncpg
import httpx

from tests.conftest import Actor, World
from tests.helpers_quiz import (
    API,
    CORRECT,
    all_items,
    close_quiz,
    make_quiz,
    ready_student,
    record_attempt,
    start,
    take,
)

ENTRY_FIELDS = {"rank", "display_name", "score", "total", "time_seconds", "is_me"}
PHONE = "9876501234"


def assert_no_personal_data(text: str, people: list[Actor]) -> None:
    for person in people:
        assert person.email not in text
        assert str(person.id) not in text
        assert str(person.session_id) not in text
    assert PHONE not in text
    for word in ("email", "phone", "user_id", "attempt_id", "@example.com"):
        assert word not in text


async def test_leaderboard_ranks_by_score_then_time_and_exposes_only_names(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    quiz = await make_quiz(world)
    first = await ready_student(world, client, full_name="Asha Verma")
    faster = await ready_student(world, client, full_name="Bina Rao")
    slower = await ready_student(world, client, full_name="Chetan Das")
    watcher = await ready_student(world, client, full_name="Divya Nair")
    blocked = await ready_student(world, client, full_name="Blocked Person")
    staff = await world.user("trainer", full_name="Trainer Preview")
    people = [first, faster, slower, watcher, blocked, staff]
    await admin_db.execute(
        "update app.profiles set phone = $2 where id = any($1::uuid[])",
        [p.id for p in people],
        PHONE,
    )
    await record_attempt(world, quiz, first, score=3, seconds=300)
    await record_attempt(world, quiz, faster, score=2, seconds=60)
    await record_attempt(world, quiz, slower, score=2, seconds=200)
    await record_attempt(world, quiz, blocked, score=3, seconds=10)
    await record_attempt(world, quiz, staff, score=3, seconds=5)
    await admin_db.execute("update app.profiles set status = 'blocked' where id = $1", blocked.id)
    await start(client, watcher, quiz)  # running: not ranked

    response = await client.get(f"{API}/leaderboard/quizzes/{quiz.id}", headers=faster.headers)

    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {"quiz_id", "entries", "me"}
    assert all(set(e) == ENTRY_FIELDS for e in body["entries"])
    assert [(e["rank"], e["display_name"], e["score"]) for e in body["entries"]] == [
        (1, "Asha Verma", 3),
        (2, "Bina Rao", 2),
        (3, "Chetan Das", 2),
    ]
    assert [e["is_me"] for e in body["entries"]] == [False, True, False]
    assert body["me"]["display_name"] == "Bina Rao" and body["me"]["rank"] == 2
    assert_no_personal_data(response.text, people)

    # Someone with no submitted attempt sees the ranking and no row of their own.
    watching = await client.get(f"{API}/leaderboard/quizzes/{quiz.id}", headers=watcher.headers)
    assert watching.json()["me"] is None
    assert len(watching.json()["entries"]) == 3

    # The caller's own row is always included, even below the cut.
    short = await client.get(
        f"{API}/leaderboard/quizzes/{quiz.id}", params={"limit": 1}, headers=slower.headers
    )
    assert [e["display_name"] for e in short.json()["entries"]] == ["Asha Verma", "Chetan Das"]
    assert short.json()["me"]["rank"] == 3

    for bad in (0, 101, "all"):
        response = await client.get(
            f"{API}/leaderboard/quizzes/{quiz.id}", params={"limit": bad}, headers=faster.headers
        )
        assert response.status_code == 422


async def test_leaderboard_comes_from_real_attempts(
    client: httpx.AsyncClient, world: World
) -> None:
    quiz = await make_quiz(world)
    good = await ready_student(world, client, full_name="Good Student")
    weak = await ready_student(world, client, full_name="Weak Student")
    await take(client, weak, quiz, [0, 0, CORRECT])
    await take(client, good, quiz, [CORRECT, CORRECT, CORRECT])

    body = (await client.get(f"{API}/leaderboard/quizzes/{quiz.id}", headers=weak.headers)).json()

    assert [(e["display_name"], e["score"], e["total"]) for e in body["entries"]] == [
        ("Good Student", 3, 3),
        ("Weak Student", 1, 3),
    ]
    assert body["me"]["rank"] == 2


async def test_leaderboard_is_refused_for_a_quiz_the_caller_cannot_see(
    client: httpx.AsyncClient, world: World
) -> None:
    quiz = await make_quiz(world, "spoken-english")
    draft = await make_quiz(world, "communication", published=False)
    insider = await ready_student(world, client, "spoken-english", full_name="Inside Name")
    await record_attempt(world, quiz, insider, score=3)
    await record_attempt(world, draft, insider, score=3)

    outsider = await ready_student(world, client, "communication")
    general = await world.user("user")
    blocked = await ready_student(world, client, "spoken-english")
    await world.db.execute("update app.profiles set status = 'blocked' where id = $1", blocked.id)

    for actor, quiz_id, status in (
        (outsider, quiz.id, 404),  # not their course
        (outsider, draft.id, 404),  # their course, but a draft
        (general, quiz.id, 403),
        (blocked, quiz.id, 403),
    ):
        response = await client.get(f"{API}/leaderboard/quizzes/{quiz_id}", headers=actor.headers)
        assert response.status_code == status, response.text
        assert "Inside Name" not in response.text
        assert "display_name" not in response.text

    for actor in (general, blocked):
        for path in ("/leaderboard/quizzes", "/leaderboard/toppers"):
            response = await client.get(f"{API}{path}", headers=actor.headers)
            assert response.status_code == 403

    assert (
        await client.get(f"{API}/leaderboard/quizzes/{quiz.id}", headers=insider.headers)
    ).status_code == 200
    assert (
        await client.get(f"{API}/leaderboard/quizzes/not-a-uuid", headers=insider.headers)
    ).status_code == 422


async def test_leaderboard_quiz_list_has_only_the_callers_started_quizzes(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await ready_student(world, client, "verbal-ability")
    mine = await make_quiz(world, "verbal-ability", title="Mine")
    ended = await make_quiz(world, "verbal-ability", opens_in_minutes=-120, open_for_minutes=60)
    upcoming = await make_quiz(world, "verbal-ability", opens_in_minutes=30)
    draft = await make_quiz(world, "verbal-ability", published=False)
    elsewhere = await make_quiz(world, "communication")
    await take(client, student, mine, [CORRECT, CORRECT, 0])

    by_id = {q["id"]: q for q in await all_items(client, student, "/leaderboard/quizzes")}

    assert str(mine.id) in by_id and str(ended.id) in by_id
    for hidden in (upcoming, draft, elsewhere):
        assert str(hidden.id) not in by_id
    assert (by_id[str(mine.id)]["my_score"], by_id[str(mine.id)]["my_total"]) == (2, 3)
    assert by_id[str(mine.id)]["is_closed"] is False
    assert by_id[str(ended.id)]["is_closed"] is True
    assert by_id[str(ended.id)]["my_score"] is None
    assert by_id[str(mine.id)]["course_title"] == "Verbal Ability"


async def test_toppers_of_recently_closed_quizzes(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    closed = await make_quiz(world, "campus-placement", title="Closed this week")
    still_open = await make_quiz(world, "campus-placement", title="Still open")
    students = [
        await ready_student(world, client, "campus-placement", full_name=f"Topper {n}")
        for n in range(1, 5)
    ]
    await admin_db.execute(
        "update app.profiles set phone = $2 where id = any($1::uuid[])",
        [s.id for s in students],
        PHONE,
    )
    for student, score in zip(students, (3, 2, 1, 0), strict=True):
        await record_attempt(world, closed, student, score=score)
        await record_attempt(world, still_open, student, score=score)
    await close_quiz(world, closed)

    response = await client.get(f"{API}/leaderboard/toppers", headers=students[3].headers)

    assert response.status_code == 200, response.text
    groups = {g["quiz_id"]: g for g in response.json()}
    assert str(still_open.id) not in groups
    group = groups[str(closed.id)]
    assert group["quiz_title"] == "Closed this week"
    assert group["course_title"] == "Campus Placement"
    assert [(t["rank"], t["display_name"], t["score"]) for t in group["toppers"]] == [
        (1, "Topper 1", 3),
        (2, "Topper 2", 2),
        (3, "Topper 3", 1),
    ]
    assert all(
        set(t) == {"rank", "display_name", "score", "total", "time_seconds"}
        for t in group["toppers"]
    )
    assert_no_personal_data(response.text, students)

    one = await client.get(
        f"{API}/leaderboard/toppers", params={"top": 1, "days": 1}, headers=students[0].headers
    )
    assert [len(g["toppers"]) for g in one.json() if g["quiz_id"] == str(closed.id)] == [1]

    # Students of another course get nothing from this one: an empty answer, not an error.
    outsider = await ready_student(world, client, "communication")
    other = await client.get(f"{API}/leaderboard/toppers", headers=outsider.headers)
    assert other.status_code == 200
    assert str(closed.id) not in other.text
    assert "Topper 1" not in other.text

    for params in ({"days": 0}, {"days": 32}, {"top": 0}, {"top": 11}):
        bad = await client.get(
            f"{API}/leaderboard/toppers", params=params, headers=students[0].headers
        )
        assert bad.status_code == 422
