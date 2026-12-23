"""Mock interview through the API, with a scripted provider."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from typing import Any

import asyncpg
import httpx
import pytest_asyncio
from fastapi import FastAPI

from app.integrations.ai.base import AiBlocked, AiRateLimited, AiUnavailable
from tests.conftest import World
from tests.helpers_ai import (
    API,
    GOOD_INTERVIEW_FEEDBACK,
    AiHarness,
    ai_harness,
    answer,
    error_code,
    finish,
    make_student,
    start_interview,
)


@pytest_asyncio.fixture
async def ai(app: FastAPI, admin_db: asyncpg.Pool[Any]) -> AsyncIterator[AiHarness]:
    async with ai_harness(app, admin_db) as harness:
        yield harness


async def test_a_whole_interview(client: httpx.AsyncClient, world: World, ai: AiHarness) -> None:
    student = await make_student(world, client)
    ai.fake.push(
        {"question": "To begin, what interests you about software engineering?"},
        {"question": "Which project taught you the most, and why?"},
        GOOD_INTERVIEW_FEEDBACK,
    )

    started = await start_interview(client, student)
    assert started.status_code == 201, started.text
    body = started.json()
    assert body["question"] == "To begin, what interests you about software engineering?"
    assert body["turn"] == 1 and body["max_turns"] == 6
    assert body["role"] == "Software engineer" and body["company_name"] is None
    assert body["remaining_today"] == 2
    session_id = body["session_id"]

    first = await answer(client, student, session_id, 1, "I enjoy solving problems with code.")
    assert first.status_code == 200, first.text
    assert first.json() == {
        "session_id": session_id,
        "turn": 1,
        "done": False,
        "question": "Which project taught you the most, and why?",
        "next_turn": 2,
        "max_turns": 6,
        "replayed": False,
    }

    last = await answer(
        client, student, session_id, 2, "My library app.", duration_seconds=12, finish=True
    )
    assert last.json()["done"] is True and last.json()["question"] is None

    result = await finish(client, student, session_id)
    assert result.status_code == 200, result.text
    feedback = result.json()["feedback"]
    assert feedback["content"] == GOOD_INTERVIEW_FEEDBACK["content"]
    assert feedback["better_answer"]["question_number"] == 1
    assert len(ai.fake.calls) == 3

    # The second question was written from the first exchange, inside its block.
    second_call = ai.fake.calls[1].text
    assert "Job role: Software engineer" in second_call
    assert (
        "<candidate_answer>\nI enjoy solving problems with code.\n</candidate_answer>"
        in second_call
    )
    # The feedback call saw both answers.
    assert "My library app." in ai.fake.calls[2].text

    row = await ai.session(session_id)
    assert row["status"] == "finished" and row["provider"] == "fake"
    assert json.loads(row["feedback"])["kind"] == "mock_interview"
    turns = await ai.turns(session_id)
    assert [t["speaker"] for t in turns] == ["interviewer", "student", "interviewer", "student"]
    assert turns[3]["duration_seconds"] == 12 and turns[3]["word_count"] == 3

    # Finishing again returns the same feedback without another model call.
    again = await finish(client, student, session_id)
    assert again.status_code == 200 and again.json()["feedback"] == feedback
    assert len(ai.fake.calls) == 3

    # History and detail show it to its owner.
    listed = await client.get(
        f"{API}/sessions", params={"kind": "mock_interview"}, headers=student.headers
    )
    assert listed.json()["page"]["total"] == 1
    assert listed.json()["items"][0]["interview_feedback"]["summary"] == feedback["summary"]
    detail = await client.get(f"{API}/sessions/{session_id}", headers=student.headers)
    assert detail.status_code == 200
    assert [t["position"] for t in detail.json()["turns"]] == [1, 2, 3, 4]
    assert detail.json()["next_turn"] is None

    # A finished interview takes no more answers.
    late = await answer(client, student, session_id, 3, "One more thing.")
    assert late.status_code == 409 and error_code(late) == "session_not_active"


async def test_role_and_company_choices(
    client: httpx.AsyncClient, world: World, ai: AiHarness, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await make_student(world, client)
    options = await client.get(f"{API}/interview/options", headers=student.headers)
    assert options.status_code == 200
    keys = [r["key"] for r in options.json()["roles"]]
    assert "software_engineer" in keys and "customer_support" in keys and "other" not in keys
    assert options.json()["other_role_key"] == "other"

    # A free-text role is cleaned and bounded; a role that is not on the list is refused.
    other = await start_interview(
        client,
        student,
        role="other",
        role_other="  Graphic   designer ",
        company_name="Acme & Co",
    )
    assert other.status_code == 201, other.text
    assert other.json()["role"] == "Graphic designer"
    assert other.json()["company_name"] == "Acme & Co"
    assert "Job role: Graphic designer\n" in ai.fake.calls[-1].text
    assert "Company: Acme & Co" in ai.fake.calls[-1].text

    calls = len(ai.fake.calls)
    for bad in (
        {"role": "chief_wizard"},
        {"role": "other"},
        {"role": "software_engineer", "role_other": "Tester"},
        {"role": "other", "role_other": "call me on 9876543210"},
        {"role": "other", "role_other": "see www.evil.com"},
        {"role": "other", "role_other": "x" * 61},
        # Refused, not repaired: markup used to be stripped and the rest kept.
        {"role": "other", "role_other": "Graphic designer <b>"},
        {"role": "software_engineer", "company_name": "<<<>>>"},
        {"role": "software_engineer", "company_name": "mail a@b.com"},
        {"role": "software_engineer", "company_id": "not-a-uuid"},
        {
            "role": "software_engineer",
            "company_name": "Acme",
            "company_id": "00000000-0000-0000-0000-000000000001",
        },
    ):
        response = await client.post(f"{API}/interview/sessions", json=bad, headers=student.headers)
        assert response.status_code == 422, bad
    assert len(ai.fake.calls) == calls

    # A company that does not exist, or is still a draft, is not found.
    draft = await admin_db.fetchval(
        "insert into app.companies (slug, name, source_url, checked_on, status) "
        "values ('draft-co-ai', 'Draft Co', 'https://example.com/careers', app.today(), 'draft') "
        "returning id"
    )
    try:
        hidden = await start_interview(client, student, company_id=str(draft))
        assert hidden.status_code == 404
        await admin_db.execute("update app.companies set status = 'approved' where id = $1", draft)
        shown = await start_interview(client, student, company_id=str(draft))
        assert shown.status_code == 201 and shown.json()["company_name"] == "Draft Co"
    finally:
        await admin_db.execute("delete from app.companies where id = $1", draft)
    assert len(ai.fake.calls) == calls + 1


async def test_daily_limit_stops_before_the_provider_is_called(
    client: httpx.AsyncClient, world: World, ai: AiHarness
) -> None:
    await ai.setting("ai_daily_mock_interview", 1)
    student = await make_student(world, client)
    assert (await start_interview(client, student)).status_code == 201
    calls = len(ai.fake.calls)

    refused = await start_interview(client, student)
    assert refused.status_code == 429 and error_code(refused) == "daily_limit"
    assert "tomorrow" in refused.json()["error"]["message"]
    assert len(ai.fake.calls) == calls
    assert await ai.used(student, "mock_interview") == 1

    status = await client.get(f"{API}/status", headers=student.headers)
    usage = {u["kind"]: u for u in status.json()["usage_today"]}
    assert usage["mock_interview"] == {
        "kind": "mock_interview",
        "used": 1,
        "daily_limit": 1,
        "remaining": 0,
    }


async def test_provider_busy_at_start_refunds_the_daily_use(
    client: httpx.AsyncClient, world: World, ai: AiHarness
) -> None:
    """Changed by the security review: a use comes back only when no provider
    accepted a request. A provider error or a timeout used to refund as well,
    which let one student spend the academy's requests for nothing."""
    student = await make_student(world, client)
    first_id = (await start_interview(client, student)).json()["session_id"]
    assert await ai.used(student, "mock_interview") == 1

    # "Too many requests" from the provider cost nothing: nothing is taken,
    # no session is kept, and the session that was open stays open.
    ai.fake.push(AiRateLimited(retry_after=42))
    busy = await start_interview(client, student)
    assert busy.status_code == 503, busy.text
    assert error_code(busy) == "ai_busy"
    assert busy.json()["error"]["message"] == (
        "The AI coach is busy right now. Please try again in a little while."
    )
    assert busy.headers["Retry-After"] == "42"
    assert await ai.used(student, "mock_interview") == 1
    rows = await ai.db.fetch(
        "select id, status::text as status from app.ai_sessions where user_id = $1", student.id
    )
    assert [(str(r["id"]), r["status"]) for r in rows] == [(first_id, "active")]

    # A request the provider accepted and then failed is spent.
    for used, failure in ((2, AiUnavailable("http_503")), (3, AiUnavailable("timeout"))):
        ai.fake.budget.reset()
        ai.fake.push(failure)
        busy = await start_interview(client, student)
        assert busy.status_code == 503 and error_code(busy) == "ai_busy"
        assert busy.headers["Retry-After"] == "60"
        assert await ai.used(student, "mock_interview") == used

    rows = await ai.db.fetch(
        "select status::text as status, turn_count from app.ai_sessions where user_id = $1 "
        "order by started_at",
        student.id,
    )
    assert [r["status"] for r in rows] == ["abandoned"] * 3
    assert sum(r["turn_count"] for r in rows) == 1
    await ai.setting("ai_daily_mock_interview", 10)

    # A provider that asked for 42 seconds is not called again before then.
    ai.fake.budget.reset()
    ai.fake.push(AiRateLimited(retry_after=42))
    first = await start_interview(client, student)
    assert first.headers["Retry-After"] == "42"
    calls = len(ai.fake.calls)
    second = await start_interview(client, student)
    assert second.status_code == 503 and len(ai.fake.calls) == calls


