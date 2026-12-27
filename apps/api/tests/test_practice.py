"""Practice sets: staff authoring, the two-call student flow, and attacks on it."""

from __future__ import annotations

import asyncio
import json
import time
import uuid
from collections.abc import AsyncIterator
from typing import Any

import asyncpg
import httpx
import pytest
import pytest_asyncio

from app.modules.staff_practice import parse_parajumble_paste, parse_rc_paste
from tests.conftest import Actor, AsApi, World
from tests.helpers_content import (
    API,
    SETS,
    Bank,
    correct_answers,
    make_bank,
    pj_question,
    rc_question,
    ready_student,
    restore_features,  # noqa: F401  (fixture)
    set_feature,
)
from tests.helpers_people import audit_actions, on_other_device


@pytest_asyncio.fixture(autouse=True)
async def _features(restore_features: None) -> AsyncIterator[None]:  # noqa: F811
    yield


def start_path(set_id: str) -> str:
    return f"{API}/practice/sets/{set_id}/start"


def submit_path(attempt_id: str) -> str:
    return f"{API}/practice/attempts/{attempt_id}/submit"


async def start(client: httpx.AsyncClient, actor: Actor, set_id: str) -> httpx.Response:
    return await client.post(start_path(set_id), headers=actor.headers)


async def submit(
    client: httpx.AsyncClient, actor: Actor, attempt_id: str, answers: dict[str, Any]
) -> httpx.Response:
    return await client.post(
        submit_path(attempt_id), json={"answers": answers}, headers=actor.headers
    )


async def cat_set(bank: Bank, **kwargs: Any) -> dict[str, Any]:
    return await bank.rc_set(track="cat", **kwargs)


# --- Staff ---------------------------------------------------------------------


