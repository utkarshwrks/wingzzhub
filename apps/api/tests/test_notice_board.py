"""The notice board: weekly boards built by staff, read by students."""

from __future__ import annotations

import asyncio
import datetime as dt
import uuid
from collections.abc import AsyncIterator
from typing import Any

import asyncpg
import httpx
import pytest
import pytest_asyncio

from tests.conftest import Actor, AsApi, World
from tests.helpers_content import (
    API,
    BOARDS,
    GD,
    SETS,
    WORDS,
    Bank,
    clear_boards,
    correct_answers,
    make_bank,
    ready_student,
    restore_features,  # noqa: F401  (fixture)
    set_feature,
    this_monday,
)
from tests.helpers_people import audit_actions, on_other_device

BOARD = f"{API}/notice-board"
WEEK = dt.timedelta(days=7)


@pytest_asyncio.fixture(autouse=True)
async def _clean(
    admin_db: asyncpg.Pool[Any],
    restore_features: None,  # noqa: F811
) -> AsyncIterator[None]:
    await clear_boards(admin_db)
    yield
    await clear_boards(admin_db)


def week_path(week: dt.date) -> str:
    return f"{BOARDS}/{week.isoformat()}"


async def publish(client: httpx.AsyncClient, admin: Actor, week: dt.date) -> httpx.Response:
    return await client.put(
        f"{week_path(week)}/published", json={"is_published": True}, headers=admin.headers
    )


async def save(
    bank: Bank,
    week: dt.date,
    topics: list[dict[str, Any]],
    sets: list[dict[str, Any]],
    words: list[dict[str, Any]],
) -> httpx.Response:
    return await bank.client.put(
        week_path(week),
        json={
            "gd_topic_ids": [t["id"] for t in topics],
            "rc_set_ids": [s["id"] for s in sets],
            "word_ids": [w["id"] for w in words],
        },
        headers=bank.admin.headers,
    )


# --- Staff ---------------------------------------------------------------------


