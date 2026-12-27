"""Admin: the AI health panel, working the index now and retrying a failed item."""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Any

import asyncpg
import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI

from app.integrations.ai.base import AiUnavailable
from app.integrations.ai.embeddings import FakeEmbedder
from app.integrations.ai.registry import EMBEDDER_ATTRIBUTE
from tests.conftest import World
from tests.helpers_ai import ai_harness

API = "/api/v1/admin/ai"


@pytest_asyncio.fixture(autouse=True)
async def clean(app: FastAPI, admin_db: asyncpg.Pool[Any]) -> AsyncIterator[FakeEmbedder]:
    wipe = (
        "delete from app.ai_index_jobs; delete from app.ai_chunks; delete from app.ai_index_state;"
        "delete from app.ai_daily_totals; delete from app.ai_feature_usage;"
        "delete from app.ai_call_log"
    )
    await admin_db.execute(wipe)
    fake = FakeEmbedder()
    setattr(app.state, EMBEDDER_ATTRIBUTE, fake)
    yield fake
    delattr(app.state, EMBEDDER_ATTRIBUTE)
    await admin_db.execute("update app.settings set value = 5 where key = 'ai_index_max_attempts'")
    await admin_db.execute(wipe)


async def add_word(db: asyncpg.Pool[Any], word: str) -> Any:
    return await db.fetchval(
        "insert into app.words (word, part_of_speech, meaning, example, is_published) "
        "values ($1, 'noun', 'a private meaning', 'A private example.', true) returning id",
        word,
    )


async def test_admin_sees_health_works_the_queue_and_retries_a_failure(
    client: httpx.AsyncClient,
    app: FastAPI,
    world: World,
    admin_db: asyncpg.Pool[Any],
    clean: FakeEmbedder,
) -> None:
    admin = await world.user("admin")
    await admin_db.execute("update app.settings set value = 1 where key = 'ai_index_max_attempts'")
    word = await add_word(admin_db, "zzhealth")

    async with ai_harness(app, admin_db):
        health = (await client.get(f"{API}/health", headers=admin.headers)).json()
    assert health["text_configured"] is True and health["text_providers"] == ["fake"]
    assert health["embedding_provider"] == "fake" and health["worker_configured"] is False
    assert health["embedding"] is None
    assert health["queue"] == {
        "pending": 1, "running": 0, "failed": 0,
        "oldest_pending_at": health["queue"]["oldest_pending_at"],
    }  # fmt: skip
    assert [u["feature"] for u in health["usage"]] == ["writing_review", "gd_review", "embedding"]

    clean.fail_with = AiUnavailable("network")
    ran = await client.post(f"{API}/index/run", json={"limit": 5}, headers=admin.headers)
    assert ran.status_code == 200, ran.text
    assert ran.json() == {
        "claimed": 1, "done": 0, "removed": 0, "retried": 0, "failed": 1, "embedded": 0,
        "embeddings_on": True,
    }  # fmt: skip
    health = (await client.get(f"{API}/health", headers=admin.headers)).json()
    (failed,) = health["failed_jobs"]
    assert (failed["source_type"], failed["source_id"], failed["last_error"]) == (
        "word", str(word), "network",
    )  # fmt: skip
    assert health["text_configured"] is False
    assert "private" not in str(health) and "zzhealth" not in str(health)

    clean.fail_with = None
    retried = await client.post(f"{API}/index-jobs/{failed['id']}/retry", headers=admin.headers)
    assert retried.status_code == 204
    again = await client.post(f"{API}/index-jobs/{failed['id']}/retry", headers=admin.headers)
    assert again.status_code == 404
    ran = await client.post(f"{API}/index/run", headers=admin.headers)
    assert (ran.json()["done"], ran.json()["embedded"]) == (1, 1)
    health = (await client.get(f"{API}/health", headers=admin.headers)).json()
    assert health["chunks"] == {"total": 1, "with_vector": 1, "sources": 1}
    assert health["embedding"]["active_model"] == "fake-embedding"
    assert health["embedding"]["moving"] is False
    assert {u["feature"]: u["used"] for u in health["usage"]}["embedding"] == 1

    actions = await admin_db.fetch(
        "select action from app.audit_log where actor_id = $1 order by at", admin.id
    )
    assert [a["action"] for a in actions] == [
        "ai_index.run_requested", "ai_index.job_retried", "ai_index.run_requested",
    ]  # fmt: skip

    bad = await client.post(f"{API}/index/run", json={"limit": 500}, headers=admin.headers)
    assert bad.status_code == 422
    extra = await client.post(f"{API}/index/run", json={"all": True}, headers=admin.headers)
    assert extra.status_code == 422


@pytest.mark.parametrize("role", ["student", "trainer", None])
async def test_ai_health_is_for_admins_only(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any], role: str | None
) -> None:
    await add_word(admin_db, f"zzguard{role}")
    job = await admin_db.fetchval("select id from app.ai_index_jobs limit 1")
    if role is None:
        headers: dict[str, str] = {}
    elif role == "student":
        headers = (await world.student()).headers
    else:
        headers = (await world.user(role)).headers
    expected = 401 if role is None else 403
    assert (await client.get(f"{API}/health", headers=headers)).status_code == expected
    assert (await client.post(f"{API}/index/run", headers=headers)).status_code == expected
    assert (
        await client.post(f"{API}/index-jobs/{job}/retry", headers=headers)
    ).status_code == expected
    assert await admin_db.fetchval("select count(*) from app.ai_chunks") == 0
