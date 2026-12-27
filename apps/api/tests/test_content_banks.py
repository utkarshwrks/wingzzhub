"""The GD topic bank and the word bank: what staff manage."""

from __future__ import annotations

import time
import uuid
from typing import Any

import asyncpg
import httpx
import pytest
from fastapi import FastAPI

from app.modules.staff_words import parse_word_paste
from tests.conftest import AsApi, World, api_routes
from tests.helpers_content import GD, WORDS, make_bank, marker
from tests.helpers_people import audit_actions

BANK_MODULES = {
    "app.modules.staff_gd_topics",
    "app.modules.staff_words",
    "app.modules.staff_practice",
    "app.modules.staff_notice_board",
}


# --- GD topics ---------------------------------------------------------------


async def test_staff_add_edit_and_publish_a_gd_topic(
    client: httpx.AsyncClient, world: World
) -> None:
    trainer = await world.user("trainer")
    created = await client.post(
        GD,
        json={
            "title": f"Is remote work here to stay? {marker()}",
            "category": "Workplace",
            "background": "Offices reopened, but many teams stayed hybrid.",
            "arguments_for": "Saves commuting time.",
            "arguments_against": "Harder to mentor juniors.",
            "facts": "Several IT firms moved to three office days.",
        },
        headers=trainer.headers,
    )
    assert created.status_code == 201, created.text
    topic = created.json()
    assert topic["is_published"] is False
    assert topic["arguments_for"] == "Saves commuting time."

    edited = await client.patch(
        f"{GD}/{topic['id']}",
        json={"facts": "Updated fact.", "is_published": True},
        headers=trainer.headers,
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["facts"] == "Updated fact."
    assert edited.json()["arguments_for"] == "Saves commuting time."
    assert edited.json()["is_published"] is True

    listed = await client.get(GD, params={"q": "remote work"}, headers=trainer.headers)
    assert listed.status_code == 200
    assert topic["id"] in [t["id"] for t in listed.json()["items"]]
    assert "Workplace" in listed.json()["categories"]
    assert {"gd_topic.created", "gd_topic.updated"} <= set(await audit_actions(world, trainer))


@pytest.mark.parametrize(
    "body",
    [
        {"title": "", "category": "A"},
        {"title": "T", "category": ""},
        {"title": "T", "category": "A", "background": "x" * 1001},
        {"title": "T\nwith a break", "category": "A"},
        {"title": "T", "category": "A", "background": "bell\x07"},
        {"title": "T", "category": "A", "html": "<b>x</b>"},
        {"title": "T", "category": "A", "arguments_for": "x" * 4001},
    ],
)
async def test_gd_topic_fields_are_bounded_plain_text(
    client: httpx.AsyncClient, world: World, body: dict[str, Any]
) -> None:
    admin = await world.user("admin")
    response = await client.post(GD, json=body, headers=admin.headers)
    assert response.status_code == 422, response.text


async def test_markup_in_a_topic_is_stored_as_the_text_it_is(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    hostile = "<script>alert(1)</script> & <img src=x onerror=alert(2)>"
    topic = await bank.topic(background=hostile)
    assert topic["background"] == hostile


async def test_only_admins_delete_a_gd_topic(client: httpx.AsyncClient, world: World) -> None:
    bank = await make_bank(client, world)
    trainer = await world.user("trainer")
    topic = await bank.topic()

    refused = await client.delete(f"{GD}/{topic['id']}", headers=trainer.headers)
    assert refused.status_code == 403

    deleted = await client.delete(f"{GD}/{topic['id']}", headers=bank.admin.headers)
    assert deleted.status_code == 204
    again = await client.delete(f"{GD}/{topic['id']}", headers=bank.admin.headers)
    assert again.status_code == 404
    assert "gd_topic.deleted" in await audit_actions(world, bank.admin)


# --- Words -------------------------------------------------------------------


async def test_a_word_is_unique_ignoring_case_and_never_overwritten(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    bank = await make_bank(client, world)
    word = await bank.word(meaning="the first meaning")

    again = await client.post(
        WORDS,
        json={
            "word": word["word"].upper(),
            "part_of_speech": "noun",
            "meaning": "a different meaning",
            "example": "An example.",
            "level": "advanced",
        },
        headers=bank.admin.headers,
    )
    assert again.status_code == 409
    assert again.json()["error"]["code"] == "word_exists"
    stored = await admin_db.fetchrow(
        "select meaning, level from app.words where id = $1", uuid.UUID(word["id"])
    )
    assert stored is not None and stored["meaning"] == "the first meaning"

    other = await bank.word()
    renamed = await client.patch(
        f"{WORDS}/{other['id']}", json={"word": word["word"].title()}, headers=bank.admin.headers
    )
    assert renamed.status_code == 409


async def test_bulk_paste_adds_new_words_and_reports_duplicates(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    bank = await make_bank(client, world)
    existing = await bank.word(meaning="kept as it was")
    a, b = f"alpha{marker()}", f"beta{marker()}"
    text = "\n".join(
        [
            "# word | part of speech | meaning | example | level",
            f"{a} | adj | frank and open | She gave a {a} reply. | basic",
            "",
            f"{b} | verb | to make less severe | Rain will {b} the heat. | medium",
            f"{existing['word'].upper()} | noun | an overwrite attempt | Nope. | advanced",
            f"{a} | noun | repeated in the same paste | Twice. | basic",
        ]
    )

    dry = await client.post(
        f"{WORDS}/paste", json={"text": text, "dry_run": True}, headers=bank.admin.headers
    )
    assert dry.status_code == 200, dry.text
    assert dry.json()["parsed"] == 4 and dry.json()["added"] == 0
    assert sorted(d.lower() for d in dry.json()["duplicates"]) == sorted([existing["word"], a])
    assert await admin_db.fetchval("select count(*) from app.words where word = $1", a) == 0

    done = await client.post(f"{WORDS}/paste", json={"text": text}, headers=bank.admin.headers)
    assert done.status_code == 200, done.text
    assert done.json()["added"] == 2
    assert sorted(d.lower() for d in done.json()["duplicates"]) == sorted([existing["word"], a])
    rows = {
        r["word"]: r
        for r in await admin_db.fetch(
            "select word, part_of_speech, meaning, level::text, is_published from app.words "
            "where word = any ($1::text[])",
            [a, b, existing["word"]],
        )
    }
    assert rows[a]["part_of_speech"] == "adjective" and rows[a]["meaning"] == "frank and open"
    assert rows[b]["level"] == "intermediate" and rows[b]["is_published"] is False
    assert rows[existing["word"]]["meaning"] == "kept as it was"
    assert "word.pasted" in await audit_actions(world, bank.admin)


async def test_a_bad_line_stops_the_whole_paste_and_names_the_line(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    good = f"gamma{marker()}"
    text = "\n".join(
        [
            f"{good} | noun | a thing | A {good} is here. | basic",
            "only | three | parts",
            "word | gerund | meaning | example | basic",
            "word | noun | meaning | example | expert",
        ]
    )
    response = await client.post(f"{WORDS}/paste", json={"text": text}, headers=admin.headers)
    assert response.status_code == 422
    error = response.json()["error"]
    assert error["code"] == "word_paste_invalid"
    assert [d["field"] for d in error["details"]] == ["line 2", "line 3", "line 4"]
    assert await admin_db.fetchval("select count(*) from app.words where word = $1", good) == 0


def test_the_word_paste_parser_is_linear() -> None:
    """A hostile paste (long runs of separators and spaces) is parsed quickly."""
    hostile = ("|" * 900 + "\n") * 150 + (" " * 900 + "x\n") * 50
    started = time.perf_counter()
    words, errors = parse_word_paste(hostile)
    assert time.perf_counter() - started < 1.0
    assert not words and errors


async def test_the_word_list_says_which_words_fill_the_blank_can_use(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    usable = await bank.word()
    token = marker()
    unusable = await bank.word(word=f"run{token}", example="He ran every morning.")
    assert usable["usable_in_fill_blank"] is True
    assert unusable["usable_in_fill_blank"] is False

    listed = await client.get(
        WORDS, params={"q": f"run{token}", "level": "basic"}, headers=bank.admin.headers
    )
    assert [w["id"] for w in listed.json()["items"]] == [unusable["id"]]


async def test_only_admins_delete_a_word(client: httpx.AsyncClient, world: World) -> None:
    bank = await make_bank(client, world)
    trainer = await world.user("trainer")
    word = await bank.word()
    assert (
        await client.delete(f"{WORDS}/{word['id']}", headers=trainer.headers)
    ).status_code == 403
    assert (
        await client.delete(f"{WORDS}/{word['id']}", headers=bank.admin.headers)
    ).status_code == 204


# --- Who may call ------------------------------------------------------------


async def test_students_and_general_users_reach_no_bank_route(
    app: FastAPI, client: httpx.AsyncClient, world: World
) -> None:
    routes = [r for r in api_routes(app) if r.dependant.call.__module__ in BANK_MODULES]
    assert len(routes) >= 20
    for actor in (await world.user("user"), await world.student()):
        await world.register_device(client, actor)
        for route in routes:
            for method in route.methods:
                response = await client.request(
                    method, route.example_path(), json={}, headers=actor.headers
                )
                assert response.status_code == 403, f"{method} {route.path}"
                assert response.json()["error"]["code"] == "forbidden"


async def test_trainers_reach_no_delete_route_of_the_banks(
    app: FastAPI, client: httpx.AsyncClient, world: World
) -> None:
    trainer = await world.user("trainer")
    deletes = [
        r
        for r in api_routes(app)
        if r.dependant.call.__module__ in BANK_MODULES and "DELETE" in r.methods
    ]
    assert len(deletes) == 4
    for route in deletes:
        response = await client.delete(route.example_path(), headers=trainer.headers)
        assert response.status_code == 403, route.path


async def test_a_blocked_trainer_reaches_nothing(client: httpx.AsyncClient, world: World) -> None:
    blocked = await world.user("trainer", status="blocked")
    for path in (GD, WORDS):
        response = await client.get(path, headers=blocked.headers)
        assert response.status_code == 403
        assert response.json()["error"]["code"] == "account_blocked"


# --- The database, asked directly ---------------------------------------------


async def test_students_cannot_read_trainer_notes_or_the_word_bank_at_the_database(
    client: httpx.AsyncClient, world: World, as_api: AsApi
) -> None:
    bank = await make_bank(client, world)
    topic = await bank.topic()
    await bank.word()
    student = await world.student()

    assert await as_api.run(student, "select 1 from app.gd_topic_notes") == []
    assert await as_api.run(student, "select 1 from app.words") == []
    # Staff do see them.
    assert await as_api.run(
        bank.admin, "select 1 from app.gd_topic_notes where topic_id = $1", uuid.UUID(topic["id"])
    )


async def test_students_cannot_write_the_banks_at_the_database(world: World, as_api: AsApi) -> None:
    student = await world.student()
    for query in (
        "insert into app.gd_topics (title, category) values ('x', 'y')",
        "insert into app.words (word, part_of_speech, meaning, example) "
        "values ('x', 'noun', 'm', 'e')",
        "insert into app.practice_sets (kind, title) values ('parajumble', 'x')",
    ):
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await as_api.run(student, query)
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(student, "select app.add_words('[]'::jsonb)")


async def test_a_trainer_cannot_delete_bank_rows_at_the_database(
    client: httpx.AsyncClient, world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    bank = await make_bank(client, world)
    trainer = await world.user("trainer")
    topic = await bank.topic()
    word = await bank.word()
    await as_api.run(trainer, "delete from app.gd_topics where id = $1", uuid.UUID(topic["id"]))
    await as_api.run(trainer, "delete from app.words where id = $1", uuid.UUID(word["id"]))
    assert await admin_db.fetchval(
        "select count(*) from app.gd_topics where id = $1", uuid.UUID(topic["id"])
    )
    assert await admin_db.fetchval(
        "select count(*) from app.words where id = $1", uuid.UUID(word["id"])
    )
