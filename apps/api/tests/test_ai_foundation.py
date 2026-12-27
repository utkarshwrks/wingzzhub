"""The AI foundation: the index queue and its worker, search, allowances and the call log.

No test here calls a real provider: embeddings come from `FakeEmbedder`, or
from `GeminiEmbedder` talking to an in-memory transport.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any

import asyncpg
import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI

from app.core import indexer
from app.core.chunking import MAX_WORDS, chunk_document, split_text
from app.integrations.ai.base import AiBadOutput, AiRateLimited, AiUnavailable, Budget
from app.integrations.ai.embeddings import Document, FakeEmbedder, GeminiEmbedder, unit
from tests.conftest import AsApi, World

KEY = "indexer-key-" + "k" * 32
SEARCH = (
    "select source_type, source_id, visibility, title, similarity, text_rank, score "
    "from app.search_chunks($1, $2::real[], $3, $4, $5::text[], $6, $7)"
)


def code(exc: pytest.ExceptionInfo[BaseException]) -> str:
    return str(getattr(exc.value, "sqlstate", ""))


@pytest_asyncio.fixture(autouse=True)
async def clean(admin_db: asyncpg.Pool[Any]) -> AsyncIterator[None]:
    """Each test starts with an empty index and a registered worker key."""

    async def wipe() -> None:
        await admin_db.execute(
            "delete from app.ai_index_jobs; delete from app.ai_chunks; "
            "delete from app.ai_index_state; delete from app.ai_feature_usage; "
            "delete from app.ai_daily_totals; delete from app.ai_call_log; "
            "delete from app.service_keys where name = 'indexer'"
        )

    await wipe()
    before = dict(await admin_db.fetch("select key, value from app.settings where key like 'ai_%'"))
    await admin_db.execute(
        "insert into app.service_keys (name, key_hash) "
        "values ('indexer', encode(sha256(convert_to($1, 'UTF8')), 'hex'))",
        KEY,
    )
    yield
    for key, value in before.items():
        await admin_db.execute("update app.settings set value = $2 where key = $1", key, value)
    await wipe()


async def add_word(
    db: asyncpg.Pool[Any], word: str, meaning: str, example: str, published: bool = True
) -> Any:
    return await db.fetchval(
        "insert into app.words (word, part_of_speech, meaning, example, is_published) "
        "values ($1, 'noun', $2, $3, $4) returning id",
        word,
        meaning,
        example,
        published,
    )


async def add_topic(db: asyncpg.Pool[Any], title: str, background: str, facts: str) -> Any:
    topic = await db.fetchval(
        "insert into app.gd_topics (title, background, category, is_published) "
        "values ($1, $2, 'Economy', true) returning id",
        title,
        background,
    )
    await db.execute(
        "insert into app.gd_topic_notes (topic_id, arguments_for, arguments_against, facts) "
        "values ($1, 'It creates jobs.', 'It costs a lot.', $2)",
        topic,
        facts,
    )
    return topic


async def jobs(db: asyncpg.Pool[Any]) -> list[asyncpg.Record]:
    return list(
        await db.fetch(
            "select source_type, source_id, status, attempts, last_error, next_attempt_at "
            "from app.ai_index_jobs order by created_at"
        )
    )


async def chunks(db: asyncpg.Pool[Any], source: Any = None) -> list[asyncpg.Record]:
    return list(
        await db.fetch(
            "select source_type, source_id, chunk_no, visibility, title, body, "
            "embedding is not null as has_vector, embedding_model, embedding_version, "
            "pending_embedding is not null as has_pending "
            "from app.ai_chunks where $1::uuid is null or source_id = $1 "
            "order by source_type, source_id, chunk_no",
            source,
        )
    )


@pytest.fixture
def pool(app: FastAPI) -> Any:
    return app.state.pool


# --- chunking ---------------------------------------------------------------------


def test_short_text_is_one_chunk_and_long_text_is_cut_at_boundaries_with_overlap() -> None:
    assert split_text("") == []
    assert split_text("One short note.\n\nAnother line.") == ["One short note.\n\nAnother line."]

    paragraphs = [
        " ".join(f"Sentence {p}-{s} has exactly seven words here." for s in range(12))
        for p in range(8)
    ]
    pieces = split_text("\n\n".join(paragraphs))
    assert len(pieces) > 1
    assert all(len(piece.split()) <= MAX_WORDS + 60 for piece in pieces)
    assert all(len(piece.split()) >= 200 for piece in pieces[:-1])
    # Each piece ends at a sentence end and no sentence is lost.
    assert all(piece.rstrip().endswith(".") for piece in pieces)
    joined = " ".join(pieces)
    for p in range(8):
        for s in range(12):
            assert f"Sentence {p}-{s} " in joined

    # One paragraph with no boundary at all is still cut.
    wall = " ".join(["word"] * 1500)
    assert all(len(piece.split()) <= MAX_WORDS for piece in split_text(wall))


def test_long_paragraphs_overlap_by_a_sentence() -> None:
    sentences = [f"Fact number {n} is about topic {n} and nothing else at all." for n in range(90)]
    pieces = split_text(" ".join(sentences))
    assert len(pieces) >= 3
    first_of_second = pieces[1].split(".")[0]
    assert first_of_second in pieces[0]


def test_chunks_carry_their_title_and_the_hash_follows_the_text() -> None:
    made = chunk_document(
        [
            {"visibility": "students", "title": "  Gig   economy ", "text": "Short background."},
            {"visibility": "staff", "title": "Gig economy", "text": "Trainer notes."},
            {"visibility": "staff", "title": "Gig economy", "text": "   "},
        ]
    )
    assert [(c.chunk_no, c.visibility, c.title) for c in made] == [
        (0, "students", "Gig economy"),
        (1, "staff", "Gig economy"),
    ]
    same = chunk_document(
        [{"visibility": "staff", "title": "Gig economy", "text": "Trainer notes."}]
    )
    assert same[0].content_hash == made[1].content_hash != made[0].content_hash


# --- embedding providers ------------------------------------------------------------


async def test_fake_embedder_is_deterministic_unit_length_and_groups_like_text() -> None:
    fake = FakeEmbedder()
    a = await fake.embed_query("inflation raises prices for households")
    b = await fake.embed_query("inflation raises prices for households")
    near = await fake.embed_query("households face rising prices from inflation")
    far = await fake.embed_query("cricket team wins the final match")
    assert a == b and len(a) == 768
    assert abs(sum(v * v for v in a) - 1) < 1e-9

    def cosine(x: list[float], y: list[float]) -> float:
        return sum(p * q for p, q in zip(x, y, strict=True))

    assert cosine(a, near) > 0.5 > cosine(a, far)
    with pytest.raises(AiBadOutput):
        unit([0.0, 0.0])


async def test_gemini_embedder_sends_only_text_and_task_and_returns_unit_vectors() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        body = json.loads(request.content)
        if request.url.path.endswith(":batchEmbedContents"):
            return httpx.Response(
                200,
                json={"embeddings": [{"values": [3.0] + [0.0] * 767} for _ in body["requests"]]},
            )
        return httpx.Response(200, json={"embedding": {"values": [0.0, 4.0] + [0.0] * 766}})

    embedder = GeminiEmbedder(
        "secret-key",
        "gemini-embedding-001",
        Budget(requests_per_minute=100, requests_per_day=1000),
        transport=httpx.MockTransport(handler),
    )
    vectors = await embedder.embed_documents([Document("Gig economy", "Short background.")])
    query = await embedder.embed_query("what is the gig economy")
    await embedder.aclose()

    assert vectors[0][0] == 1.0 and query[1] == 1.0
    batch, single = (json.loads(r.content) for r in seen)
    assert batch == {
        "requests": [
            {
                "model": "models/gemini-embedding-001",
                "content": {"parts": [{"text": "Short background."}]},
                "taskType": "RETRIEVAL_DOCUMENT",
                "title": "Gig economy",
                "outputDimensionality": 768,
            }
        ]
    }
    assert single == {
        "model": "models/gemini-embedding-001",
        "content": {"parts": [{"text": "what is the gig economy"}]},
        "taskType": "RETRIEVAL_QUERY",
        "outputDimensionality": 768,
    }
    for request in seen:
        assert request.headers["x-goog-api-key"] == "secret-key"
        assert "secret-key" not in str(request.url)


async def test_newer_gemini_models_get_the_task_written_into_the_text() -> None:
    embedder = GeminiEmbedder(
        "k", "gemini-embedding-2", Budget(requests_per_minute=10, requests_per_day=10)
    )
    document = embedder.document_request(Document("Title", "Body"))
    query = embedder.query_request("find this")
    await embedder.aclose()
    assert document["content"] == {"parts": [{"text": "title: Title | text: Body"}]}
    assert query["content"] == {"parts": [{"text": "task: search result | query: find this"}]}
    assert "taskType" not in document and "taskType" not in query


@pytest.mark.parametrize(
    ("status", "body", "error"),
    [
        (429, {}, AiRateLimited),
        (500, {}, AiUnavailable),
        (403, {}, AiUnavailable),
        (200, {"embedding": {"values": [1.0, 2.0]}}, AiBadOutput),
        (200, {"embedding": {"values": [0.0] * 768}}, AiBadOutput),
        (200, {"nothing": True}, AiBadOutput),
    ],
)
async def test_gemini_embedder_failures_become_our_errors(
    status: int, body: dict[str, Any], error: type[Exception]
) -> None:
    embedder = GeminiEmbedder(
        "k",
        "gemini-embedding-001",
        Budget(requests_per_minute=10, requests_per_day=10),
        transport=httpx.MockTransport(lambda _: httpx.Response(status, json=body)),
    )
    with pytest.raises(error):
        await embedder.embed_query("text")
    if status == 429:
        # The provider asked us to wait: the next call is not even sent.
        with pytest.raises(AiRateLimited):
            await embedder.embed_query("text")
    await embedder.aclose()


# --- the queue ---------------------------------------------------------------------


async def test_publishing_queues_once_and_unpublishing_removes_chunks_at_once(
    admin_db: asyncpg.Pool[Any], pool: Any
) -> None:
    draft = await add_word(admin_db, "zzdraft", "not out yet", "A draft.", published=False)
    assert await jobs(admin_db) == []

    word = await add_word(admin_db, "zzcandid", "honest and direct", "She gave a candid answer.")
    await admin_db.execute("update app.words set meaning = 'frank and honest' where id = $1", word)
    queued = await jobs(admin_db)
    assert [(j["source_type"], j["source_id"], j["status"]) for j in queued] == [
        ("word", word, "pending")
    ]

    report = await indexer.run_once(pool, FakeEmbedder(), KEY)
    assert (report.claimed, report.done, report.embedded) == (1, 1, 1)
    (chunk,) = await chunks(admin_db, word)
    assert chunk["visibility"] == "students" and chunk["title"] == "zzcandid"
    assert "frank and honest" in chunk["body"] and chunk["has_vector"]
    assert (chunk["embedding_model"], chunk["embedding_version"]) == ("fake-embedding", 1)

    await admin_db.execute("update app.words set is_published = false where id = $1", word)
    assert await chunks(admin_db, word) == []

    await admin_db.execute("update app.words set is_published = true where id = $1", word)
    await indexer.run_once(pool, FakeEmbedder(), KEY)
    assert len(await chunks(admin_db, word)) == 1
    await admin_db.execute("delete from app.words where id in ($1, $2)", word, draft)
    assert await chunks(admin_db, word) == []
    assert [j for j in await jobs(admin_db) if j["status"] == "pending"] == []


async def test_gd_topic_makes_a_student_chunk_and_a_staff_chunk_and_notes_edits_requeue(
    admin_db: asyncpg.Pool[Any], pool: Any
) -> None:
    topic = await add_topic(admin_db, "ZZ Gig economy", "Short-term work.", "Many riders.")
    await indexer.run_once(pool, FakeEmbedder(), KEY)
    found = await chunks(admin_db, topic)
    assert [(c["chunk_no"], c["visibility"]) for c in found] == [(0, "students"), (1, "staff")]
    assert "Many riders." in found[1]["body"] and "It creates jobs." in found[1]["body"]
    assert "Many riders." not in found[0]["body"]

    await admin_db.execute(
        "update app.gd_topic_notes set facts = 'New figure.' where topic_id = $1", topic
    )
    fake = FakeEmbedder()
    await indexer.run_once(pool, fake, KEY)
    found = await chunks(admin_db, topic)
    assert "New figure." in found[1]["body"] and all(c["has_vector"] for c in found)
    # Only the changed chunk was sent to the provider.
    assert [[d.text for d in call] for call in fake.document_calls] == [[found[1]["body"]]]

    await admin_db.execute("delete from app.gd_topics where id = $1", topic)
    await indexer.run_once(pool, fake, KEY)
    assert await chunks(admin_db, topic) == []


async def test_the_same_text_is_never_embedded_twice(
    admin_db: asyncpg.Pool[Any], pool: Any
) -> None:
    word = await add_word(admin_db, "zzlucid", "clear", "A lucid talk.")
    fake = FakeEmbedder()
    await indexer.run_once(pool, fake, KEY)
    assert len(fake.document_calls) == 1

    # An edit that does not change the indexed text asks for nothing.
    await admin_db.execute("update app.words set level = 'advanced' where id = $1", word)
    report = await indexer.run_once(pool, fake, KEY)
    assert (report.done, report.embedded, len(fake.document_calls)) == (1, 0, 1)

    # Two sources with the same title and text share one vector.
    first = await add_topic(admin_db, "ZZ Same title", "Same background.", "")
    second = await add_topic(admin_db, "ZZ Same title", "Same background.", "")
    await indexer.run_once(pool, fake, KEY, limit=1)
    await indexer.run_once(pool, fake, KEY, limit=1)
    sent = [d.text for call in fake.document_calls[1:] for d in call]
    assert sent.count("Economy\n\nSame background.") == 1
    assert all(c["has_vector"] for c in await chunks(admin_db, first))
    assert all(c["has_vector"] for c in await chunks(admin_db, second))


async def test_personal_details_in_staff_text_are_removed_before_storing_or_sending(
    admin_db: asyncpg.Pool[Any], pool: Any
) -> None:
    topic = await add_topic(
        admin_db,
        "ZZ Contact",
        "Background.",
        "Ask at trainer@example.com or 98765 43210, see https://example.com/notes",
    )
    fake = FakeEmbedder()
    await indexer.run_once(pool, fake, KEY)
    stored = " ".join(c["body"] for c in await chunks(admin_db, topic))
    sent = " ".join(d.text for call in fake.document_calls for d in call)
    for text in (stored, sent):
        assert "trainer@example.com" not in text
        assert "43210" not in text and "example.com/notes" not in text


async def test_with_embeddings_off_text_is_stored_and_vectors_come_when_switched_on(
    admin_db: asyncpg.Pool[Any], pool: Any, world: World, as_api: AsApi
) -> None:
    word = await add_word(admin_db, "zzterse", "using few words", "A terse reply.")
    report = await indexer.run_once(pool, None, KEY)
    assert (report.done, report.embedded) == (1, 0)
    (chunk,) = await chunks(admin_db, word)
    assert not chunk["has_vector"]

    admin = await world.user("admin")
    found = await as_api.run(admin, SEARCH, "terse reply", None, None, None, ["word"], 5, 0.0)
    assert [r["source_id"] for r in found] == [word]
    assert found[0]["similarity"] is None and found[0]["text_rank"] > 0

    fake = FakeEmbedder()
    await indexer.run_once(pool, fake, KEY)  # queues what has no vector
    await indexer.run_once(pool, fake, KEY)
    (chunk,) = await chunks(admin_db, word)
    assert chunk["has_vector"]


async def test_a_failing_provider_is_retried_with_backoff_then_failed_and_an_admin_can_retry(
    admin_db: asyncpg.Pool[Any], pool: Any, world: World, as_api: AsApi
) -> None:
    await admin_db.execute("update app.settings set value = 2 where key = 'ai_index_max_attempts'")
    word = await add_word(admin_db, "zzbrisk", "quick", "A brisk walk.")
    broken = FakeEmbedder()
    broken.fail_with = AiUnavailable("timeout")

    report = await indexer.run_once(pool, broken, KEY)
    (job,) = await jobs(admin_db)
    assert (report.retried, job["status"], job["attempts"], job["last_error"]) == (
        1, "pending", 1, "timeout",
    )  # fmt: skip
    # The text is searchable by words meanwhile.
    assert [c["has_vector"] for c in await chunks(admin_db, word)] == [False]
    # Not due yet: nothing is claimed.
    assert (await indexer.run_once(pool, broken, KEY)).claimed == 0

    await admin_db.execute("update app.ai_index_jobs set next_attempt_at = now()")
    report = await indexer.run_once(pool, broken, KEY)
    (job,) = await jobs(admin_db)
    assert (report.failed, job["status"], job["attempts"]) == (1, "failed", 2)

    student = await world.student()
    job_id = await admin_db.fetchval("select id from app.ai_index_jobs")
    with pytest.raises(asyncpg.PostgresError) as denied:
        await as_api.run(student, "select app.retry_index_job($1)", job_id)
    assert code(denied) == "42501"
    await as_api.run(await world.user("admin"), "select app.retry_index_job($1)", job_id)
    (job,) = await jobs(admin_db)
    assert (job["status"], job["attempts"], job["last_error"]) == ("pending", 0, None)

    report = await indexer.run_once(pool, FakeEmbedder(), KEY)
    assert report.done == 1 and [c["has_vector"] for c in await chunks(admin_db, word)] == [True]


async def test_a_busy_provider_or_a_used_up_allowance_does_not_use_up_a_try(
    admin_db: asyncpg.Pool[Any], pool: Any
) -> None:
    await add_word(admin_db, "zzstout", "strong", "A stout rope.")
    busy = FakeEmbedder()
    busy.fail_with = AiRateLimited(120)
    await indexer.run_once(pool, busy, KEY)
    (job,) = await jobs(admin_db)
    assert (job["status"], job["attempts"], job["last_error"]) == ("pending", 0, "rate_limited")

    await admin_db.execute("update app.ai_index_jobs set next_attempt_at = now()")
    await admin_db.execute(
        "update app.settings set value = 0 where key = 'ai_cap_embedding_academy'"
    )
    fake = FakeEmbedder()
    await indexer.run_once(pool, fake, KEY)
    (job,) = await jobs(admin_db)
    assert (job["status"], job["attempts"], job["last_error"]) == (
        "pending", 0, "embedding_cap_reached",
    )  # fmt: skip
    assert fake.document_calls == []

    await admin_db.execute(
        "update app.settings set value = 5 where key = 'ai_cap_embedding_academy'"
    )
    await admin_db.execute("update app.ai_index_jobs set next_attempt_at = now()")
    await indexer.run_once(pool, fake, KEY)
    assert (
        await admin_db.fetchval("select calls from app.ai_daily_totals where feature = 'embedding'")
        == 1
    )


async def test_a_job_left_running_by_a_dead_worker_is_offered_again(
    admin_db: asyncpg.Pool[Any], pool: Any
) -> None:
    word = await add_word(admin_db, "zzglib", "smooth but shallow", "A glib answer.")
    await admin_db.execute(
        "update app.ai_index_jobs set status = 'running', attempts = 1, "
        "claimed_at = now() - interval '11 minutes'"
    )
    report = await indexer.run_once(pool, FakeEmbedder(), KEY)
    assert report.done == 1 and len(await chunks(admin_db, word)) == 1


async def test_changing_the_model_reembeds_in_the_background_while_old_vectors_serve(
    admin_db: asyncpg.Pool[Any], pool: Any, world: World, as_api: AsApi
) -> None:
    one = await add_word(admin_db, "zzfrugal", "careful with money", "A frugal household budget.")
    two = await add_word(admin_db, "zzlavish", "rich and costly", "A lavish wedding feast.")
    old = FakeEmbedder()
    await indexer.run_once(pool, old, KEY)
    admin = await world.user("admin")
    query = "household budget money"

    async def search(embedder: FakeEmbedder) -> list[asyncpg.Record]:
        return await as_api.run(
            admin, SEARCH, query, await embedder.embed_query(query),
            embedder.model, embedder.version, ["word"], 5, 0.2,
        )  # fmt: skip

    new = FakeEmbedder(version=2)
    await indexer.run_once(pool, new, KEY, limit=1)  # one of two re-embedded
    state = await admin_db.fetchrow("select * from app.ai_index_state")
    assert (state["active_version"], state["target_version"]) == (1, 2)
    rows = await chunks(admin_db)
    assert all(c["embedding_version"] == 1 and c["has_vector"] for c in rows)
    assert sorted(c["has_pending"] for c in rows) == [False, True]
    # Searches still use the old vectors; a query from the new model falls back to words.
    assert (await search(old))[0]["source_id"] == one
    assert (await search(old))[0]["similarity"] is not None
    mid = await search(new)
    assert mid[0]["source_id"] == one and mid[0]["similarity"] is None

    await indexer.run_once(pool, new, KEY)
    state = await admin_db.fetchrow("select * from app.ai_index_state")
    assert (state["active_version"], state["target_version"]) == (2, 2)
    rows = await chunks(admin_db)
    assert all(c["embedding_version"] == 2 and not c["has_pending"] for c in rows)
    assert (await search(new))[0]["similarity"] is not None
    assert two in {c["source_id"] for c in rows}


# --- who may do what -----------------------------------------------------------------


async def test_the_queue_is_for_the_worker_with_its_key_or_an_admin(
    admin_db: asyncpg.Pool[Any], pool: Any, world: World, as_api: AsApi
) -> None:
    await add_word(admin_db, "zzwary", "careful", "A wary glance.")
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await indexer.run_once(pool, FakeEmbedder(), KEY + "-wrong")
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await indexer.run_once(pool, FakeEmbedder(), None)

    student = await world.student()
    trainer = await world.user("trainer")
    job = await admin_db.fetchval("select id from app.ai_index_jobs")
    calls: list[tuple[str, tuple[Any, ...]]] = [
        ("select * from app.claim_index_jobs(5)", ()),
        ("select app.set_embedding_target('m', 1)", ()),
        ("select * from app.plan_index_job($1, '[]'::jsonb)", (job,)),
        ("select app.store_chunk_vectors($1, 'active', 'm', 1, '[]'::jsonb)", (job,)),
        ("select app.finish_index_job($1)", (job,)),
        ("select app.fail_index_job($1, 'x')", (job,)),
        ("select app.claim_worker_embedding(1)", ()),
        ("select app.release_worker_embedding(1)", ()),
        ("select app.ai_health()", ()),
    ]
    for actor in (student, trainer, None):
        for query, args in calls:
            with pytest.raises(asyncpg.PostgresError) as denied:
                await as_api.run(actor, query, *args)
            assert code(denied) == "42501", query
    assert (await jobs(admin_db))[0]["status"] == "pending"

    # An admin can work the queue by hand.
    admin = await world.user("admin")
    report = await indexer.run_once(
        pool, FakeEmbedder(), None, actor=indexer.IndexActor(admin.id, admin.session_id)
    )
    assert report.done == 1


async def test_internal_functions_cannot_be_called_by_the_api_role(
    world: World, as_api: AsApi
) -> None:
    admin = await world.user("admin")
    for query in (
        "select * from app.search_chunks_core('x', null, null, null, array['word'], "
        "array['staff'], null, null, 5, 0)",
        "select app.queue_index('word', gen_random_uuid())",
        "select app.ai_source_document('word', gen_random_uuid())",
        "select app.ai_try_switch_embeddings()",
    ):
        with pytest.raises(asyncpg.PostgresError) as denied:
            await as_api.run(admin, query)
        assert code(denied) == "42501", query


async def test_stored_vectors_must_be_768_unit_length_numbers_for_the_jobs_own_chunks(
    admin_db: asyncpg.Pool[Any], world: World, as_api: AsApi
) -> None:
    await add_word(admin_db, "zzmeek", "quiet and gentle", "A meek reply.")
    other = await add_word(admin_db, "zzbold", "brave", "A bold move.")
    admin = await world.user("admin")
    good = [1.0] + [0.0] * 767

    async def attempt(items: list[dict[str, Any]], model: str = "m") -> None:
        conn = await asyncpg.connect(as_api._dsn)
        try:
            async with conn.transaction():
                await conn.execute(
                    "select set_config('app.user_id', $1, true), "
                    "set_config('app.session_id', $2, true)",
                    str(admin.id),
                    str(admin.session_id),
                )
                await conn.execute("select app.set_embedding_target('m', 1)")
                job = (await conn.fetch("select * from app.claim_index_jobs(1)"))[0]
                body = json.dumps(
                    [{"chunk_no": 0, "visibility": "students", "title": "t", "body": "b",
                      "hash": "a" * 64}]
                )  # fmt: skip
                wanted = await conn.fetch(
                    "select * from app.plan_index_job($1, $2::jsonb)", job["id"], body
                )
                filled = [
                    {**item, "chunk_id": item.get("chunk_id") or str(wanted[0]["chunk_id"])}
                    for item in items
                ]
                await conn.execute(
                    "select app.store_chunk_vectors($1, 'active', $2, 1, $3::jsonb)",
                    job["id"], model, json.dumps(filled),
                )  # fmt: skip
        finally:
            await conn.close()

    foreign = await admin_db.fetchval(
        "insert into app.ai_chunks (source_type, source_id, chunk_no, visibility, body, "
        "content_hash) values ('word', $1, 7, 'students', 'x', repeat('b', 64)) returning id",
        other,
    )
    for items, model in (
        ([{"embedding": [1.0, 0.0]}], "m"),
        ([{"embedding": [2.0] + [0.0] * 767}], "m"),
        ([{"embedding": "not numbers"}], "m"),
        ([{"embedding": good, "chunk_id": str(foreign)}], "m"),
        ([{"embedding": good}], "another-model"),
    ):
        with pytest.raises(asyncpg.PostgresError) as refused:
            await attempt(items, model)
        assert code(refused) == "22023"
    await attempt([{"embedding": good}])


# --- search --------------------------------------------------------------------------


async def test_hybrid_search_filters_first_and_ranks_by_meaning_and_words(
    admin_db: asyncpg.Pool[Any], pool: Any, world: World, as_api: AsApi
) -> None:
    gig = await add_topic(
        admin_db, "ZZ Gig economy", "Riders and drivers work per task.", "Platform work grew."
    )
    farm = await add_topic(
        admin_db, "ZZ Farm loans", "Crop loans for farmers.", "Waivers cost the budget."
    )
    word = await add_word(admin_db, "zzgig", "a single job", "A gig for riders and drivers.")
    fake = FakeEmbedder()
    await indexer.run_once(pool, fake, KEY)
    admin = await world.user("admin")
    query = "riders and drivers paid per task on a platform"
    vector = await fake.embed_query(query)

    both = await as_api.run(admin, SEARCH, query, vector, fake.model, 1, ["gd_topic"], 5, 0.1)
    assert both[0]["source_id"] == gig and farm not in {r["source_id"] for r in both}
    assert {r["source_type"] for r in both} == {"gd_topic"}
    assert both[0]["similarity"] > 0.1 and both[0]["text_rank"] > 0
    assert [r["score"] for r in both] == sorted((r["score"] for r in both), reverse=True)
    assert {r["visibility"] for r in both} == {"students", "staff"}

    words = await as_api.run(admin, SEARCH, query, vector, fake.model, 1, ["word"], 5, 0.1)
    assert [r["source_id"] for r in words] == [word]

    # A minimum similarity nothing reaches leaves only what the words matched.
    strict = await as_api.run(admin, SEARCH, query, vector, fake.model, 1, ["gd_topic"], 5, 0.99)
    assert strict and all(r["similarity"] is None for r in strict)
    # No words in common and no vector: nothing.
    none = await as_api.run(admin, SEARCH, "zzzz qqqq", None, None, None, ["gd_topic"], 5, 0.0)
    assert none == []
    # The limit is honoured.
    one = await as_api.run(
        admin, SEARCH, query, vector, fake.model, 1, ["gd_topic", "word"], 1, 0.0
    )
    assert len(one) == 1


async def test_filtered_vector_search_still_fills_its_limit_among_many_other_rows(
    admin_db: asyncpg.Pool[Any], pool: Any, world: World, as_api: AsApi
) -> None:
    fake = FakeEmbedder()
    for n in range(60):
        await add_word(
            admin_db, f"zzriver{n}", "a stream of water", f"The river {n} floods the valley."
        )
    topic = await add_topic(admin_db, "ZZ River floods", "The river floods the valley.", "")
    for _ in range(8):
        await indexer.run_once(pool, fake, KEY)
    admin = await world.user("admin")
    query = "the river floods the valley"
    # Words only on the vector side: the 60 nearer word rows are filtered out first.
    found = await as_api.run(
        admin,
        "select source_id, similarity from app.search_chunks($1, $2::real[], $3, 1, $4::text[], 3, 0.1)",
        "qqqq",
        await fake.embed_query(query),
        fake.model,
        ["gd_topic"],
    )
    assert {r["source_id"] for r in found} == {topic} and found[0]["similarity"] > 0.1


async def test_students_cannot_search_or_read_staff_chunks_and_own_chunks_are_private(
    admin_db: asyncpg.Pool[Any], pool: Any, world: World, as_api: AsApi
) -> None:
    topic = await add_topic(admin_db, "ZZ Private notes", "Background.", "Trainer only fact.")
    await indexer.run_once(pool, FakeEmbedder(), KEY)
    student, other = await world.student(), await world.student()
    with pytest.raises(asyncpg.PostgresError) as denied:
        await as_api.run(student, SEARCH, "fact", None, None, None, ["gd_topic"], 5, 0.0)
    assert code(denied) == "42501"
    assert await as_api.run(student, "select id from app.ai_chunks") == []
    assert await as_api.run(None, "select id from app.ai_chunks") == []

    await admin_db.execute(
        "insert into app.ai_chunks (source_type, source_id, chunk_no, visibility, owner_id, "
        "body, content_hash) values ('gd_topic', gen_random_uuid(), 0, 'owner', $1, 'mine', "
        "repeat('c', 64))",
        student.id,
    )
    assert [r["body"] for r in await as_api.run(student, "select body from app.ai_chunks")] == [
        "mine"
    ]
    assert await as_api.run(other, "select body from app.ai_chunks") == []
    # Staff see academy content, never a student's own chunks.
    trainer = await world.user("trainer")
    seen = await as_api.run(trainer, "select visibility, source_id from app.ai_chunks")
    assert {r["visibility"] for r in seen} == {"students", "staff"}
    assert {r["source_id"] for r in seen} == {topic}
    # Nobody writes the table directly.
    for actor in (student, trainer, await world.user("admin")):
        for query in (
            "update app.ai_chunks set body = 'x'",
            "delete from app.ai_chunks",
            "insert into app.ai_index_jobs (source_type, source_id) "
            "values ('word', gen_random_uuid())",
            "update app.ai_daily_totals set calls = 0",
            "delete from app.ai_call_log",
        ):
            with pytest.raises(asyncpg.InsufficientPrivilegeError):
                await as_api.run(actor, query)


# --- allowances and the log -------------------------------------------------------------


async def test_ai_calls_are_capped_per_student_and_for_the_academy_and_can_be_given_back(
    admin_db: asyncpg.Pool[Any], world: World, as_api: AsApi
) -> None:
    await admin_db.execute(
        "update app.settings set value = 2 where key = 'ai_cap_writing_review_student'"
    )
    await admin_db.execute(
        "update app.settings set value = 3 where key = 'ai_cap_writing_review_academy'"
    )
    one, two = await world.student(), await world.student()
    claim = "select app.claim_ai_call('writing_review')"
    await as_api.run(one, claim)
    await as_api.run(one, claim)
    with pytest.raises(asyncpg.PostgresError) as mine:
        await as_api.run(one, claim)
    assert code(mine) == "WZ901"

    await as_api.run(two, claim)
    with pytest.raises(asyncpg.PostgresError) as everyone:
        await as_api.run(two, claim)
    assert code(everyone) == "WZ902"

    # Given back: the provider failed before a result.
    await as_api.run(one, "select app.release_ai_call('writing_review')")
    await as_api.run(two, claim)
    usage = dict(
        await admin_db.fetch(
            "select user_id, calls from app.ai_feature_usage where feature = 'writing_review'"
        )
    )
    assert usage == {one.id: 1, two.id: 2}
    assert (
        await admin_db.fetchval(
            "select calls from app.ai_daily_totals where feature = 'writing_review'"
        )
        == 3
    )
    # Releasing with nothing claimed changes nothing, for me or for the academy.
    third = await world.student()
    await as_api.run(third, "select app.release_ai_call('writing_review')")
    assert (
        await admin_db.fetchval(
            "select calls from app.ai_daily_totals where feature = 'writing_review'"
        )
        == 3
    )
    # Another feature has its own allowance.
    await as_api.run(one, "select app.claim_ai_call('gd_review')")

    for actor, query, expected in (
        (None, claim, "42501"),
        (one, "select app.claim_ai_call('no_such_feature')", "22023"),
        (None, "select app.release_ai_call('writing_review')", "42501"),
        (None, "select app.claim_provider_request('groq', 'm', 5)", "42501"),
        (one, "select app.claim_provider_request('GROQ!', 'm', 5)", "22023"),
        (None, "select app.log_ai_call('x_feature', '', '', '', 0, 0, 0, '{}', '{}', 'ok')",
         "42501"),
    ):  # fmt: skip
        with pytest.raises(asyncpg.PostgresError) as refused:
            await as_api.run(actor, query)
        assert code(refused) == expected, query
    # A student sees their own usage only.
    seen = await as_api.run(one, "select user_id from app.ai_feature_usage")
    assert {r["user_id"] for r in seen} == {one.id}


async def test_a_blocked_student_cannot_claim(
    admin_db: asyncpg.Pool[Any], world: World, as_api: AsApi
) -> None:
    student = await world.student()
    await admin_db.execute("update app.profiles set status = 'blocked' where id = $1", student.id)
    with pytest.raises(asyncpg.PostgresError) as denied:
        await as_api.run(student, "select app.claim_ai_call('gd_review')")
    assert code(denied) == "42501"


async def test_provider_requests_are_counted_up_to_the_limit(
    admin_db: asyncpg.Pool[Any], world: World, as_api: AsApi
) -> None:
    await admin_db.execute("delete from app.ai_provider_usage where provider = 'zzprov'")
    student = await world.student()
    counts = [
        (await as_api.run(student, "select app.claim_provider_request('zzprov', 'm-1', 2) as n"))[
            0
        ]["n"]
        for _ in range(3)
    ]
    assert counts == [1, 2, -1]
    await admin_db.execute("delete from app.ai_provider_usage where provider = 'zzprov'")


async def test_ai_health_shows_the_queue_failures_and_todays_usage_without_any_text(
    admin_db: asyncpg.Pool[Any], pool: Any, world: World, as_api: AsApi
) -> None:
    await admin_db.execute("update app.settings set value = 1 where key = 'ai_index_max_attempts'")
    await add_word(admin_db, "zzsecretword", "hidden meaning text", "A secret example.")
    broken = FakeEmbedder()
    broken.fail_with = AiUnavailable("network")
    await indexer.run_once(pool, broken, KEY)
    await add_word(admin_db, "zzother", "another", "Another example.")
    student = await world.student()
    await as_api.run(student, "select app.claim_ai_call('gd_review')")
    chunk = await admin_db.fetchval("select id from app.ai_chunks limit 1")
    await as_api.run(
        student,
        "select app.log_ai_call('gd_review', 'groq', 'm', 'gd-1', 420, 900, 300, "
        "array[$1]::uuid[], array[0.5]::real[], 'ok')",
        chunk,
    )

    admin = await world.user("admin")
    health = (await as_api.run(admin, "select app.ai_health() as h"))[0]["h"]
    health = json.loads(health) if isinstance(health, str) else health
    assert health["queue"]["pending"] == 1 and health["queue"]["failed"] == 1
    (failed,) = health["failed_jobs"]
    assert failed["last_error"] == "network" and failed["source_type"] == "word"
    assert health["embedding"]["active_model"] == "fake-embedding"
    assert health["chunks"]["total"] == 1 and health["chunks"]["with_vector"] == 0
    usage = {u["feature"]: u for u in health["usage"]}
    assert usage["gd_review"]["used"] == 1 and usage["gd_review"]["cap"] == 30
    assert usage["writing_review"]["used"] == 0
    assert {"feature": "gd_review", "outcome": "ok", "calls": 1, "average_ms": 420} in health[
        "calls_24h"
    ]
    assert "zzsecretword" not in json.dumps(health) and "hidden meaning" not in json.dumps(health)

    # The log holds no text and no user.
    columns = {
        r["column_name"]
        for r in await admin_db.fetch(
            "select column_name from information_schema.columns "
            "where table_schema = 'app' and table_name = 'ai_call_log'"
        )
    }
    assert columns == {
        "id", "at", "feature", "provider", "model", "prompt_version", "latency_ms",
        "input_tokens", "output_tokens", "chunk_ids", "chunk_scores", "outcome",
    }  # fmt: skip
    assert await as_api.run(student, "select id from app.ai_call_log") == []
