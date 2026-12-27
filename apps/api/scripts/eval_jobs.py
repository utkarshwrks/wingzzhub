"""Measures job matching on a labelled set: recall@10 and precision@5, and suggests score bands.

    uv run python -m scripts.eval_jobs           # the configured embedding provider
    uv run python -m scripts.eval_jobs --fake    # the stand-in embedder, as CI does

evals/jobs_fixture.json describes 15 invented job families. From it this
builds 300 listings and 30 career profiles (two per family: one looking for
internships, one for entry-level jobs). A listing is an expected match for a
profile when it is of that profile's family, of the kind it wants and at
entry level.

Everything is written inside one transaction that is always rolled back: the
listings, the profiles, their vectors and the throwaway accounts that own the
profiles. Each profile is then matched by the same database function the
Opportunities page uses (app.refresh_job_matches), and the ranked list is
filtered as the page filters it.

The similarity bands (settings jobs_match_low / _medium / _high, in
hundredths) depend on the embedding model, so they are measured, not guessed:
the last lines print what this run suggests. Set them in Admin > Settings.

With a real provider this spends free-tier quota (330 short documents, in
batches). It reads MIGRATION_DATABASE_URL (the owner role) and changes nothing.
It refuses the live project by its reference (the same check as
scripts.migrate, with no way to override it here) and when ENVIRONMENT is
production.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import statistics
import sys
import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import asyncpg

from app.core.config import get_settings
from app.integrations.ai.embeddings import Document, EmbeddingProvider, FakeEmbedder
from app.integrations.ai.registry import build_embedder
from scripts.migrate import check_target, read_target

FIXTURE = Path(__file__).resolve().parent.parent / "evals" / "jobs_fixture.json"
ENTRY = ("intern", "entry", "junior")
BATCH = 50
# (kind, seniority) for the 20 listings of a family, in order.
SHAPES: tuple[tuple[str, tuple[str, ...]], ...] = (
    *((("internship", ("intern",)),) * 8),
    *((("full_time", ("entry",)),) * 5),
    *((("full_time", ("junior",)),) * 3),
    ("part_time", ("entry",)),
    ("contract", ()),
    ("full_time", ("senior",)),
    ("full_time", ("mid", "senior")),
)


@dataclass(frozen=True)
class Listing:
    key: str
    family: str
    title: str
    company: str
    kind: str
    seniority: tuple[str, ...]
    skills: tuple[str, ...]
    description: str


@dataclass(frozen=True)
class Profile:
    key: str
    family: str
    wants: str
    skills: tuple[str, ...]
    target_roles: tuple[str, ...]
    past_roles: tuple[str, ...]


@dataclass
class Report:
    profiles: int = 0
    jobs: int = 0
    recall_at_10: float = 0.0
    precision_at_5: float = 0.0
    weakest: list[str] = field(default_factory=list)
    expected_similarity: list[float] = field(default_factory=list)
    other_similarity: list[float] = field(default_factory=list)
    strengths: dict[str, int] = field(default_factory=dict)

    def bands(self) -> tuple[int, int, int] | None:
        """(low, medium, high) in hundredths, from where the two groups separate.

        Low: just above what 95 in 100 unrelated listings reach. High: what half
        of the expected matches reach. Medium: half way. None without vectors.
        """
        if len(self.expected_similarity) < 20 or len(self.other_similarity) < 20:
            return None
        others = sorted(self.other_similarity)
        low = others[int(len(others) * 0.95)]
        high = max(statistics.median(self.expected_similarity), low + 0.04)
        cents = [round(low * 100) + 1, round((low + high) * 50), round(high * 100)]
        cents[1] = max(cents[1], cents[0] + 1)
        cents[2] = max(cents[2], cents[1] + 1)
        return cents[0], cents[1], cents[2]


def load_fixture(path: Path = FIXTURE) -> dict[str, Any]:
    data: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    return data


def build(fixture: dict[str, Any]) -> tuple[list[Listing], list[Profile]]:
    """The 300 listings and 30 profiles, the same every run."""
    per_family = int(fixture["jobs_per_family"])
    if per_family != len(SHAPES):
        raise ValueError("jobs_per_family does not match the shapes this script builds")
    listings: list[Listing] = []
    profiles: list[Profile] = []
    for number, family in enumerate(fixture["families"]):
        titles, core, extra, duties = (family[k] for k in ("titles", "core", "extra", "duties"))
        for index, (kind, seniority) in enumerate(SHAPES):
            base = titles[index % len(titles)]
            title = f"{base} Intern" if kind == "internship" else base
            if "senior" in seniority:
                title = f"Senior {base}"
            # four of the six core skills and one extra, turning with the index
            skills = [core[(index + step) % len(core)] for step in range(4)]
            skills.append(extra[index % len(extra)])
            chosen = [duties[(index + step) % len(duties)] for step in range(3)]
            listings.append(
                Listing(
                    key=f"{family['key']}-{index:02d}",
                    family=family["key"],
                    title=title,
                    company=f"Evalco {number * per_family + index + 1:03d}",
                    kind=kind,
                    seniority=seniority,
                    skills=tuple(skills),
                    description=" ".join(chosen)
                    + " You will join a small team, learn on the job and report to a team lead.",
                )
            )
        for slot, wants in enumerate(("internships", "jobs")):
            # a student rarely lists everything a listing asks for
            skills = [core[(slot * 2 + step) % len(core)] for step in range(4)]
            skills.append(extra[(slot + 2) % len(extra)])
            roles = [titles[slot], titles[slot + 2]]
            profiles.append(
                Profile(
                    key=f"{family['key']}-{wants}",
                    family=family["key"],
                    wants=wants,
                    skills=tuple(skills),
                    target_roles=tuple(
                        f"{r} intern" if wants == "internships" else r for r in roles
                    ),
                    past_roles=("Campus volunteer",),
                )
            )
    return listings, profiles


def is_expected(profile: Profile, listing: Listing) -> bool:
    if listing.family != profile.family:
        return False
    return shown_to(profile, listing)


def shown_to(profile: Profile, listing: Listing) -> bool:
    """What the page's tab and default level filter would let this profile see."""
    if (listing.kind == "internship") != (profile.wants == "internships"):
        return False
    return not listing.seniority or any(level in ENTRY for level in listing.seniority)


