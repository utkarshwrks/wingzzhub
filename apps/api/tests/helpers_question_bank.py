"""Shared helpers for the company guide and question bank tests."""

from __future__ import annotations

import json
import uuid
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import asyncpg
import httpx
import pytest_asyncio
from fastapi import FastAPI

from tests.conftest import REPO_ROOT, Actor, RouteInfo, api_routes

API = "/api/v1"
COMPANIES = f"{API}/companies"
BANK = f"{API}/question-bank"
STAFF = f"{API}/staff/question-bank"
ADMIN = f"{API}/admin/question-bank"

CONTENT = REPO_ROOT / "content" / "question-bank"
FEATURES = ("companies", "question_bank")

# What a student must never be sent, in any response: answers outside the
# reveal call, and anything about the review.
ANSWER_KEYS = ('"model_answer"', '"working"', '"correct_index"', '"answer"')
REVIEW_KEYS = (
    '"status"',
    '"review_note"',
    '"reviewed_by',
    '"reviewed_at"',
    '"edited',
    '"visible_to_students"',
    '"hidden_reason"',
    '"created_by"',
    '"content_hash"',
)

BANK_MODULES = {"app.modules.companies", "app.modules.staff_question_bank"}


def content_paths() -> list[Path]:
    paths = sorted(CONTENT.glob("*.json"))
    assert len(paths) == 6, "the six company files are expected in content/question-bank"
    return paths


def content_files() -> list[dict[str, Any]]:
    """The six real research files, as the import route takes them."""
    return [{"name": p.name, "content": json.loads(p.read_text())} for p in content_paths()]


def small_bank(tag: str) -> dict[str, Any]:
    """One company with two rounds, three questions of it and one general question."""
    slug = f"acme-{tag}"
    source = "https://forum.example.com/acme"

    def question(n: int, **fields: Any) -> dict[str, Any]:
        base: dict[str, Any] = {
            "company_slug": slug,
            "round_name": "Online test",
            "topic": "Percentages",
            "kind": "aptitude",
            "difficulty": "easy",
            "year_reported": 2025,
            "source_url": f"{source}/{n}",
            "source_name": "Example forum (candidate account)",
            "prompt": f"What is {n * 10}% of 200? ({tag})",
            "options": [str(n * 10), str(n * 20), str(n * 30)],
            "correct_index": 1,
            "answer": str(n * 20),
            "working": f"{n * 10}/100 x 200 = {n * 20}. secret-working-{tag}",
            "verified": True,
        }
        base.update(fields)
        return base

    return {
        "company": {
            "slug": slug,
            "name": f"Acme {tag}",
            "about": "A services company.",
            "hiring_process": "An online test, then an interview.",
            "tips": ["Practise speed.", "Revise the basics."],
            "source_url": "https://careers.example.com/acme",
            "source_is_official": True,
            "checked_on": "2026-12-20",
            "rounds": [
                {
                    "position": 1,
                    "name": "Online test",
                    "format": "online test",
                    "description": "Aptitude and reasoning.",
                    "duration_minutes": 90,
                    "sections": [{"name": "Numerical ability", "questions": 20, "minutes": 40}],
                },
                {"position": 2, "name": "HR interview", "format": "interview"},
            ],
        },
        "questions": [
            question(1),
            question(2, topic="Time and work", difficulty="medium"),
            question(
                3,
                round_name="HR interview",
                topic="Introduction",
                kind="hr",
                prompt=f"Tell me about yourself.\nKeep it short. ({tag})",
                options=None,
                correct_index=None,
                answer=f"A short summary of studies and one project. secret-answer-{tag}",
                working="",
                verified=False,
            ),
            question(
                4,
                company_slug=None,
                round_name=None,
                topic="Ratio",
                difficulty="hard",
                prompt=f"Divide 400 in the ratio 1:3. ({tag})",
                options=["100 and 300", "150 and 250"],
                correct_index=0,
                answer="100 and 300",
                working="400/4 = 100.",
            ),
        ],
    }


async def clear_bank(admin_db: asyncpg.Pool[Any]) -> None:
    """An empty question bank, so a test can say 'zero' and 'exactly these'."""
    await admin_db.execute("delete from app.questions")
    await admin_db.execute("delete from app.companies")


async def set_feature(admin_db: asyncpg.Pool[Any], key: str, mode: str) -> None:
    await admin_db.execute(
        "update app.feature_access set mode = $2::app.feature_mode where feature_key = $1",
        key,
        mode,
    )