async def test_academy_wide_budget_says_busy_without_calling_the_provider(
    client: httpx.AsyncClient, world: World, ai: AiHarness
) -> None:
    ai.with_budget(per_minute=100, per_day=2)
    alice = await make_student(world, client)
    bob = await make_student(world, client)
    carol = await make_student(world, client)
    assert (await start_interview(client, alice)).status_code == 201
    assert (await start_interview(client, bob)).status_code == 201
    assert len(ai.fake.calls) == 2

    busy = await start_interview(client, carol)
    assert busy.status_code == 503 and error_code(busy) == "ai_busy"
    assert int(busy.headers["Retry-After"]) >= 1
    assert len(ai.fake.calls) == 2
    # Nothing was taken from the student who was turned away.
    assert await ai.used(carol, "mock_interview") == 0
    assert (
        await ai.db.fetchval("select count(*) from app.ai_sessions where user_id = $1", carol.id)
        == 0
    )

    # The per-minute allowance works the same way.
    ai.with_budget(per_minute=1, per_day=100)
    assert (await start_interview(client, carol)).status_code == 201
    again = await start_interview(client, alice)
    assert again.status_code == 503 and int(again.headers["Retry-After"]) <= 61
    assert len(ai.fake.calls) == 3


async def test_a_second_provider_answers_when_the_first_is_busy(
    client: httpx.AsyncClient, world: World, ai: AiHarness
) -> None:
    from app.core.ai_prompts import REPAIR_NOTE
    from app.integrations.ai.base import AiChain
    from app.integrations.ai.fake import FakeProvider

    backup = FakeProvider(name="backup", model="backup-1")
    ai.use(AiChain([ai.fake, backup], [ai.fake, backup], repair_note=REPAIR_NOTE))
    student = await make_student(world, client)

    ai.fake.push(AiRateLimited(retry_after=30))
    backup.push({"question": "What made you apply for this role?"})
    started = await start_interview(client, student)
    assert started.status_code == 201
    assert started.json()["question"] == "What made you apply for this role?"
    assert len(ai.fake.calls) == 1 and len(backup.calls) == 1
    status = await client.get(f"{API}/status", headers=student.headers)
    assert status.json()["providers"] == ["fake", "backup"]

    # The feedback records the provider that really answered.
    await answer(
        client, student, started.json()["session_id"], 1, "I like building things.", finish=True
    )
    backup.push(GOOD_INTERVIEW_FEEDBACK)
    assert (await finish(client, student, started.json()["session_id"])).status_code == 200
    row = await ai.session(started.json()["session_id"])
    assert (row["provider"], row["model"]) == ("backup", "backup-1")
    assert len(ai.fake.calls) == 1


