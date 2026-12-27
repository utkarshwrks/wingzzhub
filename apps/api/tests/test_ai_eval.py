"""The labelled evaluation set, run with the stand-in providers: fails if retrieval gets worse."""

from __future__ import annotations

from typing import Any

import asyncpg

from app.integrations.ai.embeddings import FakeEmbedder
from scripts import eval_ai

# What the stand-in embedder reaches on this set today. A change that lowers
# either number has made search or the reply checks worse: fix it, do not
# lower the bar.
MIN_RECALL = 0.9
MIN_VALID = 1.0


async def test_the_fixture_is_labelled_and_has_no_personal_details() -> None:
    fixture = eval_ai.load_fixture()
    ids = [d["id"] for d in fixture["documents"]]
    assert len(ids) == len(set(ids)) >= 12 and len(fixture["queries"]) >= 15
    assert all(q["expect"] in ids for q in fixture["queries"])
    assert {d["source_type"] for d in fixture["documents"]} == {"gd_topic", "word", "case_study"}
    assert {s["kind"] for s in fixture["writing"]} == {"essay", "story", "ppdt"}
    assert all(g["doc"] in ids for g in fixture["gd"])
    text = str(fixture)
    assert "@" not in text and "http" not in text


async def test_retrieval_recall_and_valid_replies_do_not_get_worse(
    admin_db: asyncpg.Pool[Any],
) -> None:
    before = await admin_db.fetchval("select count(*) from app.ai_chunks")
    async with admin_db.acquire() as conn:
        report = await eval_ai.evaluate(conn, FakeEmbedder(), eval_ai.fake_chain())
    assert report.recall >= MIN_RECALL, report.missed
    assert report.replies == 6 and report.valid_share >= MIN_VALID, report.invalid
    # Nothing is left behind.
    assert await admin_db.fetchval("select count(*) from app.ai_chunks") == before


async def test_search_by_words_alone_still_finds_most_of_the_set(
    admin_db: asyncpg.Pool[Any],
) -> None:
    """The fallback when the embedding provider is down: no vector, words only."""

    class Down(FakeEmbedder):
        async def embed_query(self, text: str) -> list[float]:  # type: ignore[override]
            return []

    fixture = eval_ai.load_fixture()
    async with admin_db.acquire() as conn:
        queries, found, missed = await eval_ai.retrieval(conn, Down(), fixture, 0.3)
    assert found / queries >= 0.6, missed