@pytest_asyncio.fixture
async def bank(admin_db: asyncpg.Pool[Any]) -> AsyncIterator[None]:
    """An empty bank, with both features open to enrolled students for the test."""
    modes = await admin_db.fetch(
        "select feature_key, mode::text from app.feature_access where feature_key = any($1)",
        list(FEATURES),
    )
    await clear_bank(admin_db)
    for key in FEATURES:
        await set_feature(admin_db, key, "enrolled")
    yield
    for row in modes:
        await set_feature(admin_db, row["feature_key"], row["mode"])
    await clear_bank(admin_db)


async def do_import(
    client: httpx.AsyncClient,
    actor: Actor,
    files: list[dict[str, Any]],
    *,
    dry_run: bool = False,
) -> httpx.Response:
    return await client.post(
        f"{ADMIN}/import", json={"dry_run": dry_run, "files": files}, headers=actor.headers
    )


async def import_small(client: httpx.AsyncClient, admin: Actor, tag: str) -> dict[str, Any]:
    response = await do_import(client, admin, [{"name": "acme.json", "content": small_bank(tag)}])
    assert response.status_code == 200, response.text
    assert response.json()["clean"] is True, response.text
    result: dict[str, Any] = response.json()
    return result


async def import_real(client: httpx.AsyncClient, admin: Actor) -> dict[str, Any]:
    response = await do_import(client, admin, content_files())
    assert response.status_code == 200, response.text
    result: dict[str, Any] = response.json()
    return result


async def review(
    client: httpx.AsyncClient,
    actor: Actor,
    what: str,
    ids: list[Any],
    status: str = "approved",
    **extra: Any,
) -> httpx.Response:
    """what: questions, companies or rounds."""
    return await client.post(
        f"{STAFF}/{what}/review",
        json={"ids": [str(i) for i in ids], "status": status, **extra},
        headers=actor.headers,
    )


async def approve(
    client: httpx.AsyncClient, actor: Actor, what: str, ids: list[Any]
) -> dict[str, Any]:
    response = await review(client, actor, what, ids)
    assert response.status_code == 200, response.text
    result: dict[str, Any] = response.json()
    return result


async def staff_all(
    client: httpx.AsyncClient, actor: Actor, what: str, **params: Any
) -> list[dict[str, Any]]:
    """Every row of a staff list, through all its pages."""
    found: list[dict[str, Any]] = []
    while True:
        response = await client.get(
            f"{STAFF}/{what}",
            params={**params, "limit": 100, "offset": len(found)},
            headers=actor.headers,
        )
        assert response.status_code == 200, response.text
        body = response.json()
        found.extend(body["items"])
        if len(found) >= body["page"]["total"] or not body["items"]:
            return found


async def student_questions(
    client: httpx.AsyncClient, actor: Actor, *, limit: int = 50, **params: Any
) -> list[dict[str, Any]]:
    """Every question a student is shown, through all the pages."""
    found: list[dict[str, Any]] = []
    after: str | None = None
    for _ in range(500):
        query = {**params, "limit": limit}
        if after is not None:
            query["after"] = after
        response = await client.get(f"{BANK}/questions", params=query, headers=actor.headers)
        assert response.status_code == 200, response.text
        body = response.json()
        assert len(body["items"]) <= limit
        found.extend(body["items"])
        after = body["next_after"]
        if after is None:
            return found
        assert body["items"], "a page that promises more must not be empty"
    raise AssertionError("the question list never ended")


async def small_ids(admin_db: asyncpg.Pool[Any], tag: str) -> dict[str, Any]:
    """Ids of what small_bank(tag) imports: company, rounds (in order), questions q1..q4."""
    company = await admin_db.fetchval("select id from app.companies where slug = $1", f"acme-{tag}")
    rounds = await admin_db.fetch(
        "select id from app.company_rounds where company_id = $1 order by position", company
    )
    questions = await admin_db.fetch(
        "select id from app.questions where prompt like $1 order by source_url", f"%({tag})"
    )
    assert len(rounds) == 2 and len(questions) == 4
    return {
        "company": str(company),
        "rounds": [str(r["id"]) for r in rounds],
        # percentages, time and work, hr (open), general
        "questions": [str(q["id"]) for q in questions],
    }


def bank_routes(app: FastAPI) -> list[RouteInfo]:
    """Every route defined by the two question bank modules."""
    found = [r for r in api_routes(app) if r.dependant.call.__module__ in BANK_MODULES]
    assert len(found) >= 25, "route discovery is broken"
    return found


def tag() -> str:
    return uuid.uuid4().hex[:8]