async def test_failure_mid_session_keeps_the_answer_once_and_the_session_usable(
    client: httpx.AsyncClient, world: World, ai: AiHarness
) -> None:
    student = await make_student(world, client)
    session_id = (await start_interview(client, student)).json()["session_id"]
    used = await ai.used(student, "mock_interview")

    ai.fake.push(AiUnavailable("http_500"))
    failed = await answer(client, student, session_id, 1, "I studied commerce in college.")
    assert failed.status_code == 503 and error_code(failed) == "ai_busy"
    assert "Retry-After" in failed.headers
    turns = await ai.turns(session_id)
    assert [t["speaker"] for t in turns] == ["interviewer", "student"]
    assert (await ai.session(session_id))["status"] == "active"
    assert await ai.used(student, "mock_interview") == used

    # The client repeats the same turn: no second copy of the answer.
    ai.fake.push({"question": "What did you enjoy most about commerce?"})
    retried = await answer(client, student, session_id, 1, "I studied commerce in college.")
    assert retried.status_code == 200, retried.text
    assert retried.json()["question"] == "What did you enjoy most about commerce?"
    assert retried.json()["replayed"] is True and retried.json()["next_turn"] == 2
    turns = await ai.turns(session_id)
    assert [t["speaker"] for t in turns] == ["interviewer", "student", "interviewer"]
    assert turns[1]["content"] == "I studied commerce in college."

    # And the interview carries on.
    assert (await answer(client, student, session_id, 2, "Accounting.")).status_code == 200


