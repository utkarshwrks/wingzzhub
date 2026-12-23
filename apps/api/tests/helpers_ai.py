"""Shared helpers for the AI practice tests.

No test calls a real model. The provider chain on the app is replaced by a
scripted `FakeProvider`, and the Groq and Gemini adapters are exercised
against `httpx.MockTransport` with replies in the shape their documentation
shows. Data is arranged as a superuser; everything under test goes through
the API with a signed token.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID

import asyncpg
import httpx
from fastapi import FastAPI

from app.core.ai_prompts import REPAIR_NOTE
from app.integrations.ai.base import AiChain, Budget
from app.integrations.ai.fake import FakeProvider
from app.integrations.ai.registry import STATE_ATTRIBUTE
from tests.conftest import Actor, World

API = "/api/v1/ai"
_UNSET = object()

GOOD_QUESTION = {"question": "What did you learn from your final-year project?"}

GOOD_INTERVIEW_FEEDBACK: dict[str, Any] = {
    "content": {"score": 4, "comment": "Your answers were relevant and gave examples."},
    "structure": {"score": 3, "comment": "Start with the main point, then give the example."},
    "clarity": {"score": 4, "comment": "Your English was clear and easy to follow."},
    "strengths": ["You gave real examples.", "You stayed on the question."],
    "improvements": ["Keep each answer under one minute.", "End with what you learned."],
    "better_answer": {
        "question_number": 1,
        "sample_answer": "I studied computer science and enjoyed building small web projects.",
    },
    "summary": "A solid practice round. Keep adding examples to your answers.",
}

SPEECH = (
    "Good morning everyone. Today I want to talk about teamwork at the workplace. "
    "I thinks teamwork are very important because no one can do everything alone. "
    "In my college project we was four members and we divided the work. "
    "Finally, I believe a good team listens to each other. Thank you."
)


def extempore_feedback(**overrides: Any) -> dict[str, Any]:
    reply: dict[str, Any] = {
        "content": {"score": 4, "comment": "You stayed on the topic and gave an example."},
        "structure": {
            "score": 4,
            "comment": "You had an opening, two points and a closing.",
            "has_opening": True,
            "has_points": True,
            "has_closing": True,
        },
        "clarity": {"score": 3, "comment": "Watch subject and verb agreement."},
        "corrections": [
            {
                "original": "I thinks teamwork are very important because no one can do everything alone.",
                "corrected": "I think teamwork is very important because no one can do everything alone.",
            },
            {
                "original": "In my college project we was four members and we divided the work.",
                "corrected": "In my college project we were four members and we divided the work.",
            },
        ],
        "strengths": ["A clear opening.", "A real example from college."],
        "improvements": ["Check verb forms.", "Add one more point."],
        "summary": "Good effort. Practise verb agreement and you will sound more confident.",
    }
    reply.update(overrides)
    return reply


@dataclass
class AiHarness:
    """The fake provider behind the app, and the database settings for this test."""

    app: FastAPI
    db: asyncpg.Pool[Any]
    fake: FakeProvider
    chain: AiChain
    extra: list[FakeProvider] = field(default_factory=list)

    async def feature(self, mode: str) -> None:
        await self.db.execute(
            "update app.feature_access set mode = $1::app.feature_mode "
            "where feature_key = 'ai_practice'",
            mode,
        )

    async def setting(self, key: str, value: int) -> None:
        await self.db.execute("update app.settings set value = $2 where key = $1", key, value)

    def use(self, chain: AiChain) -> None:
        setattr(self.app.state, STATE_ATTRIBUTE, chain)
        self.chain = chain

    def no_provider(self) -> None:
        """As if no API key were configured."""
        self.use(AiChain(repair_note=REPAIR_NOTE))

    def with_budget(self, *, per_minute: int, per_day: int) -> None:
        """The same fake, with an academy-wide allowance."""
        self.fake.budget = Budget(requests_per_minute=per_minute, requests_per_day=per_day)

    async def used(self, actor: Actor, kind: str) -> int:
        count: int | None = await self.db.fetchval(
            "select count from app.ai_usage where user_id = $1 and day = app.today() "
            "and kind = $2::app.ai_kind",
            actor.id,
            kind,
        )
        return count or 0

    async def session(self, session_id: str | UUID) -> asyncpg.Record:
        row = await self.db.fetchrow(
            "select * from app.ai_sessions where id = $1::uuid", str(session_id)
        )
        assert row is not None
        return row

    async def turns(self, session_id: str | UUID) -> list[asyncpg.Record]:
        rows: list[asyncpg.Record] = await self.db.fetch(
            "select position, speaker::text as speaker, content, duration_seconds, word_count "
            "from app.ai_turns where session_id = $1::uuid order by position",
            str(session_id),
        )
        return rows

    async def calls(self, session_id: str | UUID) -> int:
        """Model calls counted in the database for this session."""
        count: int | None = await self.db.fetchval(
            "select calls from app.ai_call_counts where session_id = $1::uuid", str(session_id)
        )
        return count or 0

    async def provider_requests(self, provider: str = "fake", model: str = "fake-1") -> int:
        """Requests counted in the database for this provider today, by everybody."""
        count: int | None = await self.db.fetchval(
            "select requests from app.ai_provider_usage "
            "where provider = $1 and model = $2 and day = app.today()",
            provider,
            model,
        )
        return count or 0

    async def backdate(self, session_id: str | UUID, seconds: int) -> None:
        """As if the session had started this long ago (the topic was given then)."""
        await self.db.execute(
            "update app.ai_sessions set started_at = started_at - make_interval(secs => $2) "
            "where id = $1::uuid",
            str(session_id),
            float(seconds),
        )

    def sent(self) -> str:
        """Everything handed to the provider so far, as one string."""
        return "\n".join(call.text for call in self.fake.calls)


# What the AI routes keep on the app between requests.
_STATE = ("ai_user_limiter", "ai_busy_sessions", "ai_gate")


@asynccontextmanager
async def ai_harness(app: FastAPI, db: asyncpg.Pool[Any]) -> AsyncIterator[AiHarness]:
    """AI practice switched on for enrolled students, answered by a scripted fake."""
    state = app.state
    before_chain = getattr(state, STATE_ATTRIBUTE, _UNSET)
    before_mode = await db.fetchval(
        "select mode::text from app.feature_access where feature_key = 'ai_practice'"
    )
    before_settings = await db.fetch("select key, value from app.settings where key like 'ai_%'")

    fake = FakeProvider()
    chain = AiChain([fake], [fake], repair_note=REPAIR_NOTE)
    harness = AiHarness(app=app, db=db, fake=fake, chain=chain)
    harness.use(chain)
    for attribute in _STATE:
        if hasattr(state, attribute):
            delattr(state, attribute)
    await harness.feature("enrolled")
    # The academy-wide count of requests per provider and day is in the
    # database and would otherwise carry over from one test to the next.
    await db.execute("delete from app.ai_provider_usage")
    try:
        yield harness
    finally:
        if before_chain is _UNSET:
            if hasattr(state, STATE_ATTRIBUTE):
                delattr(state, STATE_ATTRIBUTE)
        else:
            setattr(state, STATE_ATTRIBUTE, before_chain)
        for attribute in _STATE:
            if hasattr(state, attribute):
                delattr(state, attribute)
        await harness.feature(before_mode)
        for row in before_settings:
            await harness.setting(row["key"], row["value"])


async def make_student(
    world: World,
    client: httpx.AsyncClient,
    *,
    full_name: str = "Zubin Qureshi",
    phone: str | None = None,
) -> Actor:
    """An enrolled student on their registered device."""
    actor = await world.user("student", full_name=full_name)
    await world.enroll(actor, "spoken-english")
    await world.db.execute(
        "update app.profiles set full_name = $2, phone = $3 where id = $1",
        actor.id,
        full_name,
        phone,
    )
    await world.register_device(client, actor)
    return actor


async def start_interview(client: httpx.AsyncClient, actor: Actor, **body: Any) -> httpx.Response:
    payload = {"role": "software_engineer", **body}
    return await client.post(f"{API}/interview/sessions", json=payload, headers=actor.headers)


async def answer(
    client: httpx.AsyncClient, actor: Actor, session_id: str, turn: int, text: str, **body: Any
) -> httpx.Response:
    return await client.post(
        f"{API}/interview/sessions/{session_id}/answers",
        json={"turn": turn, "answer": text, **body},
        headers=actor.headers,
    )


async def finish(client: httpx.AsyncClient, actor: Actor, session_id: str) -> httpx.Response:
    return await client.post(
        f"{API}/interview/sessions/{session_id}/finish", json={}, headers=actor.headers
    )


async def start_extempore(client: httpx.AsyncClient, actor: Actor, **body: Any) -> httpx.Response:
    return await client.post(f"{API}/extempore/sessions", json=body, headers=actor.headers)


async def speak(
    client: httpx.AsyncClient,
    actor: Actor,
    session_id: str,
    transcript: str = SPEECH,
    duration_seconds: int = 30,
    **body: Any,
) -> httpx.Response:
    return await client.post(
        f"{API}/extempore/sessions/{session_id}/speech",
        json={"transcript": transcript, "duration_seconds": duration_seconds, **body},
        headers=actor.headers,
    )


def error_code(response: httpx.Response) -> str:
    code: str = response.json()["error"]["code"]
    return code