async def test_a_board_is_a_draft_until_published_and_needs_every_part(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    monday = await this_monday(world.db)
    topic, rc = await bank.topic(), await bank.rc_set()
    words = await bank.words(10)

    empty = await client.get(week_path(monday), headers=bank.admin.headers)
    assert empty.status_code == 200
    assert empty.json()["id"] is None and empty.json()["problem"] == "the board is empty"

    short = await save(bank, monday, [topic], [rc], words[:9])
    assert short.status_code == 200, short.text
    assert short.json()["is_published"] is False
    assert short.json()["problem"] == "a board needs 10 to 30 words"
    early = await publish(client, bank.admin, monday)
    assert early.status_code == 409
    assert early.json()["error"]["code"] == "notice_board_not_ready"

    full = await save(bank, monday, [topic], [rc], words)
    assert full.json()["problem"] is None
    done = await publish(client, bank.admin, monday)
    assert done.status_code == 200, done.text
    board = done.json()
    assert board["is_published"] is True and board["published_at"] is not None
    assert [w["id"] for w in board["words"]] == [w["id"] for w in words]
    actions = set(await audit_actions(world, bank.admin))
    assert {"notice_board.saved", "notice_board.published"} <= actions


async def test_publishing_refuses_a_board_with_an_unpublished_part(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    monday = await this_monday(world.db)
    words = await bank.words(10)
    for topic_published, set_published, word_published in (
        (False, True, True),
        (True, False, True),
        (True, True, False),
    ):
        topic = await bank.topic(published=topic_published)
        rc = await bank.rc_set(published=set_published)
        extra = await bank.word(published=word_published)
        saved = await save(bank, monday, [topic], [rc], [*words[:9], extra])
        assert saved.status_code == 200, saved.text
        assert "must be published" in saved.json()["problem"]
        refused = await publish(client, bank.admin, monday)
        assert refused.status_code == 409, (topic_published, set_published, word_published)
    assert (await client.get(week_path(monday), headers=bank.admin.headers)).json()[
        "is_published"
    ] is False


async def test_a_published_board_cannot_be_edited_into_an_unready_one(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    monday = await this_monday(world.db)
    board = await bank.board(monday)
    refused = await client.put(
        week_path(monday),
        json={
            "gd_topic_ids": [],
            "rc_set_ids": [s["id"] for s in board["rc_sets"]],
            "word_ids": [w["id"] for w in board["words"]],
        },
        headers=bank.admin.headers,
    )
    assert refused.status_code == 409
    after = (await client.get(week_path(monday), headers=bank.admin.headers)).json()
    assert len(after["gd_topics"]) == 1, "the refused change left the board as it was"


@pytest.mark.parametrize("what", ["tuesday", "parajumble", "unknown", "repeat", "too_many", "far"])
async def test_what_a_board_will_not_take(
    client: httpx.AsyncClient, world: World, what: str
) -> None:
    bank = await make_bank(client, world)
    monday = await this_monday(world.db)
    topic, rc = await bank.topic(), await bank.rc_set()
    body: dict[str, Any] = {"gd_topic_ids": [topic["id"]], "rc_set_ids": [rc["id"]], "word_ids": []}
    week = monday
    expected = 422
    if what == "tuesday":
        week, expected = monday + dt.timedelta(days=1), 404
    elif what == "parajumble":
        body["rc_set_ids"] = [(await bank.pj_set())["id"]]
    elif what == "unknown":
        body["gd_topic_ids"] = [str(uuid.uuid4())]
    elif what == "repeat":
        body["rc_set_ids"] = [rc["id"], rc["id"]]
    elif what == "too_many":
        body["gd_topic_ids"] = [topic["id"]] + [str(uuid.uuid4()) for _ in range(5)]
    elif what == "far":
        week = monday + 60 * WEEK
    response = await client.put(week_path(week), json=body, headers=bank.admin.headers)
    assert response.status_code == expected, response.text


async def test_trainers_build_boards_and_only_admins_delete_them(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    trainer = await world.user("trainer")
    monday = await this_monday(world.db)
    await bank.board(monday, published=False)

    assert (await publish(client, trainer, monday)).status_code == 200
    listed = await client.get(BOARDS, headers=trainer.headers)
    assert listed.status_code == 200
    assert listed.json()["current_week"] == monday.isoformat()
    assert [b["week_start"] for b in listed.json()["items"]] == [monday.isoformat()]
    assert listed.json()["items"][0]["word_count"] == 10

    assert (await client.delete(week_path(monday), headers=trainer.headers)).status_code == 403
    assert (await client.delete(week_path(monday), headers=bank.admin.headers)).status_code == 204
    assert (await client.delete(week_path(monday), headers=bank.admin.headers)).status_code == 404


async def test_a_bank_item_on_a_board_cannot_be_deleted_from_under_it(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    monday = await this_monday(world.db)
    board = await bank.board(monday)
    for path, code in (
        (f"{GD}/{board['gd_topics'][0]['id']}", "gd_topic_in_use"),
        (f"{SETS}/{board['rc_sets'][0]['id']}", "practice_set_in_use"),
        (f"{WORDS}/{board['words'][0]['id']}", "word_in_use"),
    ):
        response = await client.delete(path, headers=bank.admin.headers)
        assert response.status_code == 409 and response.json()["error"]["code"] == code


async def test_two_publishes_at_once_leave_one_consistent_board(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    monday = await this_monday(world.db)
    await bank.board(monday, published=False)
    responses = await asyncio.gather(*(publish(client, bank.admin, monday) for _ in range(5)))
    assert {r.status_code for r in responses} == {200}
    assert len({r.json()["published_at"] for r in responses}) == 1


# --- Students ------------------------------------------------------------------


async def test_students_see_this_weeks_board_in_three_blocks(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    monday = await this_monday(world.db)
    made = await bank.board(monday, topics=2, sets=1, words=12)
    student = await ready_student(client, world)

    response = await client.get(BOARD, headers=student.headers)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["current_week"] == body["week_start"] == monday.isoformat()
    board = body["board"]
    assert [t["id"] for t in board["gd_topics"]] == [t["id"] for t in made["gd_topics"]]
    assert set(board["gd_topics"][0]) == {"id", "title", "category"}
    assert set(board["rc_sets"][0]) == {
        "id", "title", "level", "track", "time_limit_minutes", "question_count", "best_percent",
    }  # fmt: skip
    assert board["rc_sets"][0]["question_count"] == 3
    assert board["rc_sets"][0]["best_percent"] is None
    assert len(board["words"]) == 12
    assert set(board["words"][0]) == {"id", "word", "part_of_speech", "meaning", "example", "level"}
    assert body["weeks"] == [monday.isoformat()] and body["weeks_total"] == 1
    assert "SECRET" not in response.text and "correct" not in response.text


async def test_drafts_and_future_weeks_are_invisible_and_past_weeks_are_the_archive(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    monday = await this_monday(world.db)
    await bank.board(monday - 2 * WEEK)
    await bank.board(monday - WEEK, published=False)
    await bank.board(monday + WEEK)  # published ahead of time
    student = await ready_student(client, world)

    now = (await client.get(BOARD, headers=student.headers)).json()
    assert now["board"] is None
    assert now["weeks"] == [(monday - 2 * WEEK).isoformat()]

    for week in (monday - WEEK, monday + WEEK):
        hidden = await client.get(BOARD, params={"week": week.isoformat()}, headers=student.headers)
        assert hidden.status_code == 200 and hidden.json()["board"] is None

    # Any day of a week names that week.
    past = await client.get(
        BOARD,
        params={"week": (monday - 2 * WEEK + dt.timedelta(days=3)).isoformat()},
        headers=student.headers,
    )
    assert past.json()["week_start"] == (monday - 2 * WEEK).isoformat()
    assert len(past.json()["board"]["words"]) == 10


async def test_a_part_hidden_after_publishing_leaves_the_students_board(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    monday = await this_monday(world.db)
    made = await bank.board(monday, topics=2)
    student = await ready_student(client, world)
    hidden_topic, hidden_word = made["gd_topics"][0]["id"], made["words"][0]["id"]
    for path in (f"{GD}/{hidden_topic}", f"{WORDS}/{hidden_word}"):
        response = await client.patch(
            path, json={"is_published": False}, headers=bank.admin.headers
        )
        assert response.status_code == 200

    board = (await client.get(BOARD, headers=student.headers)).json()["board"]
    assert hidden_topic not in [t["id"] for t in board["gd_topics"]]
    assert hidden_word not in [w["id"] for w in board["words"]] and len(board["words"]) == 9
    gone = await client.get(f"{BOARD}/gd-topics/{hidden_topic}", headers=student.headers)
    assert gone.status_code == 404


async def test_a_gd_topic_page_shows_the_background_and_never_the_trainer_notes(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    monday = await this_monday(world.db)
    made = await bank.board(monday)
    student = await ready_student(client, world)
    topic_id = made["gd_topics"][0]["id"]

    page = await client.get(f"{BOARD}/gd-topics/{topic_id}", headers=student.headers)
    assert page.status_code == 200, page.text
    assert set(page.json()) == {"id", "title", "category", "background", "weeks"}
    assert page.json()["weeks"] == [monday.isoformat()]
    assert "SECRET" not in page.text

    # A published topic that is on no board, a draft and a made-up id look the same.
    loose, draft = await bank.topic(), await bank.topic(published=False)
    for other in (loose["id"], draft["id"], str(uuid.uuid4())):
        response = await client.get(f"{BOARD}/gd-topics/{other}", headers=student.headers)
        assert response.status_code == 404


async def test_a_reading_set_on_the_board_can_be_practised_and_the_best_score_shows(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    bank = await make_bank(client, world)
    monday = await this_monday(world.db)
    made = await bank.board(monday)
    set_id = made["rc_sets"][0]["id"]
    detail = (await client.get(f"{SETS}/{set_id}", headers=bank.admin.headers)).json()
    assert detail["track"] == "general"
    student = await ready_student(client, world)

    started = await client.post(f"{API}/practice/sets/{set_id}/start", headers=student.headers)
    assert started.status_code == 200, started.text
    key = correct_answers(detail)
    two = dict(list(key.items())[:2])
    done = await client.post(
        f"{API}/practice/attempts/{started.json()['attempt_id']}/submit",
        json={"answers": two},
        headers=student.headers,
    )
    assert done.json()["score"] == 2
    board = (await client.get(BOARD, headers=student.headers)).json()["board"]
    assert board["rc_sets"][0]["best_percent"] == 67

    # Off the board again (the board is hidden), the general set closes.
    await client.put(
        f"{week_path(monday)}/published", json={"is_published": False}, headers=bank.admin.headers
    )
    closed = await client.post(f"{API}/practice/sets/{set_id}/start", headers=student.headers)
    assert closed.status_code == 404


# --- Attacks -------------------------------------------------------------------


async def test_who_cannot_read_the_notice_board(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    bank = await make_bank(client, world)
    monday = await this_monday(world.db)
    made = await bank.board(monday)
    topic_path = f"{BOARD}/gd-topics/{made['gd_topics'][0]['id']}"

    for path in (BOARD, topic_path):
        assert (await client.get(path)).status_code == 401

    general_user = await world.user("user")
    expired = await world.student(access_days=-2)
    paused = await world.student(status="paused")
    for actor in (general_user, expired, paused):
        await world.register_device(client, actor)
        for path in (BOARD, topic_path):
            response = await client.get(path, headers=actor.headers)
            assert response.status_code == 403
            assert response.json()["error"]["code"] == "feature_not_available"

    student = await ready_student(client, world)
    other_device = await client.get(BOARD, headers=on_other_device(student).headers)
    assert other_device.status_code == 403
    assert other_device.json()["error"]["code"] == "device_not_current"

    await admin_db.execute("update app.profiles set status = 'blocked' where id = $1", student.id)
    blocked = await client.get(BOARD, headers=student.headers)
    assert blocked.status_code == 403 and blocked.json()["error"]["code"] == "account_blocked"

    off = await ready_student(client, world)
    await set_feature(admin_db, "notice_board", "coming_soon")
    for path in (BOARD, topic_path):
        assert (await client.get(path, headers=off.headers)).status_code == 403


async def test_students_cannot_read_or_write_board_tables_at_the_database(
    client: httpx.AsyncClient, world: World, as_api: AsApi
) -> None:
    bank = await make_bank(client, world)
    monday = await this_monday(world.db)
    made = await bank.board(monday)
    student = await ready_student(client, world)
    for table in (
        "notice_boards",
        "notice_board_gd_topics",
        "notice_board_rc_sets",
        "notice_board_words",
    ):
        assert await as_api.run(student, f"select 1 from app.{table}") == []
    for query, args in (
        ("select app.publish_notice_board($1, false)", (uuid.UUID(made["id"]),)),
        ("select app.save_notice_board($1, '{}', '{}', '{}')", (monday,)),
        ("delete from app.notice_boards where id = $1 returning id", (uuid.UUID(made["id"]),)),
    ):
        try:
            rows = await as_api.run(student, query, *args)
        except asyncpg.InsufficientPrivilegeError:
            continue
        assert rows == [], query
    assert len(await as_api.run(bank.admin, "select 1 from app.notice_boards")) == 1


async def test_the_board_functions_refuse_a_caller_without_the_feature(
    client: httpx.AsyncClient, world: World, as_api: AsApi
) -> None:
    bank = await make_bank(client, world)
    made = await bank.board(await this_monday(world.db))
    general_user = await world.user("user")
    for query, args in (
        ("select app.notice_board()", ()),
        ("select app.notice_gd_topic($1)", (uuid.UUID(made["gd_topics"][0]["id"]),)),
    ):
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await as_api.run(general_user, query, *args)
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await as_api.run(None, query, *args)


async def test_a_trainer_cannot_flip_the_published_flag_at_the_database(
    client: httpx.AsyncClient, world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    bank = await make_bank(client, world)
    monday = await this_monday(world.db)
    made = await bank.board(monday, published=False, words=3)
    trainer = await world.user("trainer")
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(
            trainer,
            "update app.notice_boards set is_published = true where id = $1",
            uuid.UUID(made["id"]),
        )
    assert not await admin_db.fetchval(
        "select is_published from app.notice_boards where id = $1", uuid.UUID(made["id"])
    )


# --- The home page card ----------------------------------------------------------


async def test_the_dashboard_carries_this_weeks_topics_in_the_same_statement(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    bank = await make_bank(client, world)
    monday = await this_monday(world.db)
    student = await ready_student(client, world)
    dashboard = f"{API}/me/dashboard"

    before = (await client.get(dashboard, headers=student.headers)).json()
    assert before["topics_of_week"] is None

    made = await bank.board(monday, topics=2, words=11)
    response = await client.get(dashboard, headers=student.headers)
    card = response.json()["topics_of_week"]
    assert card["week_start"] == monday.isoformat() and card["word_count"] == 11
    assert [t["id"] for t in card["gd_topics"]] == [t["id"] for t in made["gd_topics"]]
    assert set(card["gd_topics"][0]) == set(card["rc_sets"][0]) == {"id", "title"}
    assert "SECRET" not in response.text
    # No extra trip for the card: caller, dashboard, and the transaction's own two.
    assert 'desc="4 round trips"' in response.headers["Server-Timing"]

    general_user = await world.user("user")
    await world.register_device(client, general_user)
    assert (await client.get(dashboard, headers=general_user.headers)).json()[
        "topics_of_week"
    ] is None
    await set_feature(admin_db, "notice_board", "coming_soon")
    assert (await client.get(dashboard, headers=student.headers)).json()["topics_of_week"] is None