async def test_double_posted_answer_makes_one_turn_and_one_call(
    client: httpx.AsyncClient, world: World, ai: AiHarness
) -> None:
    student = await make_student(world, client)
    session_id = (await start_interview(client, student)).json()["session_id"]
    calls = len(ai.fake.calls)

    first = await answer(client, student, session_id, 1, "I am good at explaining things.")
    second = await answer(client, student, session_id, 1, "I am good at explaining things.")
    different = await answer(client, student, session_id, 1, "A different answer entirely.")
    assert first.status_code == second.status_code == different.status_code == 200
    assert second.json()["question"] == first.json()["question"] == different.json()["question"]
    assert first.json()["replayed"] is False and second.json()["replayed"] is True
    assert len(ai.fake.calls) == calls + 1
    turns = await ai.turns(session_id)
    assert [t["speaker"] for t in turns] == ["interviewer", "student", "interviewer"]
    assert turns[1]["content"] == "I am good at explaining things."

    # Two at the same moment: one is processed, the other is refused or replays it.
    ai.fake.clear()

    both = await asyncio.gather(
        answer(client, student, session_id, 2, "Second answer."),
        answer(client, student, session_id, 2, "Second answer."),
    )
    codes = sorted(r.status_code for r in both)
    assert codes in ([200, 200], [200, 409])
    if codes == [200, 409]:
        refused = next(r for r in both if r.status_code == 409)
        assert error_code(refused) == "ai_in_progress"
    assert len(ai.fake.calls) == 1
    assert [t["speaker"] for t in await ai.turns(session_id)] == [
        "interviewer",
        "student",
        "interviewer",
        "student",
        "interviewer",
    ]