async def test_a_reading_set_is_a_draft_until_it_has_three_to_eight_questions(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    draft = await bank.rc_set(published=False, questions=2)
    assert draft["is_published"] is False and draft["question_count"] == 2
    path = f"{SETS}/{draft['id']}"

    early = await client.put(
        f"{path}/published", json={"is_published": True}, headers=bank.admin.headers
    )
    assert early.status_code == 409
    assert early.json()["error"]["code"] == "practice_set_not_ready"

    nine = await client.put(
        f"{path}/questions",
        json={"rc": [rc_question(i) for i in range(9)]},
        headers=bank.admin.headers,
    )
    assert nine.status_code == 422

    await bank.put(f"{path}/questions", {"rc": [rc_question(i) for i in range(3)]})
    published = await bank.put(f"{path}/published", {"is_published": True})
    assert published["is_published"] is True

    too_few = await client.put(
        f"{path}/questions", json={"rc": [rc_question(1)]}, headers=bank.admin.headers
    )
    assert too_few.status_code == 409
    assert too_few.json()["error"]["code"] == "practice_set_too_small"
    assert (await client.get(path, headers=bank.admin.headers)).json()["question_count"] == 3
    actions = set(await audit_actions(world, bank.admin))
    assert {
        "practice_set.created",
        "practice_set.questions_saved",
        "practice_set.published",
    } <= actions


async def test_creating_a_set_can_never_publish_it_or_change_its_kind(
    client: httpx.AsyncClient, world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    bank = await make_bank(client, world)
    refused = await client.post(
        SETS,
        json={"kind": "parajumble", "title": "X", "is_published": True},
        headers=bank.admin.headers,
    )
    assert refused.status_code == 422

    draft = await bank.pj_set(published=False, questions=0)
    set_id = uuid.UUID(draft["id"])
    # Straight at the database, as the API role: the flag and the kind do not move.
    await as_api.run(
        bank.admin, "update app.practice_sets set is_published = true where id = $1", set_id
    )
    row = await admin_db.fetchrow(
        "select is_published, kind::text from app.practice_sets where id = $1", set_id
    )
    assert row is not None and row["is_published"] is False and row["kind"] == "parajumble"


async def test_a_parajumble_is_stored_shuffled_and_staff_see_the_correct_order(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    made = await bank.pj_set(questions=5)
    assert made["question_count"] == 5
    for index, question in enumerate(made["questions"], start=1):
        entered = pj_question(index)["sentences"]
        assert question["sentences"] == entered
        assert sorted(question["options"]) == sorted(entered)
        assert question["options"] != entered, "the display order must not be the answer"
        assert [question["options"][i] for i in question["correct_order"]] == entered
        assert question["correct_index"] is None


async def test_parajumble_and_reading_questions_cannot_be_mixed(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    rc = await bank.rc_set(published=False, questions=0)
    wrong = await client.put(
        f"{SETS}/{rc['id']}/questions",
        json={"parajumble": [pj_question(1)]},
        headers=bank.admin.headers,
    )
    assert wrong.status_code == 422
    repeated = await client.put(
        f"{SETS}/{(await bank.pj_set(published=False, questions=0))['id']}/questions",
        json={"parajumble": [{"sentences": ["Same.", "same.", "Other.", "Third."]}]},
        headers=bank.admin.headers,
    )
    assert repeated.status_code == 422


async def test_questions_can_be_pasted_in_bulk(client: httpx.AsyncClient, world: World) -> None:
    bank = await make_bank(client, world)
    rc = await bank.rc_set(published=False, questions=1)
    text = """
Q: Why were the farmers waiting?
A) For seed
B) For rain
C) For loans
D) For buyers
Answer: B
Explanation: The monsoon was late.

Q: What is the tone of the passage?
A. Anxious
B. Joyful
C. Angry
D. Playful
Answer: a
"""
    dry = await client.post(
        f"{SETS}/{rc['id']}/questions/paste",
        json={"text": text, "dry_run": True},
        headers=bank.admin.headers,
    )
    assert dry.status_code == 200, dry.text
    assert dry.json()["parsed"] == 2 and dry.json()["set"]["question_count"] == 1

    done = await client.post(
        f"{SETS}/{rc['id']}/questions/paste", json={"text": text}, headers=bank.admin.headers
    )
    assert done.status_code == 200, done.text
    questions = done.json()["set"]["questions"]
    assert done.json()["added"] == 2 and len(questions) == 3
    assert questions[1]["options"] == ["For seed", "For rain", "For loans", "For buyers"]
    assert questions[1]["correct_index"] == 1
    assert questions[1]["explanation"] == "The monsoon was late."
    assert questions[2]["correct_index"] == 0

    pj = await bank.pj_set(published=False, questions=0)
    pasted = await client.post(
        f"{SETS}/{pj['id']}/questions/paste",
        json={
            "text": "1. First it rained.\n2. Then the river rose.\n3. So the bridge closed.\n"
            "4. Finally the school shut.\nExplanation: Cause, then effects."
        },
        headers=bank.admin.headers,
    )
    assert pasted.status_code == 200, pasted.text
    only = pasted.json()["set"]["questions"][0]
    assert only["sentences"][0] == "First it rained." and len(only["options"]) == 4


async def test_a_bad_paste_adds_nothing_and_names_the_line(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    rc = await bank.rc_set(published=False, questions=0)
    text = "Q: Good?\nA) a\nB) b\nC) c\nD) d\nAnswer: A\n\nQ: No answer?\nA) a\nB) b\nC) c\nD) d\n"
    response = await client.post(
        f"{SETS}/{rc['id']}/questions/paste", json={"text": text}, headers=bank.admin.headers
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "practice_paste_invalid"
    assert response.json()["error"]["details"][0]["field"] == "line 8"
    detail = await client.get(f"{SETS}/{rc['id']}", headers=bank.admin.headers)
    assert detail.json()["question_count"] == 0


def test_the_question_paste_parsers_are_linear() -> None:
    hostile = ("Q:" + " " * 2000 + "\n") * 40 + ("1." + "." * 2000 + "\n") * 40 + "A)" * 1000
    started = time.perf_counter()
    for parser in (parse_rc_paste, parse_parajumble_paste):
        questions, errors = parser(hostile)
        assert not questions and errors
    assert time.perf_counter() - started < 1.0


async def test_staff_see_attempts_and_the_average_without_their_own_previews(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    made = await cat_set(bank, questions=4)
    key = correct_answers(made)
    first, second = await ready_student(client, world), await ready_student(client, world)

    attempt = (await start(client, first, made["id"])).json()
    await submit(client, first, attempt["attempt_id"], key)  # 4 of 4
    attempt = (await start(client, second, made["id"])).json()
    half = dict(list(key.items())[:2])
    await submit(client, second, attempt["attempt_id"], half)  # 2 of 4
    preview = (await start(client, bank.admin, made["id"])).json()
    await submit(client, bank.admin, preview["attempt_id"], {})  # staff: not counted

    listed = await client.get(SETS, params={"track": "cat"}, headers=bank.admin.headers)
    row = next(s for s in listed.json()["items"] if s["id"] == made["id"])
    assert row["attempt_count"] == 2 and row["students_attempted"] == 2
    assert row["average_percent"] == 75
    assert "questions" not in row and "passage" not in row


# --- The student flow ----------------------------------------------------------


async def test_start_gives_questions_without_keys_and_submit_scores_and_explains(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    made = await cat_set(bank, questions=3)
    key = correct_answers(made)
    student = await ready_student(client, world)

    started = await start(client, student, made["id"])
    assert started.status_code == 200, started.text
    attempt = started.json()
    assert attempt["is_new"] is True and attempt["deadline_at"] is None
    assert attempt["passage"].startswith("The monsoon")
    assert [set(q) for q in attempt["questions"]] == [{"id", "position", "prompt", "options"}] * 3
    raw = started.text
    assert "correct" not in raw and "explanation" not in raw and "Because of line" not in raw

    ids = [q["id"] for q in attempt["questions"]]
    answers = {ids[0]: key[ids[0]], ids[1]: (key[ids[1]] + 1) % 4}
    done = await submit(client, student, attempt["attempt_id"], answers)
    assert done.status_code == 200, done.text
    result = done.json()
    assert (result["score"], result["total"], result["timed_out"]) == (1, 3, False)
    assert [i["is_correct"] for i in result["items"]] == [True, False, False]
    assert [i["selected"] for i in result["items"]] == [answers[ids[0]], answers[ids[1]], None]
    assert all(i["correct_index"] == key[i["question_id"]] for i in result["items"])
    assert result["items"][0]["explanation"] == "Because of line 1."


async def test_a_parajumble_is_right_only_in_the_exact_order(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    made = await bank.pj_set(questions=5)
    key = correct_answers(made)
    student = await ready_student(client, world)
    attempt = (await start(client, student, made["id"])).json()
    assert all(q["prompt"] == "" and len(q["options"]) == 4 for q in attempt["questions"])

    ids = [q["id"] for q in attempt["questions"]]
    answers = {
        ids[0]: key[ids[0]],
        ids[1]: list(reversed(key[ids[1]])),
        ids[2]: key[ids[2]][:3],
        ids[3]: 0,
    }
    result = (await submit(client, student, attempt["attempt_id"], answers)).json()
    assert result["score"] == 1 and result["total"] == 5
    assert [i["is_correct"] for i in result["items"]] == [True, False, False, False, False]
    assert result["items"][1]["correct_order"] == key[ids[1]]


async def test_a_second_start_resumes_and_a_start_after_submit_is_a_retake(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    bank = await make_bank(client, world)
    made = await cat_set(bank)
    student = await ready_student(client, world)

    first = (await start(client, student, made["id"])).json()
    again = (await start(client, student, made["id"])).json()
    assert again["attempt_id"] == first["attempt_id"] and again["is_new"] is False

    await submit(client, student, first["attempt_id"], correct_answers(made))
    retake = (await start(client, student, made["id"])).json()
    assert retake["attempt_id"] != first["attempt_id"] and retake["is_new"] is True
    await submit(client, student, retake["attempt_id"], {})

    rows = await admin_db.fetch(
        "select score from app.practice_attempts where user_id = $1 order by started_at",
        student.id,
    )
    assert [r["score"] for r in rows] == [3, 0], "every attempt is kept"


async def test_many_starts_at_once_open_one_attempt(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    bank = await make_bank(client, world)
    made = await cat_set(bank)
    student = await ready_student(client, world)
    responses = await asyncio.gather(*(start(client, student, made["id"]) for _ in range(8)))
    assert {r.status_code for r in responses} == {200}
    assert len({r.json()["attempt_id"] for r in responses}) == 1
    assert sum(r.json()["is_new"] for r in responses) == 1
    assert (
        await admin_db.fetchval(
            "select count(*) from app.practice_attempts where user_id = $1", student.id
        )
        == 1
    )


async def test_submitting_again_returns_the_first_result_and_ignores_new_answers(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    made = await cat_set(bank)
    student = await ready_student(client, world)
    attempt = (await start(client, student, made["id"])).json()

    first = (await submit(client, student, attempt["attempt_id"], {})).json()
    assert first["score"] == 0
    # Now that the key is known, send it: the stored answers still decide.
    second = (await submit(client, student, attempt["attempt_id"], correct_answers(made))).json()
    assert second["score"] == 0 and second["submitted_at"] == first["submitted_at"]
    assert all(i["selected"] is None for i in second["items"])


async def test_an_open_attempt_gets_no_key_once_the_set_is_withdrawn(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    bank = await make_bank(client, world)
    made = await cat_set(bank)
    student = await ready_student(client, world)
    open_attempt = (await start(client, student, made["id"])).json()
    done = (await start(client, await ready_student(client, world), made["id"])).json()
    assert done["attempt_id"] != open_attempt["attempt_id"]

    # Staff take the set back while one attempt is still open.
    await admin_db.execute(
        "update app.practice_sets set is_published = false where id = $1", made["id"]
    )
    try:
        refused = await submit(client, student, open_attempt["attempt_id"], correct_answers(made))
        assert refused.status_code == 404
        assert "explanation" not in refused.text and "correct_index" not in refused.text
        assert await admin_db.fetchval(
            "select submitted_at is null from app.practice_attempts where id = $1",
            open_attempt["attempt_id"],
        )
    finally:
        await admin_db.execute(
            "update app.practice_sets set is_published = true where id = $1", made["id"]
        )
    # Published again, the same attempt can be finished.
    again = await submit(client, student, open_attempt["attempt_id"], correct_answers(made))
    assert again.status_code == 200 and again.json()["score"] == again.json()["total"]


async def test_the_time_limit_is_kept_by_the_server(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    bank = await make_bank(client, world)
    made = await cat_set(bank, time_limit_minutes=10)
    key = correct_answers(made)
    student = await ready_student(client, world)

    attempt = (await start(client, student, made["id"])).json()
    assert attempt["time_limit_minutes"] == 10 and 590 <= attempt["remaining_seconds"] <= 600
    # A client-set clock is refused outright.
    refused = await client.post(
        start_path(made["id"]),
        json={"deadline_at": "2099-01-01T00:00:00Z"},
        headers=student.headers,
    )
    assert refused.status_code == 422
    refused = await client.post(
        submit_path(attempt["attempt_id"]),
        json={"answers": key, "time_seconds": 1, "score": 3},
        headers=student.headers,
    )
    assert refused.status_code == 422

    # Eleven minutes pass.
    await admin_db.execute(
        "update app.practice_attempts set started_at = started_at - interval '11 minutes', "
        "deadline_at = deadline_at - interval '11 minutes' where id = $1",
        uuid.UUID(attempt["attempt_id"]),
    )
    late = (await submit(client, student, attempt["attempt_id"], key)).json()
    assert late["timed_out"] is True and late["score"] == 0
    assert late["time_seconds"] == 600, "time taken never exceeds the limit"

    # Inside the thirty seconds of grace the answers still count.
    retake = (await start(client, student, made["id"])).json()
    await admin_db.execute(
        "update app.practice_attempts set started_at = started_at - interval '610 seconds', "
        "deadline_at = deadline_at - interval '610 seconds' where id = $1",
        uuid.UUID(retake["attempt_id"]),
    )
    graced = (await submit(client, student, retake["attempt_id"], key)).json()
    assert graced["timed_out"] is False and graced["score"] == 3


async def test_an_open_attempt_that_ran_out_is_closed_and_a_new_one_starts(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    bank = await make_bank(client, world)
    made = await cat_set(bank, time_limit_minutes=5)
    student = await ready_student(client, world)
    stale = (await start(client, student, made["id"])).json()
    await admin_db.execute(
        "update app.practice_attempts set started_at = started_at - interval '1 hour', "
        "deadline_at = deadline_at - interval '1 hour' where id = $1",
        uuid.UUID(stale["attempt_id"]),
    )
    fresh = (await start(client, student, made["id"])).json()
    assert fresh["attempt_id"] != stale["attempt_id"] and fresh["remaining_seconds"] >= 290
    row = await admin_db.fetchrow(
        "select score, timed_out from app.practice_attempts where id = $1",
        uuid.UUID(stale["attempt_id"]),
    )
    assert row is not None and row["score"] == 0 and row["timed_out"] is True


@pytest.mark.parametrize(
    "answers",
    [
        {"not-a-uuid": 1},
        {str(uuid.uuid4()): "1"},
        {str(uuid.uuid4()): {"index": 1}},
        {str(uuid.uuid4()): [0, "1"]},
        {str(uuid.uuid4()): 1.5},
    ],
)
async def test_answers_of_the_wrong_shape_are_refused(
    client: httpx.AsyncClient, world: World, answers: dict[str, Any]
) -> None:
    bank = await make_bank(client, world)
    made = await cat_set(bank)
    student = await ready_student(client, world)
    attempt = (await start(client, student, made["id"])).json()
    response = await submit(client, student, attempt["attempt_id"], answers)
    assert response.status_code == 422, response.text


async def test_answers_for_other_questions_are_ignored_not_stored(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    bank = await make_bank(client, world)
    made, other = await cat_set(bank), await cat_set(bank)
    student = await ready_student(client, world)
    attempt = (await start(client, student, made["id"])).json()
    result = (await submit(client, student, attempt["attempt_id"], correct_answers(other))).json()
    assert result["score"] == 0
    stored = await admin_db.fetchval(
        "select answers from app.practice_attempts where id = $1", uuid.UUID(attempt["attempt_id"])
    )
    assert json.loads(stored) == {}


# --- Attacks -------------------------------------------------------------------


async def test_signed_out_callers_get_nothing(client: httpx.AsyncClient) -> None:
    for path in (start_path(str(uuid.uuid4())), submit_path(str(uuid.uuid4()))):
        response = await client.post(path, json={})
        assert response.status_code == 401


async def test_a_draft_a_general_set_and_a_missing_set_all_look_the_same(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    draft = await cat_set(bank, published=False)
    general = await bank.rc_set(track="general")  # published, but on no board
    student = await ready_student(client, world)
    bodies = []
    for set_id in (draft["id"], general["id"], str(uuid.uuid4())):
        response = await start(client, student, set_id)
        assert response.status_code == 404
        body = response.json()["error"]
        bodies.append((body["code"], body["message"]))
    assert len(set(bodies)) == 1


async def test_users_who_are_not_enrolled_and_students_with_the_feature_off_are_refused(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    bank = await make_bank(client, world)
    made = await cat_set(bank)
    general_user = await world.user("user")
    assert (await start(client, general_user, made["id"])).status_code == 403

    expired = await world.student(access_days=-3)
    await world.register_device(client, expired)
    assert (await start(client, expired, made["id"])).status_code == 403

    student = await ready_student(client, world)
    attempt = (await start(client, student, made["id"])).json()
    await set_feature(admin_db, "cat_corner", "coming_soon")
    # The notice board is still on, so the caller passes the first gate; the
    # set itself is no longer open to them.
    assert (await start(client, student, made["id"])).status_code == 404
    await set_feature(admin_db, "notice_board", "coming_soon")
    off = await start(client, student, made["id"])
    assert off.status_code == 403 and off.json()["error"]["code"] == "feature_not_available"
    off = await submit(client, student, attempt["attempt_id"], {})
    assert off.status_code == 403


async def test_a_blocked_student_is_refused(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    bank = await make_bank(client, world)
    made = await cat_set(bank)
    student = await ready_student(client, world)
    attempt = (await start(client, student, made["id"])).json()
    await admin_db.execute("update app.profiles set status = 'blocked' where id = $1", student.id)
    for response in (
        await start(client, student, made["id"]),
        await submit(client, student, attempt["attempt_id"], {}),
    ):
        assert response.status_code == 403
        assert response.json()["error"]["code"] == "account_blocked"


async def test_a_student_on_another_device_is_refused(
    client: httpx.AsyncClient, world: World
) -> None:
    bank = await make_bank(client, world)
    made = await cat_set(bank)
    student = await ready_student(client, world)
    response = await start(client, on_other_device(student), made["id"])
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "device_not_current"


async def test_another_students_attempt_cannot_be_submitted_or_read(
    client: httpx.AsyncClient, world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    bank = await make_bank(client, world)
    made = await cat_set(bank)
    owner, thief = await ready_student(client, world), await ready_student(client, world)
    attempt = (await start(client, owner, made["id"])).json()

    stolen = await submit(client, thief, attempt["attempt_id"], correct_answers(made))
    assert stolen.status_code == 404
    assert (
        await admin_db.fetchval(
            "select submitted_at from app.practice_attempts where id = $1",
            uuid.UUID(attempt["attempt_id"]),
        )
        is None
    )
    assert await as_api.run(thief, "select 1 from app.practice_attempts") == []
    assert len(await as_api.run(owner, "select 1 from app.practice_attempts")) == 1


async def test_keys_and_questions_are_invisible_to_students_at_the_database(
    client: httpx.AsyncClient, world: World, as_api: AsApi
) -> None:
    bank = await make_bank(client, world)
    made = await cat_set(bank)
    student = await ready_student(client, world)
    await start(client, student, made["id"])

    assert await as_api.run(student, "select 1 from app.practice_answer_keys") == []
    assert await as_api.run(student, "select 1 from app.practice_questions") == []
    # The set itself is visible because the CAT corner is open to the student.
    visible = await as_api.run(
        student, "select 1 from app.practice_sets where id = $1", uuid.UUID(made["id"])
    )
    assert len(visible) == 1


async def test_students_cannot_write_attempts_or_scores_at_the_database(
    client: httpx.AsyncClient, world: World, as_api: AsApi
) -> None:
    bank = await make_bank(client, world)
    made = await cat_set(bank)
    student = await ready_student(client, world)
    attempt = (await start(client, student, made["id"])).json()
    for query, args in (
        (
            "insert into app.practice_attempts (set_id, user_id) values ($1, $2)",
            (uuid.UUID(made["id"]), student.id),
        ),
        (
            "update app.practice_attempts set score = 99 where id = $1",
            (uuid.UUID(attempt["attempt_id"]),),
        ),
        (
            "select app.finalize_practice_attempt($1, '{}'::jsonb)",
            (uuid.UUID(attempt["attempt_id"]),),
        ),
        ("select app.publish_practice_set($1, true)", (uuid.UUID(made["id"]),)),
        ("select app.save_practice_questions($1, '[]'::jsonb, true)", (uuid.UUID(made["id"]),)),
    ):
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await as_api.run(student, query, *args)


async def test_start_and_submit_are_rate_limited_per_person(
    client: httpx.AsyncClient, world: World, app: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    limit = 4  # the test settings allow 100,000; production allows 10
    monkeypatch.setattr(app.state.sensitive_limiter, "limit", limit)
    bank = await make_bank(client, world)
    made = await cat_set(bank)
    student = await ready_student(client, world)
    for _ in range(limit):
        assert (await start(client, student, made["id"])).status_code == 200
    limited = await start(client, student, made["id"])
    assert limited.status_code == 429 and int(limited.headers["Retry-After"]) >= 1
    # Counted per person and per action.
    other = await ready_student(client, world)
    assert (await start(client, other, made["id"])).status_code == 200
    nowhere = await submit(client, student, str(uuid.uuid4()), {})
    assert nowhere.status_code == 404