class _RollBackError(Exception):
    pass


def _vector(values: Sequence[float]) -> str:
    return "[" + ",".join(f"{x:.7f}" for x in values) + "]"


async def _embed(embedder: EmbeddingProvider, documents: list[Document]) -> list[Sequence[float]]:
    vectors: list[Sequence[float]] = []
    for start in range(0, len(documents), BATCH):
        vectors.extend(await embedder.embed_documents(documents[start : start + BATCH]))
    return vectors


async def _store_chunks(
    conn: asyncpg.Connection[Any],
    embedder: EmbeddingProvider | None,
    source_type: str,
    owners: dict[uuid.UUID, uuid.UUID | None],
) -> None:
    """Index each source as the worker would: the database's own text, then its vector."""
    texts: dict[uuid.UUID, tuple[str, str]] = {}
    for source_id in owners:
        raw = await conn.fetchval("select app.ai_source_document($1, $2)", source_type, source_id)
        document = json.loads(raw)[0] if isinstance(raw, str) else raw[0]
        texts[source_id] = (document["title"], document["text"])
    vectors: list[Sequence[float]] | None = None
    if embedder is not None:
        vectors = await _embed(embedder, [Document(title=t, text=x) for t, x in texts.values()])
    for place, (source_id, (title, text)) in enumerate(texts.items()):
        owner = owners[source_id]
        await conn.execute(
            "insert into app.ai_chunks (source_type, source_id, chunk_no, visibility, owner_id, "
            "title, body, content_hash, embedding, embedding_model, embedding_version) "
            "values ($1, $2, 0, $3, $4, $5, $6, $7, $8::text::extensions.vector, $9, $10)",
            source_type,
            source_id,
            "owner" if owner else "students",
            owner,
            title,
            text,
            hashlib.sha256(text.encode()).hexdigest(),
            _vector(vectors[place]) if vectors else None,
            embedder.model if embedder else None,
            embedder.version if embedder else None,
        )


async def _load(
    conn: asyncpg.Connection[Any],
    embedder: EmbeddingProvider | None,
    listings: list[Listing],
    profiles: list[Profile],
) -> tuple[dict[str, uuid.UUID], dict[str, uuid.UUID]]:
    """Writes the set. Returns listing key -> job id and profile key -> user id."""
    await conn.execute(
        "delete from app.job_matches; delete from app.jobs; delete from app.ai_index_jobs; "
        "delete from app.ai_chunks where source_type in ('job', 'career_profile'); "
        "delete from app.ai_index_state"
    )
    if embedder is not None:
        await conn.execute(
            "insert into app.ai_index_state (active_model, active_version, target_model, "
            "target_version) values ($1, $2, $1, $2)",
            embedder.model,
            embedder.version,
        )
    job_ids: dict[str, uuid.UUID] = {}
    for place, listing in enumerate(listings):
        job_ids[listing.key] = await conn.fetchval(
            "insert into app.jobs (source, external_id, title, company, kind, seniority, "
            "worldwide, is_remote, skills, description, apply_url, posted_at) "
            "values ('himalayas', $1, $2, $3, $4::app.job_kind, $5, true, true, $6, $7, "
            "'https://example.org/eval', now() - make_interval(hours => $8)) returning id",
            f"eval-{listing.key}",
            listing.title,
            listing.company,
            listing.kind,
            list(listing.seniority),
            list(listing.skills),
            listing.description,
            place % 240,
        )
    user_ids: dict[str, uuid.UUID] = {}
    profile_ids: dict[uuid.UUID, uuid.UUID | None] = {}
    for profile in profiles:
        user_id = await conn.fetchval(
            "insert into auth.users (email, raw_user_meta_data) "
            "values ($1, jsonb_build_object('full_name', 'Evaluation profile')) returning id",
            f"eval-{uuid.uuid4().hex[:16]}@example.invalid",
        )
        user_ids[profile.key] = user_id
        profile_id = await conn.fetchval(
            "insert into app.career_profiles (user_id, source, use_for_matching, skills, "
            "experience_level, past_roles, target_roles, wants) "
            "values ($1, 'form', true, $2, 'student', $3, $4, $5) returning id",
            user_id,
            list(profile.skills),
            list(profile.past_roles),
            list(profile.target_roles),
            profile.wants,
        )
        profile_ids[profile_id] = user_id
    await conn.execute("delete from app.ai_index_jobs")
    await _store_chunks(conn, embedder, "job", dict.fromkeys(job_ids.values()))
    await _store_chunks(conn, embedder, "career_profile", profile_ids)
    return job_ids, user_ids


