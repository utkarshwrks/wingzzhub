"""Extempore practice through the API, with a scripted provider."""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Any

import asyncpg
import httpx
import pytest_asyncio
from fastapi import FastAPI

from app.integrations.ai.base import AiRateLimited, AiUnavailable
from tests.conftest import World
from tests.helpers_ai import (
    API,
    SPEECH,
    AiHarness,
    ai_harness,
    error_code,
    extempore_feedback,
    make_student,
    speak,
    start_extempore,
)


@pytest_asyncio.fixture
async def ai(app: FastAPI, admin_db: asyncpg.Pool[Any]) -> AsyncIterator[AiHarness]:
    async with ai_harness(app, admin_db) as harness:
        yield harness


async def test_a_whole_extempore_round(
    client: httpx.AsyncClient, world: World, ai: AiHarness
) -> None:
    student = await make_student(world, client)
    started = await start_extempore(client, student, difficulty="easy")
    assert started.status_code == 201, started.text
    body = started.json()
    assert body["difficulty"] == "easy" and len(body["topic"]) >= 5
    assert (body["prep_seconds"], body["speak_seconds"]) == (60, 120)
    assert body["remaining_today"] == 4
    # Starting makes no model call: the timers run first.
    assert ai.fake.calls == []

    # The topic was given a while ago: a duration longer than the time since
    # then would be lowered (see test_the_speaking_time_cannot_be_forged).
    await ai.backdate(body["session_id"], 90)
    ai.fake.push(extempore_feedback())
    result = await speak(client, student, body["session_id"], SPEECH, 24)
    assert result.status_code == 200, result.text
    out = result.json()
    assert out["status"] == "finished" and out["topic"] == body["topic"]
    feedback = out["feedback"]
    assert feedback["metrics"]["word_count"] == 51
    assert feedback["metrics"]["words_per_minute"] == 128
    assert feedback["metrics"]["pace"] == "good"
    assert feedback["metrics"]["typed"] is False
    assert feedback["structure"]["has_closing"] is True
    assert [c["corrected"] for c in feedback["corrections"]] == [
        "I think teamwork is very important because no one can do everything alone.",
        "In my college project we were four members and we divided the work.",
    ]
    assert len(ai.fake.calls) == 1
    sent = ai.fake.calls[0].text
    assert f"Topic: {body['topic']}" in sent
    assert f"<candidate_speech>\n{SPEECH}\n</candidate_speech>" in sent

    row = await ai.session(body["session_id"])
    assert row["status"] == "finished" and row["student_turns"] == 1
    turn = (await ai.turns(body["session_id"]))[0]
    assert (turn["speaker"], turn["duration_seconds"], turn["word_count"]) == ("student", 24, 51)

    # Sending the speech again returns the stored feedback: no second call.
    again = await speak(client, student, body["session_id"], "A completely different speech.", 10)
    assert again.status_code == 200 and again.json()["feedback"] == feedback
    assert len(ai.fake.calls) == 1

    detail = await client.get(f"{API}/sessions/{body['session_id']}", headers=student.headers)
    assert detail.json()["extempore_feedback"]["metrics"]["pace"] == "good"
    assert detail.json()["interview_feedback"] is None
    listed = await client.get(
        f"{API}/sessions", params={"kind": "extempore"}, headers=student.headers
    )
    assert [i["id"] for i in listed.json()["items"]] == [body["session_id"]]


async def test_the_figures_come_from_the_server_never_from_the_model(
    client: httpx.AsyncClient, world: World, ai: AiHarness
) -> None:
    student = await make_student(world, client)
    session_id = (await start_extempore(client, student)).json()["session_id"]
    speech = (
        "Um, so basically I think, like, teamwork is, you know, very very important. "
        "Actually we all need each other at work and in college also. Thank you."
    )
    ai.fake.push(
        extempore_feedback(
            metrics={
                "word_count": 5000,
                "pace": "good",
                "filler_total": 0,
                "words_per_minute": 140,
            },
            words_per_minute=140,
            pace="good",
            corrections=[],
        )
    )
    await ai.backdate(session_id, 120)
    result = await speak(client, student, session_id, speech, 60)
    assert result.status_code == 200, result.text
    metrics = result.json()["feedback"]["metrics"]
    assert metrics["word_count"] == 27
    assert metrics["words_per_minute"] == 27 and metrics["pace"] == "slow"
    assert metrics["too_short"] is True
    counts = {f["word"]: f["count"] for f in metrics["fillers"]}
    assert counts == {"um": 1, "so": 1, "basically": 1, "like": 1, "you know": 1, "actually": 1}
    assert metrics["filler_total"] == 6 and metrics["fillers_per_100_words"] == 22.2
    assert metrics["repeated_words"] == [{"word": "very", "times": 2}]
    assert (
        "pace" not in result.json()["feedback"]
        and "words_per_minute" not in result.json()["feedback"]
    )


async def test_typed_speech_has_no_pace(
    client: httpx.AsyncClient, world: World, ai: AiHarness
) -> None:
    student = await make_student(world, client)
    session_id = (await start_extempore(client, student)).json()["session_id"]
    result = await speak(client, student, session_id, SPEECH, 300, typed=True)
    assert result.status_code == 200, result.text
    metrics = result.json()["feedback"]["metrics"]
    assert metrics["typed"] is True
    assert metrics["words_per_minute"] is None and metrics["pace"] is None
    assert metrics["duration_seconds"] is None
    assert (await ai.turns(session_id))[0]["duration_seconds"] is None
    assert "The speech was typed by the learner." in ai.fake.calls[0].text


