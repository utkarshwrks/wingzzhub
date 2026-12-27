"""Measures the AI foundation on a labelled set: retrieval recall@5 and schema-valid replies.

    uv run python -m scripts.eval_ai                # the configured providers
    uv run python -m scripts.eval_ai --fake         # the stand-ins, as CI does
    uv run python -m scripts.eval_ai --skip-replies # retrieval only (uses no generation quota)

Retrieval: the documents in evals/ai_fixture.json are embedded and written to
the chunk table inside a transaction that is always rolled back, each query
runs through the same database function the features use
(app.search_chunks_core), and recall@5 is the share of queries whose expected
document is in the first five rows.

Replies: each writing and GD sample is sent through the same prompt builder,
provider chain and validator the routes use. The share that comes back usable
(after the one repair try the chain allows) is reported.

The fixture is invented text with no personal details. With real providers
this spends free-tier quota: one embedding batch, one embedding per query and
one generation per sample. It reads MIGRATION_DATABASE_URL (the owner role,
because the chunk table is not writable by the API role) and changes nothing.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import sys
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import asyncpg

from app.core import gd_review, writing_review
from app.core.ai_prompts import REPAIR_NOTE, Prompt
from app.core.ai_safety import Identity
from app.core.config import get_settings
from app.integrations.ai.base import AiChain, AiError, Message
from app.integrations.ai.embeddings import Document, EmbeddingProvider, FakeEmbedder
from app.integrations.ai.fake import FakeProvider
from app.integrations.ai.registry import build_chain, build_embedder
from scripts.migrate import check_target, read_target

FIXTURE = Path(__file__).resolve().parent.parent / "evals" / "ai_fixture.json"
TOP = 5
NOBODY = Identity()


@dataclass(frozen=True)
class Report:
    queries: int
    found: int
    missed: tuple[str, ...]
    replies: int
    valid: int
    invalid: tuple[str, ...]

    @property
    def recall(self) -> float:
        return self.found / self.queries if self.queries else 0.0

    @property
    def valid_share(self) -> float:
        return self.valid / self.replies if self.replies else 0.0


def load_fixture(path: Path = FIXTURE) -> dict[str, Any]:
    data: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    return data


class _RollBackError(Exception):
    pass


async def retrieval(
    conn: asyncpg.Connection[Any],
    embedder: EmbeddingProvider,
    fixture: dict[str, Any],
    min_similarity: float,
) -> tuple[int, int, tuple[str, ...]]:
    """(queries, found in the first five, the queries that missed). Leaves no rows behind."""
    documents = fixture["documents"]
    vectors = await embedder.embed_documents(
        [Document(title=d["title"], text=d["text"]) for d in documents]
    )
    ids = {d["id"]: uuid.uuid4() for d in documents}
    missed: list[str] = []
    try:
        async with conn.transaction():
            # Only the labelled documents are searched.
            await conn.execute("delete from app.ai_chunks")
            for document, vector in zip(documents, vectors, strict=True):
                await conn.execute(
                    "insert into app.ai_chunks (source_type, source_id, chunk_no, visibility, "
                    "title, body, content_hash, embedding, embedding_model, embedding_version) "
                    "values ($1, $2, 0, 'staff', $3, $4, $5, $6::text::extensions.vector, $7, $8)",
                    document["source_type"],
                    ids[document["id"]],
                    document["title"],
                    document["text"],
                    hashlib.sha256(document["text"].encode()).hexdigest(),
                    "[" + ",".join(f"{x:.7f}" for x in vector) + "]",
                    embedder.model,
                    embedder.version,
                )
            for case in fixture["queries"]:
                vector = await embedder.embed_query(case["query"])
                rows = await conn.fetch(
                    "select source_id from app.search_chunks_core($1, $2::real[], $3, $4, "
                    "$5::text[], array['staff'], null, null, $6, $7)",
                    case["query"],
                    list(vector),
                    embedder.model,
                    embedder.version,
                    case["types"] or sorted({d["source_type"] for d in documents}),
                    TOP,
                    min_similarity,
                )
                if ids[case["expect"]] not in [r["source_id"] for r in rows]:
                    missed.append(case["query"])
            raise _RollBackError
    except _RollBackError:
        pass
    total = len(fixture["queries"])
    return total, total - len(missed), tuple(missed)


def _writing_case(sample: dict[str, Any]) -> tuple[str, Prompt, Any]:
    context = {**sample, "word_count": len(str(sample["body"]).split()), "is_revision": False}
    words = [writing_review.BankWord("W1", "meticulous", "adjective", "very careful and precise")]
    prompt, sent = writing_review.review_prompt(context, words, NOBODY)
    private = [str(sample.get("reviewer_notes") or "")]

    def validate(raw: Any) -> Any:
        return writing_review.validate_review(
            raw, kind=sample["kind"], sent_text=sent, words=words, private=private
        )

    return f"writing/{sample['kind']}", prompt, validate


def _gd_case(
    sample: dict[str, Any], documents: dict[str, dict[str, Any]]
) -> tuple[str, Prompt, Any]:
    document = documents[sample["doc"]]
    context = {
        "turn_no": sample["turn_no"],
        "point": sample["point"],
        "title": document["title"],
        "category": "General",
        "background": "",
        "arguments_for": "",
        "arguments_against": "",
        "facts": document["text"],
        "earlier": sample.get("earlier", []),
    }
    first = sample["turn_no"] == 1
    prompt, sent = gd_review.review_prompt(context, [], NOBODY)
    private = [n.text for n in gd_review.topic_notes(context)]

    def validate(raw: Any) -> Any:
        return gd_review.validate_review(raw, first=first, sent_text=sent, private=private)

    return f"gd/turn-{sample['turn_no']}", prompt, validate


async def replies(chain: AiChain, fixture: dict[str, Any]) -> tuple[int, int, tuple[str, ...]]:
    """(samples, usable replies, the samples whose reply could not be used)."""
    documents = {d["id"]: d for d in fixture["documents"]}
    cases = [_writing_case(s) for s in fixture["writing"]]
    cases += [_gd_case(s, documents) for s in fixture["gd"]]
    invalid: list[str] = []
    for name, prompt, validate in cases:
        try:
            await chain.run(
                "feedback",
                [Message("system", prompt.system), Message("user", prompt.user)],
                prompt.schema,
                validate,
                max_output_tokens=prompt.max_output_tokens,
                temperature=prompt.temperature,
            )
        except AiError as error:
            invalid.append(f"{name}: {type(error).__name__}")
    return len(cases), len(cases) - len(invalid), tuple(invalid)


def fake_chain() -> AiChain:
    fake = FakeProvider()
    return AiChain(question=[fake], feedback=[fake], repair_note=REPAIR_NOTE)


async def evaluate(
    conn: asyncpg.Connection[Any],
    embedder: EmbeddingProvider,
    chain: AiChain | None,
    fixture: dict[str, Any] | None = None,
    min_similarity: float = 0.3,
) -> Report:
    fixture = fixture or load_fixture()
    queries, found, missed = await retrieval(conn, embedder, fixture, min_similarity)
    total, valid, invalid = await replies(chain, fixture) if chain else (0, 0, ())
    return Report(queries, found, missed, total, valid, invalid)


async def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--fake", action="store_true", help="use the stand-in providers")
    parser.add_argument("--skip-replies", action="store_true", help="measure retrieval only")
    args = parser.parse_args(argv)
    url = os.environ.get("MIGRATION_DATABASE_URL")
    if not url:
        print("MIGRATION_DATABASE_URL is not set.", file=sys.stderr)
        return 2
    if os.environ.get("ENVIRONMENT", "").strip().lower() == "production":
        print("Refusing to run: ENVIRONMENT is production. Measure on development.",
              file=sys.stderr)  # fmt: skip
        return 2
    # Never the live project, and never a database that cannot be told apart from it.
    check_target(read_target(url), allow_production=False)
    settings = get_settings()
    embedder = FakeEmbedder() if args.fake else build_embedder(settings)
    if embedder is None:
        print("No embedding provider is configured (EMBEDDING_PROVIDER). Try --fake.",
              file=sys.stderr)  # fmt: skip
        return 2
    chain = None
    if not args.skip_replies:
        chain = fake_chain() if args.fake else build_chain(settings)
        if not chain.provider_names:
            print("No AI provider is configured; measuring retrieval only.", file=sys.stderr)
            chain = None
    conn = await asyncpg.connect(url, statement_cache_size=0, timeout=20)
    try:
        report = await evaluate(
            conn, embedder, chain, min_similarity=settings.retrieval_min_similarity
        )
    finally:
        await conn.close()
        await embedder.aclose()
        if chain is not None:
            await chain.aclose()
    print(f"embedder: {embedder.name} {embedder.model} (version {embedder.version})")
    print(f"retrieval recall@{TOP}: {report.recall:.2f} ({report.found}/{report.queries})")
    for query in report.missed:
        print(f"  missed: {query}")
    if report.replies:
        print(f"schema-valid replies: {report.valid_share:.2f} ({report.valid}/{report.replies})")
        for name in report.invalid:
            print(f"  not usable: {name}")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
