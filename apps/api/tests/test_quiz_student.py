"""Weekly quiz, student side: attack tests through the API with signed tokens.

The rules under test: the server starts the clock and fixes the deadline, one
attempt per student, answers are autosaved, the database scores, and neither
a key, an explanation nor a score leaves the server while an attempt runs.
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import asyncpg
import httpx

from tests.conftest import World
from tests.helpers_quiz import (
    API,
    CORRECT,
    SECRET_EXPLANATION,
    all_items,
    attempt_count,
    close_quiz,
    make_quiz,
    ready_student,
    run_out_of_time,
    save,
    start,
    submit,
    take,
)

RESULT_FIELDS = {"score", "total", "time_seconds", "result", "is_correct"}


def result_values(value: Any) -> list[Any]:
    """Every value stored under a result-like key, anywhere in a JSON body."""
    found: list[Any] = []
    if isinstance(value, dict):
        for key, inner in value.items():
            if key in RESULT_FIELDS:
                found.append(inner)
            found.extend(result_values(inner))
    elif isinstance(value, list):
        for inner in value:
            found.extend(result_values(inner))
    return found


# --- Nothing about the answers leaves the server during an attempt ------------


async def test_no_response_during_a_running_attempt_reveals_key_explanation_or_score(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await ready_student(world, client)
    quiz = await make_quiz(world)

    responses = [await start(client, student, quiz)]
    attempt_id = responses[0].json()["attempt_id"]
    responses.append(await save(client, student, attempt_id, quiz.questions[0], CORRECT))
    responses.append(await save(client, student, attempt_id, quiz.questions[1], 0))
    responses.append(await save(client, student, attempt_id, quiz.questions[1], None))
    responses.append(await start(client, student, quiz))
    responses.append(
        await client.get(f"{API}/quizzes", params={"limit": 100}, headers=student.headers)
    )
    # Review is refused while the attempt runs, and its refusal says nothing either.
    review = await client.get(
        f"{API}/quizzes/attempts/{attempt_id}/review", headers=student.headers
    )
    assert review.status_code == 409
    responses.append(review)

    for response in responses:
        assert response.status_code in (200, 409), response.text
        text = response.text
        assert "correct_index" not in text
        assert "explanation" not in text.lower()
        assert SECRET_EXPLANATION not in text
        assert "is_correct" not in text
        # Result fields may exist in a shape, but carry nothing for this quiz.
        body = response.json()
        if isinstance(body, dict) and "items" in body:
            body = [i for i in body["items"] if i["id"] == str(quiz.id)]
            assert len(body) == 1 and body[0]["status"] == "in_progress"
        assert all(v is None for v in result_values(body)), text

    questions = responses[0].json()["questions"]
    assert len(questions) == 3
    assert all(set(q) == {"id", "position", "prompt", "options"} for q in questions)


# --- Who may start ------------------------------------------------------------


async def test_student_cannot_start_a_quiz_that_is_not_theirs_or_not_open(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await ready_student(world, client, "spoken-english")
    other_course = await make_quiz(world, "communication")
    draft = await make_quiz(world, published=False)
    upcoming = await make_quiz(world, opens_in_minutes=30)
    closed = await make_quiz(world, opens_in_minutes=-120, open_for_minutes=60)

    expected = [
        (other_course, 404, "not_found"),
        (draft, 404, "not_found"),
        (upcoming, 409, "quiz_not_open"),
        (closed, 409, "quiz_closed"),
    ]
    for quiz, status, code in expected:
        response = await start(client, student, quiz)
        assert response.status_code == status, response.text
        assert response.json()["error"]["code"] == code
        assert "prompt" not in response.text
        assert await attempt_count(world, quiz) == 0


async def test_general_user_and_blocked_student_cannot_use_quizzes(
    client: httpx.AsyncClient, world: World
) -> None:
    quiz = await make_quiz(world)
    general = await world.user("user")
    blocked = await ready_student(world, client)
    await world.db.execute("update app.profiles set status = 'blocked' where id = $1", blocked.id)

    for actor, code in ((general, "feature_not_available"), (blocked, "account_blocked")):
        calls = [
            await start(client, actor, quiz),
            await client.get(f"{API}/quizzes", headers=actor.headers),
            await save(client, actor, str(quiz.id), quiz.questions[0], 1),
            await submit(client, actor, str(quiz.id)),
            await client.get(f"{API}/quizzes/attempts/{quiz.id}/review", headers=actor.headers),
        ]
        for response in calls:
            assert response.status_code == 403, response.text
            assert response.json()["error"]["code"] == code
        assert await attempt_count(world, quiz, actor) == 0


async def test_enrollment_that_ended_cannot_start(client: httpx.AsyncClient, world: World) -> None:
    quiz = await make_quiz(world)
    expired = await world.user("student")
    await world.enroll(expired, "spoken-english", access_days=-1)
    await world.register_device(client, expired)

    response = await start(client, expired, quiz)
    assert response.status_code in (403, 404)
    assert await attempt_count(world, quiz) == 0


async def test_quiz_needs_the_students_current_device(
    client: httpx.AsyncClient, world: World
) -> None:
    quiz = await make_quiz(world)
    student = await world.student("spoken-english")  # device never registered

    response = await start(client, student, quiz)
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "device_not_current"
    assert await attempt_count(world, quiz) == 0


# --- One attempt --------------------------------------------------------------


async def test_second_start_resumes_the_same_attempt(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await ready_student(world, client)
    quiz = await make_quiz(world)

    first = (await start(client, student, quiz)).json()
    second = (await start(client, student, quiz)).json()

    assert first["is_new"] is True
    assert second["is_new"] is False
    assert second["attempt_id"] == first["attempt_id"]
    assert second["started_at"] == first["started_at"]
    assert second["deadline_at"] == first["deadline_at"]
    assert await attempt_count(world, quiz, student) == 1


async def test_racing_starts_create_exactly_one_attempt(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await ready_student(world, client)
    quiz = await make_quiz(world)

    responses = await asyncio.gather(*(start(client, student, quiz) for _ in range(6)))

    assert [r.status_code for r in responses] == [200] * 6
    assert len({r.json()["attempt_id"] for r in responses}) == 1
    assert len({r.json()["deadline_at"] for r in responses}) == 1
    assert sum(r.json()["is_new"] for r in responses) == 1
    assert await attempt_count(world, quiz, student) == 1


async def test_start_after_submitting_gives_the_result_and_no_second_attempt(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await ready_student(world, client)
    quiz = await make_quiz(world)
    result = await take(client, student, quiz, [CORRECT, CORRECT, 0])
    assert (result["score"], result["total"]) == (2, 3)

    again = (await start(client, student, quiz)).json()
    assert again["submitted"] is True
    assert again["attempt_id"] == result["attempt_id"]
    assert again["questions"] == [] and again["answers"] == []
    assert again["remaining_seconds"] == 0
    assert again["result"]["score"] == 2
    assert await attempt_count(world, quiz, student) == 1

    late = await save(client, student, result["attempt_id"], quiz.questions[2], CORRECT)
    assert late.status_code == 409
    assert late.json()["error"]["code"] == "attempt_submitted"

    # Submitting again changes nothing.
    repeat = await submit(client, student, result["attempt_id"])
    assert repeat.status_code == 200
    assert repeat.json() == result


# --- Autosave -----------------------------------------------------------------


async def test_saved_answers_come_back_after_a_refresh(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await ready_student(world, client)
    quiz = await make_quiz(world)
    attempt_id = (await start(client, student, quiz)).json()["attempt_id"]

    assert (await save(client, student, attempt_id, quiz.questions[0], 2)).status_code == 200
    assert (await save(client, student, attempt_id, quiz.questions[1], 3)).status_code == 200
    # Changing an answer, saving the same one twice and clearing one all work.
    assert (await save(client, student, attempt_id, quiz.questions[0], 1)).status_code == 200
    assert (await save(client, student, attempt_id, quiz.questions[0], 1)).status_code == 200
    assert (await save(client, student, attempt_id, quiz.questions[2], 0)).status_code == 200
    cleared = await save(client, student, attempt_id, quiz.questions[2], None)
    assert cleared.status_code == 200 and cleared.json()["selected_index"] is None

    refreshed = (await start(client, student, quiz)).json()
    assert refreshed["attempt_id"] == attempt_id
    assert {a["question_id"]: a["selected_index"] for a in refreshed["answers"]} == {
        str(quiz.questions[0]): 1,
        str(quiz.questions[1]): 3,
    }
    assert 0 < refreshed["remaining_seconds"] <= 20 * 60


async def test_answer_must_be_an_option_of_a_question_of_this_quiz(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await ready_student(world, client)
    quiz = await make_quiz(world)
    other = await make_quiz(world)
    attempt_id = (await start(client, student, quiz)).json()["attempt_id"]

    foreign = await save(client, student, attempt_id, other.questions[0], 1)
    assert foreign.status_code == 422
    beyond = await save(client, student, attempt_id, quiz.questions[0], 4)  # four options: 0..3
    assert beyond.status_code == 422
    for bad in (-1, 6, "1; drop table app.quizzes", 1.5):
        response = await client.put(
            f"{API}/quizzes/attempts/{attempt_id}/answers/{quiz.questions[0]}",
            json={"selected_index": bad},
            headers=student.headers,
        )
        assert response.status_code == 422, bad
    missing = await client.put(
        f"{API}/quizzes/attempts/{attempt_id}/answers/{quiz.questions[0]}",
        json={},
        headers=student.headers,
    )
    assert missing.status_code == 422
    assert (await start(client, student, quiz)).json()["answers"] == []


# --- The clock belongs to the server ------------------------------------------


async def test_after_the_deadline_saving_is_refused_and_only_saved_answers_score(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await ready_student(world, client)
    quiz = await make_quiz(world)
    attempt_id = (await start(client, student, quiz)).json()["attempt_id"]
    assert (await save(client, student, attempt_id, quiz.questions[0], CORRECT)).status_code == 200

    await run_out_of_time(world, attempt_id, ran_for_minutes=9)

    late = await save(client, student, attempt_id, quiz.questions[1], CORRECT)
    assert late.status_code == 409
    assert late.json()["error"]["code"] == "time_over"
    assert "score" not in late.text

    result = await submit(client, student, attempt_id)
    assert result.status_code == 200
    body = result.json()
    assert (body["score"], body["total"]) == (1, 3)
    assert body["auto_submitted"] is True
    # Time is capped at the deadline: 9 minutes, however late the submit came.
    assert body["time_seconds"] == 9 * 60

    saved = await admin_db.fetchval(
        "select count(*) from app.quiz_attempt_answers where attempt_id = $1::uuid", attempt_id
    )
    assert saved == 1


async def test_resuming_after_the_deadline_closes_the_attempt(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await ready_student(world, client)
    quiz = await make_quiz(world)
    attempt_id = (await start(client, student, quiz)).json()["attempt_id"]
    await save(client, student, attempt_id, quiz.questions[0], CORRECT)
    await run_out_of_time(world, attempt_id)

    resumed = (await start(client, student, quiz)).json()
    assert resumed["submitted"] is True
    assert resumed["questions"] == []
    assert resumed["result"]["auto_submitted"] is True
    assert resumed["result"]["score"] == 1

    listed = [q for q in await all_items(client, student, "/quizzes") if q["id"] == str(quiz.id)]
    assert listed[0]["status"] == "time_over"
    assert (listed[0]["score"], listed[0]["total"]) == (1, 3)


async def test_client_cannot_send_a_score_or_change_the_clock(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await ready_student(world, client)
    quiz = await make_quiz(world, duration_minutes=20)
    far_future = "2099-01-01T00:00:00Z"

    # Start: nothing may be sent at all.
    for body in (
        {"started_at": far_future},
        {"deadline_at": far_future},
        {"duration_minutes": 180},
        {"score": 3},
    ):
        response = await client.post(
            f"{API}/quizzes/{quiz.id}/start", json=body, headers=student.headers
        )
        assert response.status_code == 422, body
    assert await attempt_count(world, quiz, student) == 0

    started = (await start(client, student, quiz)).json()
    attempt_id = started["attempt_id"]
    before = await admin_db.fetchrow(
        "select started_at, deadline_at, deadline_at - started_at as length "
        "from app.quiz_attempts where id = $1::uuid",
        attempt_id,
    )
    assert before["length"].total_seconds() == 20 * 60

    # Save: only selected_index is accepted.
    for extra in (
        {"score": 3},
        {"is_correct": True},
        {"deadline_at": far_future},
        {"started_at": "2000-01-01T00:00:00Z"},
        {"saved_at": far_future},
        {"time_seconds": 1},
    ):
        response = await client.put(
            f"{API}/quizzes/attempts/{attempt_id}/answers/{quiz.questions[0]}",
            json={"selected_index": 0, **extra},
            headers=student.headers,
        )
        assert response.status_code == 422, extra

    # Submit: a score, a total, a time or answers in the body are all refused.
    for body in (
        {"score": 3},
        {"total": 1},
        {"time_seconds": 1},
        {"answers": {str(quiz.questions[0]): CORRECT}},
        {"submitted_at": "2000-01-01T00:00:00Z"},
    ):
        response = await client.post(
            f"{API}/quizzes/attempts/{attempt_id}/submit", json=body, headers=student.headers
        )
        assert response.status_code == 422, body

    after = await admin_db.fetchrow(
        "select started_at, deadline_at, submitted_at, score "
        "from app.quiz_attempts where id = $1::uuid",
        attempt_id,
    )
    assert (after["started_at"], after["deadline_at"]) == (
        before["started_at"],
        before["deadline_at"],
    )
    assert after["submitted_at"] is None and after["score"] is None

    # Query-string tricks are ignored: the server's own numbers come back.
    result = await client.post(
        f"{API}/quizzes/attempts/{attempt_id}/submit",
        params={"score": 3, "time_seconds": 1},
        headers=student.headers,
    )
    assert result.status_code == 200
    assert result.json()["score"] == 0
    assert result.json()["total"] == 3


async def test_deadline_never_passes_the_closing_time_of_the_quiz(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await ready_student(world, client)
    # Opened 50 minutes ago, closes in 10; the quiz itself lasts 20 minutes.
    quiz = await make_quiz(world, opens_in_minutes=-50, open_for_minutes=60, duration_minutes=20)

    started = (await start(client, student, quiz)).json()
    assert 9 * 60 <= started["remaining_seconds"] <= 10 * 60


# --- Other people's attempts --------------------------------------------------


async def test_student_cannot_touch_another_students_attempt(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    alice = await ready_student(world, client)
    mallory = await ready_student(world, client)
    quiz = await make_quiz(world)
    alices = (await start(client, alice, quiz)).json()["attempt_id"]
    await save(client, alice, alices, quiz.questions[0], CORRECT)
    await start(client, mallory, quiz)

    calls = [
        await save(client, mallory, alices, quiz.questions[0], 0),
        await save(client, mallory, alices, quiz.questions[1], None),
        await submit(client, mallory, alices),
        await client.get(f"{API}/quizzes/attempts/{alices}/review", headers=mallory.headers),
    ]
    for response in calls:
        assert response.status_code == 404, response.text
        assert "prompt" not in response.text

    row = await admin_db.fetchrow(
        "select a.submitted_at, (select selected_index from app.quiz_attempt_answers x "
        " where x.attempt_id = a.id and x.question_id = $2) as answer "
        "from app.quiz_attempts a where a.id = $1::uuid",
        alices,
        quiz.questions[0],
    )
    assert row["submitted_at"] is None
    assert row["answer"] == CORRECT

    # Also after Alice has submitted, her review stays hers.
    await submit(client, alice, alices)
    peek = await client.get(f"{API}/quizzes/attempts/{alices}/review", headers=mallory.headers)
    assert peek.status_code == 404


# --- Review -------------------------------------------------------------------


async def test_review_is_refused_before_submit_and_shows_the_key_only_after_the_quiz_closes(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await ready_student(world, client)
    quiz = await make_quiz(world)
    attempt_id = (await start(client, student, quiz)).json()["attempt_id"]
    await save(client, student, attempt_id, quiz.questions[0], CORRECT)
    await save(client, student, attempt_id, quiz.questions[1], 0)
    url = f"{API}/quizzes/attempts/{attempt_id}/review"

    early = await client.get(url, headers=student.headers)
    assert early.status_code == 409
    assert early.json()["error"]["code"] == "attempt_not_submitted"

    await submit(client, student, attempt_id)

    # Submitted, but the quiz is still open to others: the score and their own
    # choices, and nothing that says which choices were right.
    open_review = await client.get(url, headers=student.headers)
    assert open_review.status_code == 200
    body = open_review.json()
    assert body["key_available"] is False
    assert (body["score"], body["total"]) == (1, 3)
    assert [i["is_correct"] for i in body["items"]] == [None, None, None]
    assert [i["selected_index"] for i in body["items"]] == [CORRECT, 0, None]
    assert all(i["correct_index"] is None and i["explanation"] is None for i in body["items"])
    assert SECRET_EXPLANATION not in open_review.text

    await close_quiz(world, quiz)

    closed_review = await client.get(url, headers=student.headers)
    body = closed_review.json()
    assert body["key_available"] is True
    assert [i["is_correct"] for i in body["items"]] == [True, False, False]
    assert all(i["correct_index"] == CORRECT for i in body["items"])
    assert all(i["explanation"] == SECRET_EXPLANATION for i in body["items"])


# --- The list -----------------------------------------------------------------


async def test_list_shows_each_quiz_with_a_server_side_status(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await ready_student(world, client, "verbal-ability")
    upcoming = await make_quiz(world, "verbal-ability", opens_in_minutes=30)
    live = await make_quiz(world, "verbal-ability")
    running = await make_quiz(world, "verbal-ability")
    done = await make_quiz(world, "verbal-ability")
    timed_out = await make_quiz(world, "verbal-ability")
    closed = await make_quiz(world, "verbal-ability", opens_in_minutes=-120, open_for_minutes=60)
    draft = await make_quiz(world, "verbal-ability", published=False)
    elsewhere = await make_quiz(world, "communication")

    await start(client, student, running)
    await take(client, student, done, [CORRECT, CORRECT, CORRECT])
    attempt_id = (await start(client, student, timed_out)).json()["attempt_id"]
    await run_out_of_time(world, attempt_id)

    by_id = {q["id"]: q for q in await all_items(client, student, "/quizzes")}

    assert str(draft.id) not in by_id
    assert str(elsewhere.id) not in by_id
    assert {
        name: by_id[str(quiz.id)]["status"]
        for name, quiz in {
            "upcoming": upcoming,
            "live": live,
            "running": running,
            "done": done,
            "timed_out": timed_out,
            "closed": closed,
        }.items()
    } == {
        "upcoming": "upcoming",
        "live": "live",
        "running": "in_progress",
        "done": "submitted",
        "timed_out": "time_over",
        "closed": "closed",
    }

    item = by_id[str(done.id)]
    assert (item["score"], item["total"]) == (3, 3)
    assert item["course_title"] == "Verbal Ability"
    assert item["duration_minutes"] == 20
    assert by_id[str(live.id)]["question_count"] == 3
    assert by_id[str(upcoming.id)]["question_count"] is None
    assert by_id[str(running.id)]["remaining_seconds"] > 0
    assert by_id[str(running.id)]["score"] is None
    assert by_id[str(timed_out.id)]["score"] == 0

    # Nothing in the list can carry a key.
    raw = await client.get(f"{API}/quizzes", params={"limit": 100}, headers=student.headers)
    assert "correct_index" not in raw.text and "prompt" not in raw.text
    assert "explanation" not in raw.text


async def test_questions_cannot_be_read_without_starting_an_attempt(
    client: httpx.AsyncClient, world: World
) -> None:
    """The Phase 1 read-only questions route is gone; only `start` hands questions out."""
    student = await ready_student(world, client)
    quiz = await make_quiz(world)

    response = await client.get(f"{API}/quizzes/{quiz.id}/questions", headers=student.headers)

    assert response.status_code in (404, 405)
    assert "prompt" not in response.text
    assert await attempt_count(world, quiz, student) == 0


async def test_quiz_routes_take_only_uuids(client: httpx.AsyncClient, world: World) -> None:
    student = await ready_student(world, client)
    for method, path in (
        ("POST", "/quizzes/1/start"),
        ("POST", "/quizzes/attempts/1 or 1=1/submit"),
        ("GET", "/quizzes/attempts/../review"),
    ):
        response = await client.request(method, f"{API}{path}", headers=student.headers)
        assert response.status_code in (404, 405, 422), path
    assert json.loads(response.text)["error"]["code"]
