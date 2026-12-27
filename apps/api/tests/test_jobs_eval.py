"""The labelled job-matching set, run with the stand-in embedder: fails if matching gets worse."""

from __future__ import annotations

from typing import Any

import asyncpg
import pytest

from app.integrations.ai.embeddings import FakeEmbedder
from scripts import eval_jobs

# What matching reaches on this set today. A change that lowers a number has
# made matching worse: fix it, do not lower the bar.
MIN_RECALL_AT_10 = 0.95
MIN_PRECISION_AT_5 = 0.95
# With no vectors at all (the embedding provider down): words and shared skills.
MIN_RECALL_WORDS = 0.9
MIN_PRECISION_WORDS = 0.9

COUNTS = (
    "select (select count(*) from app.jobs) + (select count(*) from app.career_profiles) "
    "+ (select count(*) from app.ai_chunks) + (select count(*) from auth.users)"
)


def test_the_fixture_builds_300_listings_and_30_profiles_with_labels() -> None:
    fixture = eval_jobs.load_fixture()
    listings, profiles = eval_jobs.build(fixture)
    assert (len(listings), len(profiles)) == (300, 30)
    assert len({listing.key for listing in listings}) == 300
    assert eval_jobs.build(fixture) == (listings, profiles)  # the same every run
    for profile in profiles:
        expected = [x for x in listings if eval_jobs.is_expected(profile, x)]
        assert len(expected) >= 8, profile.key
        assert all(x.family == profile.family for x in expected)
        # senior roles are never an expected match for a student
        assert not any("senior" in x.seniority and "entry" not in x.seniority for x in expected)
    # Invented and marked as such: no contact details, no real link.
    text = str(fixture)
    assert "@" not in text and "http" not in text
    assert "ever shown to a student" in fixture["note"]
    assert all(listing.company.startswith("Evalco ") for listing in listings)


async def test_matching_quality_does_not_get_worse(admin_db: asyncpg.Pool[Any]) -> None:
    before = await admin_db.fetchval(COUNTS)
    async with admin_db.acquire() as conn:
        report = await eval_jobs.evaluate(conn, FakeEmbedder())
    assert report.recall_at_10 >= MIN_RECALL_AT_10, report.weakest
    assert report.precision_at_5 >= MIN_PRECISION_AT_5, report.weakest
    bands = report.bands()
    assert bands is not None and 0 < bands[0] < bands[1] < bands[2] <= 100
    assert set(report.strengths) <= {"high", "medium", "low"}
    # Nothing is left behind: no listing, profile, vector or account.
    assert await admin_db.fetchval(COUNTS) == before


async def test_without_vectors_matching_by_words_and_skills_still_holds(
    admin_db: asyncpg.Pool[Any],
) -> None:
    async with admin_db.acquire() as conn:
        report = await eval_jobs.evaluate(conn, None)
    assert report.recall_at_10 >= MIN_RECALL_WORDS, report.weakest
    assert report.precision_at_5 >= MIN_PRECISION_WORDS, report.weakest
    assert report.bands() is None


async def test_the_script_refuses_the_live_project_whatever_the_environment_is_called(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Security review, L5: the label ENVIRONMENT alone must not be the guard."""
    monkeypatch.setenv("ENVIRONMENT", "development")
    monkeypatch.setenv("PRODUCTION_SUPABASE_REF", "zqliveprojectref")
    monkeypatch.setenv(
        "MIGRATION_DATABASE_URL",
        "postgresql://postgres.zqliveprojectref:x@aws-0-ap-south-1.pooler.supabase.com:5432/postgres",
    )
    with pytest.raises(SystemExit) as refused:
        await eval_jobs.main(["--fake"])
    assert "live project" in str(refused.value)
    # and a database off this machine that cannot be told apart from it
    monkeypatch.delenv("PRODUCTION_SUPABASE_REF")
    with pytest.raises(SystemExit):
        await eval_jobs.main(["--fake"])