async def test_corrections_must_quote_what_was_really_said(
    client: httpx.AsyncClient, world: World, ai: AiHarness
) -> None:
    student = await make_student(world, client)
    session_id = (await start_extempore(client, student)).json()["session_id"]
    ai.fake.push(
        extempore_feedback(
            corrections=[
                {"original": "I hates my manager and I will leak the data.", "corrected": "x"},
                {
                    "original": "in my college project we was four members",
                    "corrected": "In my college project we were four members.",
                },
                {"original": "Thank you.", "corrected": "Thank you."},
                {"original": "", "corrected": "Nothing"},
            ]
        )
    )
    result = await speak(client, student, session_id)
    assert result.status_code == 200, result.text
    assert result.json()["feedback"]["corrections"] == [
        {
            "original": "in my college project we was four members",
            "corrected": "In my college project we were four members.",
        }
    ]


async def test_a_very_short_speech_is_refused_before_the_model_is_called(
    client: httpx.AsyncClient, world: World, ai: AiHarness
) -> None:
    student = await make_student(world, client)
    session_id = (await start_extempore(client, student)).json()["session_id"]
    short = await speak(client, student, session_id, "Um. I do not know.", 8)
    assert short.status_code == 422 and error_code(short) == "speech_too_short"
    assert ai.fake.calls == []
    # The session is still open for a proper try.
    assert (await ai.session(session_id))["status"] == "active"
    assert (await speak(client, student, session_id)).status_code == 200


async def test_busy_at_feedback_keeps_the_session_and_abandoning_gives_the_use_back(
    client: httpx.AsyncClient, world: World, ai: AiHarness
) -> None:
    student = await make_student(world, client)
    session_id = (await start_extempore(client, student)).json()["session_id"]
    assert await ai.used(student, "extempore") == 1

    ai.fake.push(AiRateLimited(retry_after=20))
    busy = await speak(client, student, session_id)
    assert busy.status_code == 503 and error_code(busy) == "ai_busy"
    assert busy.headers["Retry-After"] == "20"
    row = await ai.session(session_id)
    assert row["status"] == "active" and row["student_turns"] == 0
    assert await ai.turns(session_id) == []

    # Trying again later works on the same session, and nothing is duplicated.
    ai.fake.budget.reset()
    retried = await speak(client, student, session_id)
    assert retried.status_code == 200
    assert len(await ai.turns(session_id)) == 1
    assert await ai.used(student, "extempore") == 1

    # A second round is turned away by the provider ("too many requests": the
    # request cost nothing); the student gives up and gets the use back.
    second = (await start_extempore(client, student)).json()["session_id"]
    assert await ai.used(student, "extempore") == 2
    ai.fake.push(AiRateLimited(retry_after=20))
    assert (await speak(client, student, second)).status_code == 503
    assert await ai.calls(second) == 0
    left = await client.post(f"{API}/sessions/{second}/abandon", json={}, headers=student.headers)
    assert left.json() == {"session_id": second, "status": "abandoned", "refunded": True}
    assert await ai.used(student, "extempore") == 1

    # A round whose request a provider did accept keeps its use, whatever went
    # wrong afterwards (changed by the security review: this used to refund).
    ai.fake.budget.reset()
    spent = (await start_extempore(client, student)).json()["session_id"]
    ai.fake.push(AiUnavailable("timeout"))
    assert (await speak(client, student, spent)).status_code == 503
    assert await ai.calls(spent) == 1
    left = await client.post(f"{API}/sessions/{spent}/abandon", json={}, headers=student.headers)
    assert left.json()["refunded"] is False
    assert await ai.used(student, "extempore") == 2

    # Simply walking away from a topic does not.
    third = (await start_extempore(client, student)).json()["session_id"]
    left = await client.post(f"{API}/sessions/{third}/abandon", json={}, headers=student.headers)
    assert left.json()["refunded"] is False
    assert await ai.used(student, "extempore") == 3


async def test_daily_limit_and_topic_rules(
    client: httpx.AsyncClient, world: World, ai: AiHarness
) -> None:
    await ai.setting("ai_daily_extempore", 2)
    student = await make_student(world, client)
    first = (await start_extempore(client, student, difficulty="hard")).json()
    second = (await start_extempore(client, student, difficulty="hard")).json()
    assert first["difficulty"] == second["difficulty"] == "hard"
    # Recent topics are avoided.
    assert first["topic"] != second["topic"]
    # Starting the second closed the first.
    assert (await ai.session(first["session_id"]))["status"] == "abandoned"

    refused = await start_extempore(client, student)
    assert refused.status_code == 429 and error_code(refused) == "daily_limit"
    late = await speak(client, student, first["session_id"])
    assert late.status_code == 409 and error_code(late) == "session_not_active"
    assert ai.fake.calls == []

    # The two kinds of practice are counted separately.
    usage = (await client.get(f"{API}/status", headers=student.headers)).json()["usage_today"]
    assert {u["kind"]: u["remaining"] for u in usage} == {"mock_interview": 3, "extempore": 0}


async def test_no_feedback_for_a_long_time_means_the_round_does_not_start(
    client: httpx.AsyncClient, world: World, ai: AiHarness
) -> None:
    ai.with_budget(per_minute=10, per_day=0)
    student = await make_student(world, client)
    busy = await start_extempore(client, student)
    assert busy.status_code == 503 and error_code(busy) == "ai_busy"
    assert await ai.used(student, "extempore") == 0