async def evaluate(
    conn: asyncpg.Connection[Any],
    embedder: EmbeddingProvider | None,
    fixture: dict[str, Any] | None = None,
) -> Report:
    """Runs the set. `embedder` None measures matching by words and skills alone."""
    listings, profiles = build(fixture or load_fixture())
    by_job: dict[uuid.UUID, Listing] = {}
    report = Report(profiles=len(profiles), jobs=len(listings))
    recalls: list[float] = []
    precisions: list[float] = []
    try:
        async with conn.transaction():
            job_ids, user_ids = await _load(conn, embedder, listings, profiles)
            by_job = {job_ids[listing.key]: listing for listing in listings}
            for profile in profiles:
                user_id = user_ids[profile.key]
                await conn.execute("select app.refresh_job_matches($1)", user_id)
                rows = await conn.fetch(
                    "select job_id, similarity, strength from app.job_matches "
                    "where user_id = $1 order by score desc, job_id",
                    user_id,
                )
                ranked = [
                    by_job[r["job_id"]] for r in rows if shown_to(profile, by_job[r["job_id"]])
                ]
                expected = sum(1 for listing in listings if is_expected(profile, listing))
                hits_10 = sum(1 for listing in ranked[:10] if listing.family == profile.family)
                hits_5 = sum(1 for listing in ranked[:5] if listing.family == profile.family)
                recalls.append(hits_10 / min(10, expected))
                precisions.append(hits_5 / 5)
                if hits_5 < 4:
                    report.weakest.append(f"{profile.key}: {hits_5}/5")
                for r in rows:
                    listing = by_job[r["job_id"]]
                    if shown_to(profile, listing):
                        report.strengths[r["strength"]] = report.strengths.get(r["strength"], 0) + 1
                if embedder is not None:
                    for r in await conn.fetch(
                        "select j.source_id as job_id, "
                        "(1 - (j.embedding operator(extensions.<=>) p.embedding))::real as s "
                        "from app.ai_chunks p join app.ai_chunks j on j.source_type = 'job' "
                        "where p.source_type = 'career_profile' and p.owner_id = $1",
                        user_id,
                    ):
                        listing = by_job[r["job_id"]]
                        if not shown_to(profile, listing):
                            continue
                        group = (
                            report.expected_similarity
                            if listing.family == profile.family
                            else report.other_similarity
                        )
                        group.append(float(r["s"]))
            raise _RollBackError
    except _RollBackError:
        pass
    report.recall_at_10 = statistics.fmean(recalls)
    report.precision_at_5 = statistics.fmean(precisions)
    return report


async def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("--fake", action="store_true", help="use the stand-in embedder")
    parser.add_argument("--words-only", action="store_true", help="no vectors: words and skills")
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
    embedder: EmbeddingProvider | None = None
    if not args.words_only:
        embedder = FakeEmbedder() if args.fake else build_embedder(get_settings())
        if embedder is None:
            print("No embedding provider is configured (EMBEDDING_PROVIDER). Try --fake.",
                  file=sys.stderr)  # fmt: skip
            return 2
    conn = await asyncpg.connect(url, statement_cache_size=0, timeout=20)
    try:
        report = await evaluate(conn, embedder)
    finally:
        await conn.close()
        if embedder is not None:
            await embedder.aclose()
    if embedder is None:
        print("embedder: none (words and shared skills only)")
    else:
        print(f"embedder: {embedder.name} {embedder.model} (version {embedder.version})")
    print(f"profiles: {report.profiles}, listings: {report.jobs}")
    print(f"recall@10: {report.recall_at_10:.2f}")
    print(f"precision@5: {report.precision_at_5:.2f}")
    for line in report.weakest:
        print(f"  weak: {line}")
    print(f"strength of what a profile is shown: {dict(sorted(report.strengths.items()))}")
    bands = report.bands()
    if bands:
        print(
            "similarity of expected matches: "
            f"median {statistics.median(report.expected_similarity):.2f}; of other listings: "
            f"median {statistics.median(report.other_similarity):.2f}"
        )
        print(
            f"suggested settings: jobs_match_low={bands[0]} jobs_match_medium={bands[1]} "
            f"jobs_match_high={bands[2]}"
        )
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
