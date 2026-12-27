"""Builders for the content banks, practice sets and the notice board.

Content is made through the staff API with a real admin, so every test also
exercises the path staff use. Dates that tests need to move (a board's week)
are changed directly in the database.
"""

from __future__ import annotations

import datetime as dt
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any

import asyncpg
import httpx
import pytest_asyncio

from tests.conftest import Actor, World

API = "/api/v1"
GD = f"{API}/staff/gd-topics"
WORDS = f"{API}/staff/words"
SETS = f"{API}/staff/practice-sets"
BOARDS = f"{API}/staff/notice-boards"
NEW_FEATURES = ("notice_board", "cat_corner", "mba_corner", "movies", "fun_fact")


@pytest_asyncio.fixture
async def restore_features(admin_db: asyncpg.Pool[Any]) -> AsyncIterator[None]:
    """Puts feature access back the way the migrations left it."""
    before = await admin_db.fetch("select feature_key, mode from app.feature_access")
    courses = await admin_db.fetch("select feature_key, course_id from app.feature_access_courses")
    yield
    await admin_db.execute("delete from app.feature_access_courses")
    for row in before:
        await admin_db.execute(
            "update app.feature_access set mode = $2 where feature_key = $1",
            row["feature_key"],
            row["mode"],
        )
    await admin_db.executemany(
        "insert into app.feature_access_courses (feature_key, course_id) values ($1, $2)",
        [(r["feature_key"], r["course_id"]) for r in courses],
    )


async def set_feature(admin_db: asyncpg.Pool[Any], key: str, mode: str) -> None:
    await admin_db.execute(
        "update app.feature_access set mode = $2::app.feature_mode where feature_key = $1",
        key,
        mode,
    )


def marker() -> str:
    return uuid.uuid4().hex[:10]


def rc_question(n: int = 1, correct: int = 1) -> dict[str, Any]:
    return {
        "prompt": f"What does paragraph {n} suggest?",
        "options": [f"Wrong {n}a", f"Right {n}", f"Wrong {n}b", f"Wrong {n}c"]
        if correct == 1
        else [f"Opt {n}.{i}" for i in range(4)],
        "correct_index": correct,
        "explanation": f"Because of line {n}.",
    }


def pj_question(n: int = 1, size: int = 4) -> dict[str, Any]:
    return {
        "sentences": [f"Q{n} sentence {i + 1} of the paragraph." for i in range(size)],
        "explanation": f"Q{n}: the paragraph moves from cause to effect.",
    }


@dataclass
class Bank:
    """Makes bank content as one admin."""

    client: httpx.AsyncClient
    admin: Actor
    db: asyncpg.Pool[Any]
    made: dict[str, list[str]] = field(default_factory=dict)

    async def post(self, path: str, body: dict[str, Any]) -> dict[str, Any]:
        response = await self.client.post(path, json=body, headers=self.admin.headers)
        assert response.status_code in (200, 201), response.text
        data: dict[str, Any] = response.json()
        return data

    async def put(self, path: str, body: dict[str, Any]) -> dict[str, Any]:
        response = await self.client.put(path, json=body, headers=self.admin.headers)
        assert response.status_code == 200, response.text
        data: dict[str, Any] = response.json()
        return data

    async def topic(self, *, published: bool = True, **fields: Any) -> dict[str, Any]:
        body = {
            "title": f"Should exams be open book? {marker()}",
            "category": "Education",
            "background": "Many boards are testing open-book papers.",
            "arguments_for": "SECRET-FOR tests understanding over recall.",
            "arguments_against": "SECRET-AGAINST harder to grade fairly.",
            "facts": "SECRET-FACT a pilot ran in 2023.",
            "is_published": published,
        }
        body.update(fields)
        return await self.post(GD, body)

    async def word(self, *, published: bool = True, **fields: Any) -> dict[str, Any]:
        token = marker()
        body = {
            "word": f"zq{token}",
            "part_of_speech": "adjective",
            "meaning": f"meaning of {token}",
            "example": f"She gave a zq{token} answer.",
            "level": "basic",
            "is_published": published,
        }
        body.update(fields)
        return await self.post(WORDS, body)

    async def words(self, count: int, **fields: Any) -> list[dict[str, Any]]:
        return [await self.word(**fields) for _ in range(count)]

    async def rc_set(
        self,
        *,
        track: str = "general",
        published: bool = True,
        questions: int = 3,
        time_limit_minutes: int | None = None,
        level: str = "basic",
    ) -> dict[str, Any]:
        created = await self.post(
            SETS,
            {
                "kind": "rc",
                "track": track,
                "title": f"Reading {marker()}",
                "level": level,
                "passage": "The monsoon arrived late that year.\n\nFarmers waited.",
                "source_credit": "WINGZ Academy",
                "time_limit_minutes": time_limit_minutes,
            },
        )
        if questions:
            created = await self.put(
                f"{SETS}/{created['id']}/questions",
                {"rc": [rc_question(i + 1) for i in range(questions)]},
            )
        if published:
            created = await self.put(f"{SETS}/{created['id']}/published", {"is_published": True})
        return created

    async def pj_set(
        self, *, track: str = "cat", published: bool = True, questions: int = 5
    ) -> dict[str, Any]:
        created = await self.post(
            SETS, {"kind": "parajumble", "track": track, "title": f"Parajumbles {marker()}"}
        )
        if questions:
            created = await self.put(
                f"{SETS}/{created['id']}/questions",
                {"parajumble": [pj_question(i + 1) for i in range(questions)]},
            )
        if published:
            created = await self.put(f"{SETS}/{created['id']}/published", {"is_published": True})
        return created

    async def board(
        self,
        week_start: dt.date,
        *,
        published: bool = True,
        topics: int = 1,
        sets: int = 1,
        words: int = 10,
    ) -> dict[str, Any]:
        topic_rows = [await self.topic() for _ in range(topics)]
        set_rows = [await self.rc_set() for _ in range(sets)]
        word_rows = await self.words(words)
        board = await self.put(
            f"{BOARDS}/{week_start.isoformat()}",
            {
                "gd_topic_ids": [t["id"] for t in topic_rows],
                "rc_set_ids": [s["id"] for s in set_rows],
                "word_ids": [w["id"] for w in word_rows],
            },
        )
        if published:
            board = await self.put(
                f"{BOARDS}/{week_start.isoformat()}/published", {"is_published": True}
            )
        return board


async def this_monday(db: asyncpg.Pool[Any]) -> dt.date:
    day: dt.date = await db.fetchval("select app.week_start(app.today())")
    return day


async def clear_boards(db: asyncpg.Pool[Any]) -> None:
    """Boards are one per week, so tests that need a given week start clean."""
    await db.execute("delete from app.notice_boards")


async def make_bank(client: httpx.AsyncClient, world: World) -> Bank:
    return Bank(client=client, admin=await world.user("admin"), db=world.db)


async def ready_student(
    client: httpx.AsyncClient, world: World, slug: str = "spoken-english"
) -> Actor:
    """An enrolled student on their registered device."""
    student = await world.student(slug)
    await world.register_device(client, student)
    return student


def correct_answers(detail: dict[str, Any]) -> dict[str, Any]:
    """The right answer to every question of a staff set detail."""
    return {
        q["id"]: q["correct_index"] if q["correct_index"] is not None else q["correct_order"]
        for q in detail["questions"]
    }