async def test_answers_must_come_in_order(
    client: httpx.AsyncClient, world: World, ai: AiHarness
) -> None:
    student = await make_student(world, client)
    session_id = (await start_interview(client, student)).json()["session_id"]
    calls = len(ai.fake.calls)
    for turn in (2, 5, 60):
        skipped = await answer(client, student, session_id, turn, "Skipping ahead.")
        assert skipped.status_code == 409 and error_code(skipped) == "turn_out_of_order"
    for turn in (0, -1, 61, "1; drop table", None):
        bad = await client.post(
            f"{API}/interview/sessions/{session_id}/answers",
            json={"turn": turn, "answer": "x"},
            headers=student.headers,
        )
        assert bad.status_code == 422
    assert len(ai.fake.calls) == calls
    assert len(await ai.turns(session_id)) == 1


async def test_turn_cap_is_enforced(client: httpx.AsyncClient, world: World, ai: AiHarness) -> None:
    await ai.setting("ai_max_turns", 2)
    student = await make_student(world, client)
    started = (await start_interview(client, student)).json()
    assert started["max_turns"] == 2
    session_id = started["session_id"]

    first = await answer(client, student, session_id, 1, "First answer.")
    assert first.json()["done"] is False
    calls = len(ai.fake.calls)
    second = await answer(client, student, session_id, 2, "Second answer.")
    assert second.status_code == 200
    assert second.json()["done"] is True and second.json()["question"] is None
    # No question is asked once the cap is reached.
    assert len(ai.fake.calls) == calls

    third = await answer(client, student, session_id, 3, "Third answer.")
    assert third.status_code == 409 and error_code(third) == "turn_limit"
    assert len(ai.fake.calls) == calls
    assert (await ai.session(session_id))["student_turns"] == 2

    # The API's own cap applies even when the database allows more.
    await ai.setting("ai_max_turns", 60)
    other = await make_student(world, client)
    assert (await start_interview(client, other)).json()["max_turns"] == 6


async def test_feedback_needs_at_least_one_answer(
    client: httpx.AsyncClient, world: World, ai: AiHarness
) -> None:
    student = await make_student(world, client)
    session_id = (await start_interview(client, student)).json()["session_id"]
    calls = len(ai.fake.calls)
    empty = await finish(client, student, session_id)
    assert empty.status_code == 409 and error_code(empty) == "nothing_to_review"
    assert len(ai.fake.calls) == calls
    assert (await ai.session(session_id))["status"] == "active"


async def test_feedback_failure_leaves_the_session_open_for_another_try(
    client: httpx.AsyncClient, world: World, ai: AiHarness
) -> None:
    student = await make_student(world, client)
    session_id = (await start_interview(client, student)).json()["session_id"]
    await answer(client, student, session_id, 1, "I enjoy working with numbers.", finish=True)

    ai.fake.push(AiRateLimited(retry_after=5))
    busy = await finish(client, student, session_id)
    assert busy.status_code == 503 and error_code(busy) == "ai_busy"
    assert busy.headers["Retry-After"] == "5"
    assert (await ai.session(session_id))["status"] == "active"

    ai.fake.budget.reset()
    ai.fake.push(GOOD_INTERVIEW_FEEDBACK)
    done = await finish(client, student, session_id)
    assert done.status_code == 200 and done.json()["status"] == "finished"


