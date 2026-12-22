"""Shared helpers for the quiz and leaderboard tests.

Data is arranged as a superuser (like `World`); everything under test goes
through the API with a signed token.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import httpx

from tests.conftest import Actor, World

API = "/api/v1"

# A marker that must never appear in a response while an attempt is running.
SECRET_EXPLANATION = "ZEBRA-KEY-EXPLANATION"
OPTIONS = ["She go.", "She goes.", "She going.", "She gone."]
CORRECT = 1


@dataclass
class Quiz:
    id: UUID
    questions: list[UUID]


async def make_quiz(
    world: World,
    slug: str = "spoken-english",
    *,
    questions: int = 3,
    opens_in_minutes: int = -5,
    open_for_minutes: int = 60,
    duration_minutes: int = 20,
    published: bool = True,
    title: str = "Weekly quiz",
) -> Quiz:
    """A quiz whose every question has option 1 as the correct answer."""
    quiz_id: UUID = await world.db.fetchval(
        """
        insert into app.quizzes (course_id, title, starts_at, ends_at, duration_minutes, is_published)
        values ($1, $2, now() + make_interval(mins => $3),
                now() + make_interval(mins => $3 + $4), $5, $6)
        returning id
        """,
        await world.course_id(slug),
        title,
        opens_in_minutes,
        open_for_minutes,
        duration_minutes,
        published,
    )
    ids: list[UUID] = []
    for position in range(1, questions + 1):
        question_id: UUID = await world.db.fetchval(
            "insert into app.quiz_questions (quiz_id, position, prompt, options) "
            "values ($1, $2, $3, $4::jsonb) returning id",
            quiz_id,
            position,
            f"Question {position}: pick the correct sentence.",
            json.dumps(OPTIONS),
        )
        await world.db.execute(
            "insert into app.quiz_answer_keys (question_id, correct_index, explanation) "
            "values ($1, $2, $3)",
            question_id,
            CORRECT,
            SECRET_EXPLANATION,
        )
        ids.append(question_id)
    return Quiz(id=quiz_id, questions=ids)


async def ready_student(
    world: World, client: httpx.AsyncClient, slug: str = "spoken-english", **kwargs: Any
) -> Actor:
    """An enrolled student on a registered device."""
    actor = await world.user("student", **kwargs)
    await world.enroll(actor, slug)
    await world.register_device(client, actor)
    return actor


async def start(client: httpx.AsyncClient, actor: Actor, quiz: Quiz) -> httpx.Response:
    return await client.post(f"{API}/quizzes/{quiz.id}/start", headers=actor.headers)


async def save(
    client: httpx.AsyncClient, actor: Actor, attempt_id: str, question_id: UUID, index: int | None
) -> httpx.Response:
    return await client.put(
        f"{API}/quizzes/attempts/{attempt_id}/answers/{question_id}",
        json={"selected_index": index},
        headers=actor.headers,
    )


async def submit(client: httpx.AsyncClient, actor: Actor, attempt_id: str) -> httpx.Response:
    return await client.post(f"{API}/quizzes/attempts/{attempt_id}/submit", headers=actor.headers)


async def take(
    client: httpx.AsyncClient, actor: Actor, quiz: Quiz, answers: list[int | None]
) -> dict[str, Any]:
    """Starts, answers (by position) and submits. Returns the result."""
    started = await start(client, actor, quiz)
    assert started.status_code == 200, started.text
    attempt_id = started.json()["attempt_id"]
    for question_id, index in zip(quiz.questions, answers, strict=False):
        if index is not None:
            saved = await save(client, actor, attempt_id, question_id, index)
            assert saved.status_code == 200, saved.text
    done = await submit(client, actor, attempt_id)
    assert done.status_code == 200, done.text
    result: dict[str, Any] = done.json()
    return result


async def run_out_of_time(world: World, attempt_id: str, *, ran_for_minutes: int = 9) -> None:
    """Moves a running attempt into the past: its deadline was one minute ago."""
    await world.db.execute(
        """
        update app.quiz_attempts
        set started_at = now() - make_interval(mins => $2 + 1),
            deadline_at = now() - interval '1 minute'
        where id = $1
        """,
        UUID(attempt_id),
        ran_for_minutes,
    )


async def close_quiz(world: World, quiz: Quiz) -> None:
    """The quiz ended a moment ago."""
    await world.db.execute(
        """
        update app.quizzes
        set starts_at = least(starts_at, now() - interval '2 hours'),
            ends_at = now() - interval '1 second'
        where id = $1
        """,
        quiz.id,
    )


async def record_attempt(
    world: World, quiz: Quiz, actor: Actor, *, score: int, total: int = 3, seconds: int = 120
) -> UUID:
    """A submitted attempt written straight into the database."""
    attempt_id: UUID = await world.db.fetchval(
        """
        insert into app.quiz_attempts
          (quiz_id, user_id, started_at, deadline_at, submitted_at, score, total, time_seconds)
        values ($1, $2, now() - make_interval(secs => $5), now() + interval '10 minutes',
                now(), $3, $4, $5)
        returning id
        """,
        quiz.id,
        actor.id,
        score,
        total,
        seconds,
    )
    return attempt_id


async def attempt_count(world: World, quiz: Quiz, actor: Actor | None = None) -> int:
    count: int = await world.db.fetchval(
        "select count(*) from app.quiz_attempts where quiz_id = $1 "
        "and ($2::uuid is null or user_id = $2)",
        quiz.id,
        actor.id if actor else None,
    )
    return count


async def all_items(client: httpx.AsyncClient, actor: Actor, path: str) -> list[dict[str, Any]]:
    """Every row of a paginated list."""
    items: list[dict[str, Any]] = []
    offset = 0
    while True:
        response = await client.get(
            f"{API}{path}", params={"limit": 100, "offset": offset}, headers=actor.headers
        )
        assert response.status_code == 200, response.text
        body = response.json()
        items.extend(body["items"])
        offset += 100
        if offset >= body["page"]["total"]:
            return items
