"""Shared helpers for the Writing section and GD brainstorming tests.

No test calls a real provider: text comes from the scripted `FakeProvider`
(through `ai_harness`) and vectors from `FakeEmbedder`.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

import asyncpg
import httpx
from fastapi import FastAPI

from app.core import indexer
from app.integrations.ai.embeddings import FakeEmbedder
from app.integrations.ai.registry import EMBEDDER_ATTRIBUTE
from tests.conftest import Actor, FakeStorage, World, upload_file
from tests.helpers_ai import AiHarness, ai_harness

API = "/api/v1"
WRITING = f"{API}/writing"
STAFF = f"{API}/staff/writing/prompts"
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 200
JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 200
WEBP = b"RIFF\x24\x00\x00\x00WEBPVP8 " + b"\x00" * 200
GIF = b"GIF89a" + b"\x00" * 200
SVG = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'

REVIEWER_NOTES = (
    "Look for a clear position in the first paragraph and one real example from campus life. "
    "The picture shows two young men repairing a bicycle beside a village road at dusk."
)
MODEL_ANSWER = "Technology helps students learn faster, but only when it is used with a plan."
ESSAY = (
    "Technology has changed how students learn in college. I thinks it are very helpful "
    "because we can watch lectures again. However many students waste time on phones. "
    "In my hostel we made a rule to keep phones away during study hours. "
    "Finally, technology is a good servant but a bad master."
)


def good_review(**changes: Any) -> dict[str, Any]:
    reply: dict[str, Any] = {
        "scores": {
            "content": {"score": 4, "comment": "You answer the question and give an example."},
            "structure": {"score": 3, "comment": "The ending is clear but the middle wanders."},
            "grammar": {"score": 2, "comment": "Watch subject and verb agreement."},
            "vocabulary": {"score": 3, "comment": "Simple and clear, with little variety."},
        },
        "strengths": ["A real example from hostel life.", "A memorable closing line."],
        "improvements": [
            {
                "quote": "I thinks it are very helpful",
                "problem": "The verb does not agree with the subject.",
                "better": "I think it is very helpful",
            },
            {
                "quote": "a sentence the student never wrote",
                "problem": "Invented.",
                "better": "Invented.",
            },
        ],
        "vocabulary": [
            {"ref": "W1", "why": "Use it to describe how phones pull attention away."},
            {"ref": "W99", "why": "This id is not in the word bank."},
        ],
        "summary": "A clear essay with a real example. Fix verb agreement next. A third sentence.",
    }
    reply.update(changes)
    return reply


def ppdt_review() -> dict[str, Any]:
    reply = good_review()
    reply["scores"]["perception"] = {"score": 4, "comment": "The characters fit the scene."}
    reply["scores"]["story_logic"] = {"score": 3, "comment": "Add what happens next."}
    reply["improvements"] = []
    return reply


def prompt_body(kind: str = "essay", **changes: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "kind": kind,
        "title": f"Technology in education ({kind})",
        "instructions": "Write about how technology changes the way students learn.",
        "min_words": 30,
        "max_words": 300,
        "level": "intermediate",
        "reviewer_notes": REVIEWER_NOTES,
        "model_answer": MODEL_ANSWER,
    }
    body.update(changes)
    return body


async def attach_picture(
    client: httpx.AsyncClient,
    storage: FakeStorage,
    staff: Actor,
    prompt_id: str,
    data: bytes = PNG,
    content_type: str = "image/png",
) -> httpx.Response:
    upload_id, done = await upload_file(
        client, storage, staff, data,
        purpose="prompt_image", filename="scene.png", content_type=content_type,
    )  # fmt: skip
    assert done.status_code == 200, done.text
    return await client.put(
        f"{STAFF}/{prompt_id}/picture", json={"upload_id": upload_id}, headers=staff.headers
    )


async def make_prompt(
    client: httpx.AsyncClient,
    staff: Actor,
    kind: str = "essay",
    *,
    publish: bool = True,
    storage: FakeStorage | None = None,
    **changes: Any,
) -> dict[str, Any]:
    """A prompt made the way staff make one: draft, picture (PPDT), then publish."""
    made = await client.post(STAFF, json=prompt_body(kind, **changes), headers=staff.headers)
    assert made.status_code == 201, made.text
    prompt = made.json()
    if kind == "ppdt" and storage is not None:
        attached = await attach_picture(client, storage, staff, prompt["id"])
        assert attached.status_code == 200, attached.text
    if publish:
        shown = await client.patch(
            f"{STAFF}/{prompt['id']}", json={"is_published": True}, headers=staff.headers
        )
        assert shown.status_code == 200, shown.text
        prompt = shown.json()
    return prompt


async def start(client: httpx.AsyncClient, student: Actor, prompt_id: str) -> dict[str, Any]:
    response = await client.post(f"{WRITING}/prompts/{prompt_id}/attempt", headers=student.headers)
    assert response.status_code == 200, response.text
    data: dict[str, Any] = response.json()
    return data


async def write_and_submit(
    client: httpx.AsyncClient, student: Actor, prompt_id: str, text: str = ESSAY
) -> str:
    attempt = (await start(client, student, prompt_id))["attempt"]["id"]
    done = await client.post(
        f"{WRITING}/attempts/{attempt}/submit", json={"body": text}, headers=student.headers
    )
    assert done.status_code == 200, done.text
    return str(attempt)


@dataclass
class Bench:
    """A scripted text model, a fake embedder, and a small indexed word bank."""

    ai: AiHarness
    embedder: FakeEmbedder
    db: asyncpg.Pool[Any]

    async def usage(self, actor: Actor, feature: str) -> int:
        count: int | None = await self.db.fetchval(
            "select calls from app.ai_feature_usage "
            "where user_id = $1 and feature = $2 and day = app.today()",
            actor.id,
            feature,
        )
        return count or 0

    async def log(self, feature: str) -> list[asyncpg.Record]:
        rows: list[asyncpg.Record] = await self.db.fetch(
            "select outcome, provider, model, prompt_version, chunk_ids, chunk_scores, "
            "input_tokens, output_tokens from app.ai_call_log where feature = $1 order by at",
            feature,
        )
        return rows


WIPE = (
    "delete from app.writing_reviews; delete from app.writing_attempts; "
    "delete from app.writing_prompts; delete from app.ai_index_jobs; delete from app.ai_chunks; "
    "delete from app.ai_index_state; delete from app.ai_feature_usage; "
    "delete from app.ai_daily_totals; delete from app.ai_call_log"
)


@asynccontextmanager
async def bench(
    app: FastAPI, db: asyncpg.Pool[Any], world: World, words: bool = True
) -> AsyncIterator[Bench]:
    await db.execute(WIPE)
    embedder = FakeEmbedder()
    had = getattr(app.state, EMBEDDER_ATTRIBUTE, None)
    setattr(app.state, EMBEDDER_ATTRIBUTE, embedder)
    if hasattr(app.state, "writing_autosave_limiter"):
        delattr(app.state, "writing_autosave_limiter")
    made: list[Any] = []
    if words:
        for word, meaning, example in (
            ("zzdistraction", "something that takes attention away from study or phones",
             "Phones are a distraction for students in the hostel."),
            ("zzharvest", "the crops gathered from a farm", "The harvest was good this year."),
        ):  # fmt: skip
            made.append(
                await db.fetchval(
                    "insert into app.words (word, part_of_speech, meaning, example, is_published) "
                    "values ($1, 'noun', $2, $3, true) returning id",
                    word,
                    meaning,
                    example,
                )
            )
        admin = await world.user("admin")
        await indexer.run_once(
            app.state.pool, embedder, None, actor=indexer.IndexActor(admin.id, admin.session_id)
        )
        embedder.document_calls.clear()
    try:
        async with ai_harness(app, db) as ai:
            yield Bench(ai=ai, embedder=embedder, db=db)
    finally:
        if had is None:
            delattr(app.state, EMBEDDER_ATTRIBUTE)
        else:
            setattr(app.state, EMBEDDER_ATTRIBUTE, had)
        await db.execute("delete from app.words where id = any($1::uuid[])", made)
        await db.execute(WIPE)