async def test_a_safety_block_asks_the_student_to_rephrase(
    client: httpx.AsyncClient, world: World, ai: AiHarness
) -> None:
    student = await make_student(world, client)
    session_id = (await start_interview(client, student)).json()["session_id"]
    ai.fake.push(AiBlocked("reply_blocked"))
    blocked = await answer(client, student, session_id, 1, "Something the filter dislikes.")
    assert blocked.status_code == 422 and error_code(blocked) == "ai_rephrase"
    assert blocked.json()["error"]["message"] == "Please rephrase your answer."
    # The answer was not kept, so the same turn can be answered another way.
    assert len(await ai.turns(session_id)) == 1
    calls = len(ai.fake.calls)
    again = await answer(client, student, session_id, 1, "A calmer answer.")
    assert again.status_code == 200 and again.json()["replayed"] is False
    assert len(ai.fake.calls) == calls + 1


async def test_abandon_closes_without_a_refund_and_starting_again_closes_the_old_one(
    client: httpx.AsyncClient, world: World, ai: AiHarness
) -> None:
    student = await make_student(world, client)
    first = (await start_interview(client, student)).json()["session_id"]
    second = (await start_interview(client, student)).json()["session_id"]
    assert (await ai.session(first))["status"] == "abandoned"

    left = await client.post(f"{API}/sessions/{second}/abandon", json={}, headers=student.headers)
    assert left.status_code == 200
    assert left.json() == {"session_id": second, "status": "abandoned", "refunded": False}
    # Leaving does not earn the use back: each start cost a model call.
    assert await ai.used(student, "mock_interview") == 2
    # Abandoning twice is harmless, and nothing can be said afterwards.
    assert (
        await client.post(f"{API}/sessions/{second}/abandon", json={}, headers=student.headers)
    ).json()["status"] == "abandoned"
    after = await answer(client, student, second, 1, "Hello?")
    assert after.status_code == 409 and error_code(after) == "session_not_active"
    refused = await finish(client, student, second)
    assert refused.status_code == 409 and error_code(refused) == "session_not_active"

    # A client cannot ask for a refund.
    sneaky = await client.post(
        f"{API}/sessions/{second}/abandon", json={"refund": True}, headers=student.headers
    )
    assert sneaky.status_code == 422


async def test_an_old_session_cannot_be_answered(
    client: httpx.AsyncClient, world: World, ai: AiHarness
) -> None:
    student = await make_student(world, client)
    session_id = (await start_interview(client, student)).json()["session_id"]
    await ai.db.execute(
        "update app.ai_sessions set started_at = now() - interval '4 hours' where id = $1::uuid",
        session_id,
    )
    calls = len(ai.fake.calls)
    late = await answer(client, student, session_id, 1, "Sorry I was away.")
    assert late.status_code == 409 and error_code(late) == "session_not_active"
    assert len(ai.fake.calls) == calls


async def test_per_user_rate_limit(
    app: FastAPI, client: httpx.AsyncClient, world: World, ai: AiHarness
) -> None:
    from app.core.ratelimit import RateLimiter

    app.state.ai_user_limiter = RateLimiter(3)
    student = await make_student(world, client)
    other = await make_student(world, client)
    session_id = (await start_interview(client, student)).json()["session_id"]
    assert (await answer(client, student, session_id, 1, "One.")).status_code == 200
    assert (await answer(client, student, session_id, 2, "Two.")).status_code == 200
    calls = len(ai.fake.calls)
    limited = await answer(client, student, session_id, 3, "Three.")
    assert limited.status_code == 429 and error_code(limited) == "rate_limited"
    assert "Retry-After" in limited.headers
    assert len(ai.fake.calls) == calls
    # One person's limit is not another's.
    assert (await start_interview(client, other)).status_code == 201


async def test_staff_are_counted_but_not_limited(
    client: httpx.AsyncClient, world: World, ai: AiHarness
) -> None:
    await ai.setting("ai_daily_mock_interview", 1)
    trainer = await world.user("trainer")
    for _ in range(2):
        started = await start_interview(client, trainer)
        assert started.status_code == 201 and started.json()["remaining_today"] is None
