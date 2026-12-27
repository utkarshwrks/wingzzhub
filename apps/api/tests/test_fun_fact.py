"""Fun Fact: rounds scored by the database, answers never sent before a submit,
points for the first five rounds of a day, a daily cap, and a weekly top 10."""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncIterator
from typing import Any
from uuid import UUID

import asyncpg
import httpx
import pytest
import pytest_asyncio

from tests.conftest import Actor, AsApi, World
from tests.helpers_content import (
    API,
    clear_boards,
    make_bank,
    ready_student,
    restore_features,  # noqa: F401  (fixture)
    set_feature,
    this_monday,
)
from tests.helpers_people import on_other_device

HOME = f"{API}/fun-fact"
ROUNDS = f"{API}/fun-fact/rounds"
GAMES = ("meaning_match", "fill_blank", "scramble")
WORDS = [
    ("candid", "honest and direct", "She gave a candid answer."),
    ("frugal", "careful with money", "He is frugal with his salary."),
    ("lucid", "clear and easy to follow", "Her talk was lucid and short."),
    ("novel", "new and unusual", "That is a novel idea."),
    ("placid", "calm and peaceful", "The lake was placid at dawn."),
    ("robust", "strong and healthy", "The plan is robust enough."),
    ("subtle", "not obvious", "There is a subtle change in tone."),
    ("timid", "shy and nervous", "The timid boy spoke at last."),
    ("vivid", "bright and clear", "She has a vivid memory of it."),
    ("wary", "careful about danger", "Be wary of easy promises."),
    ("zeal", "great energy for a cause", "He works with zeal every day."),
    ("brisk", "quick and active", "We took a brisk walk."),
    ("eager", "keen to do something", "They are eager to learn."),
    ("gloomy", "dark and sad", "It was a gloomy morning."),
]


@pytest_asyncio.fixture(autouse=True)
async def _clean(
    admin_db: asyncpg.Pool[Any],
    restore_features: None,  # noqa: F811
) -> AsyncIterator[None]:
    async def wipe() -> None:
        await admin_db.execute("delete from app.game_rounds")
        await clear_boards(admin_db)
        await admin_db.execute("delete from app.words")
        await admin_db.execute(
            "update app.settings set value = 30 where key = 'fun_fact_max_rounds_per_day'"
        )

    await wipe()
    yield
    await wipe()


async def add_words(
    db: asyncpg.Pool[Any], words: list[tuple[str, str, str]], level: str = "basic"
) -> list[UUID]:
    return [
        await db.fetchval(
            "insert into app.words (word, part_of_speech, meaning, example, level, is_published) "
            "values ($1, 'adjective', $2, $3, $4::app.level, true) returning id",
            word,
            meaning,
            example,
            level,
        )
        for word, meaning, example in words
    ]


async def start(
    client: httpx.AsyncClient, actor: Actor, game: str = "meaning_match", mode: str = "all"
) -> httpx.Response:
    return await client.post(ROUNDS, json={"game": game, "mode": mode}, headers=actor.headers)


async def submit(
    client: httpx.AsyncClient, actor: Actor, round_id: str, answers: dict[str, Any]
) -> httpx.Response:
    return await client.post(
        f"{ROUNDS}/{round_id}/submit", json={"answers": answers}, headers=actor.headers
    )


async def key(db: asyncpg.Pool[Any], round_id: str, wrong: int = 0) -> dict[str, Any]:
    """The right answers of a round, read as the database owner; the first
    `wrong` of them replaced by wrong ones."""
    rows = await db.fetch(
        "select position, correct_index, answer from app.game_round_items "
        "where round_id = $1 order by position",
        UUID(round_id),
    )
    answers: dict[str, Any] = {}
    for row in rows:
        right: Any = row["correct_index"] if row["correct_index"] is not None else row["answer"]
        if row["position"] <= wrong:
            right = (right + 1) % 4 if isinstance(right, int) else "wrong"
        answers[str(row["position"])] = right
    return answers


async def play(
    client: httpx.AsyncClient,
    db: asyncpg.Pool[Any],
    actor: Actor,
    game: str = "meaning_match",
    wrong: int = 0,
) -> dict[str, Any]:
    started = await start(client, actor, game)
    assert started.status_code == 200, started.text
    round_id = started.json()["round_id"]
    done = await submit(client, actor, round_id, await key(db, round_id, wrong))
    assert done.status_code == 200, done.text
    result: dict[str, Any] = done.json()
    return result


async def home(client: httpx.AsyncClient, actor: Actor) -> dict[str, Any]:
    response = await client.get(HOME, headers=actor.headers)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


# --- The three games -------------------------------------------------------------


async def test_meaning_match_sends_no_answers_and_the_database_scores(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    await add_words(admin_db, WORDS)
    student = await ready_student(client, world)
    started = await start(client, student)
    assert started.status_code == 200, started.text
    body = started.json()
    assert set(body) == {"round_id", "game", "mode", "total", "started_at", "questions"}
    assert body["total"] == 10 and len(body["questions"]) == 10
    meanings = {w[0]: w[1] for w in WORDS}
    for question in body["questions"]:
        assert set(question) == {"position", "prompt", "options", "scrambled"}
        assert question["scrambled"] is None
        assert len(set(question["options"])) == 4
        assert meanings[question["prompt"]] in question["options"]
    assert len({q["prompt"] for q in body["questions"]}) == 10, "a word is asked once"

    answers = await key(admin_db, body["round_id"], wrong=3)
    done = await submit(client, student, body["round_id"], answers)
    assert done.status_code == 200, done.text
    result = done.json()
    assert (result["score"], result["total"], result["points_earned"]) == (7, 10, 7)
    assert [i["is_correct"] for i in result["items"]] == [False] * 3 + [True] * 7
    first = result["items"][0]
    assert first["options"][first["correct_index"]] == meanings[first["word"]]
    assert first["meaning"] == meanings[first["word"]] and first["word"] in first["example"]


async def test_fill_the_blank_hides_the_word_in_its_sentence(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    await add_words(admin_db, WORDS)
    # A word whose example does not use it as written cannot be asked here.
    await add_words(admin_db, [("art", "creative work", "They start early.")])
    student = await ready_student(client, world)
    body = (await start(client, student, "fill_blank")).json()
    examples = {w[2]: w[0] for w in WORDS}
    for question in body["questions"]:
        assert "_____" in question["prompt"]
        whole = next(e for e in examples if e.replace(examples[e], "_____") == question["prompt"])
        assert examples[whole] in question["options"]
        assert examples[whole] not in question["prompt"]
        assert len(set(question["options"])) == 4
    result = (
        await submit(client, student, body["round_id"], await key(admin_db, body["round_id"]))
    ).json()
    assert result["score"] == 10 and "art" not in {i["word"] for i in result["items"]}


async def test_scramble_mixes_the_letters_and_takes_the_typed_word(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    await add_words(admin_db, WORDS)
    student = await ready_student(client, world)
    body = (await start(client, student, "scramble")).json()
    by_meaning = {w[1]: w[0] for w in WORDS}
    assert body["total"] == 10
    for question in body["questions"]:
        word = by_meaning[question["prompt"]]
        assert question["options"] is None
        assert sorted(question["scrambled"]) == sorted(word) and question["scrambled"] != word
        assert len(word) >= 4, "wary and zeal are long enough, shorter words are left out"
    answers = {
        str(q["position"]): f"  {by_meaning[q['prompt']].upper()} " for q in body["questions"]
    }
    answers["1"] = "nonsense"
    answers.pop("2")
    result = (await submit(client, student, body["round_id"], answers)).json()
    assert result["score"] == 8
    assert result["items"][0]["given"] == "nonsense" and result["items"][1]["given"] is None


# --- Rounds ------------------------------------------------------------------------


async def test_a_double_tap_gets_the_same_round_and_another_game_closes_it(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    await add_words(admin_db, WORDS)
    student = await ready_student(client, world)
    taps = await asyncio.gather(*(start(client, student) for _ in range(5)))
    assert {t.status_code for t in taps} == {200}
    assert len({t.json()["round_id"] for t in taps}) == 1
    first = taps[0].json()
    assert [t.json()["questions"] for t in taps] == [first["questions"]] * 5
    assert (await home(client, student))["open_round"]["round_id"] == first["round_id"]
    assert (await home(client, student))["rounds_today"] == 1

    other = (await start(client, student, "scramble")).json()
    assert other["round_id"] != first["round_id"]
    closed = await submit(
        client, student, first["round_id"], await key(admin_db, first["round_id"])
    )
    assert closed.status_code == 409
    assert closed.json()["error"]["code"] == "fun_fact_round_closed"
    state = await home(client, student)
    assert state["rounds_today"] == 2 and state["points_today"] == 0


async def test_submitting_again_returns_the_first_result(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    await add_words(admin_db, WORDS)
    student = await ready_student(client, world)
    round_id = (await start(client, student)).json()["round_id"]
    first = await submit(client, student, round_id, await key(admin_db, round_id, wrong=10))
    assert first.json()["score"] == 0
    again = await submit(client, student, round_id, await key(admin_db, round_id))
    assert again.status_code == 200 and again.json() == first.json()
    assert (await home(client, student))["points_total"] == 0


@pytest.mark.parametrize(
    "answers",
    [
        {"0": 1},
        {"11": 1},
        {"one": 1},
        {"1": 4},
        {"1": -1},
        {"1": 1.5},
        {"1": [1]},
        {"1": {"index": 1}},
        {"1": "x" * 61},
        {"1": True},
    ],
)
async def test_answers_of_the_wrong_shape_are_refused(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any], answers: dict[str, Any]
) -> None:
    await add_words(admin_db, WORDS)
    student = await ready_student(client, world)
    round_id = (await start(client, student)).json()["round_id"]
    response = await submit(client, student, round_id, answers)
    assert response.status_code == 422, response.text
    for body in ({"answers": {}, "score": 10}, {"game": "meaning_match"}, {}):
        bad = await client.post(f"{ROUNDS}/{round_id}/submit", json=body, headers=student.headers)
        assert bad.status_code == 422
    for body in ({"game": "hangman"}, {"game": "scramble", "mode": "month"}, {"mode": "all"}):
        assert (await client.post(ROUNDS, json=body, headers=student.headers)).status_code == 422
    # A typed word where a choice is wanted is simply wrong.
    typed = await submit(client, student, round_id, {"1": "1"})
    assert typed.status_code == 200 and typed.json()["score"] == 0


async def test_rounds_favour_words_not_seen_and_words_missed(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    await add_words(admin_db, WORDS)  # 14 words
    student = await ready_student(client, world)
    first = await play(client, admin_db, student, wrong=2)
    seen = {i["word"] for i in first["items"]}
    missed = {i["word"] for i in first["items"] if not i["is_correct"]}
    unseen = {w[0] for w in WORDS} - seen
    assert len(unseen) == 4 and len(missed) == 2

    second = await play(client, admin_db, student)
    asked = [i["word"] for i in second["items"]]
    assert set(asked[:4]) == unseen, "words never seen come first"
    assert set(asked[4:6]) == missed, "then the ones last answered wrong"


async def test_a_small_bank_gives_a_shorter_round_or_a_clear_refusal(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await ready_student(client, world)
    empty = await home(client, student)
    assert [g["can_play"] for g in empty["games"]] == [False, False, False]
    for game in GAMES:
        refused = await start(client, student, game)
        assert refused.status_code == 409
        assert refused.json()["error"]["code"] == "fun_fact_not_enough_words"
    assert (await home(client, student))["rounds_today"] == 0, "a refusal uses no round"

    await add_words(admin_db, WORDS[:3])
    assert (await start(client, student)).status_code == 409, "three words give no wrong choices"

    await add_words(admin_db, WORDS[3:6])
    await add_words(admin_db, [("ab", "too short to scramble", "ab is short.")])
    short = await start(client, student)
    assert short.status_code == 200 and short.json()["total"] == 7
    state = {g["game"]: g for g in (await home(client, student))["games"]}
    assert state["meaning_match"]["words"] == 7 and state["scramble"]["words"] == 6
    assert all(g["can_play"] for g in state.values())
    assert not any(g["can_play_week"] for g in state.values())

    # Drafts are not part of any game.
    await admin_db.execute("update app.words set is_published = false")
    assert (await start(client, student, "scramble")).status_code == 409


async def test_this_weeks_words_uses_only_the_board(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    await add_words(admin_db, WORDS)
    student = await ready_student(client, world)
    none = await start(client, student, "meaning_match", "week")
    assert none.status_code == 409
    assert none.json()["error"]["code"] == "fun_fact_no_weekly_words"
    assert (await home(client, student))["has_week_words"] is False

    bank = await make_bank(client, world)
    monday = await this_monday(world.db)
    board = await bank.board(monday, words=10)
    on_board = {w["word"] for w in board["words"]}
    state = await home(client, student)
    assert state["has_week_words"] is True
    by_game = {g["game"]: g for g in state["games"]}
    assert by_game["meaning_match"]["week_words"] == 10 and by_game["fill_blank"]["can_play_week"]
    assert by_game["scramble"]["can_play_week"] is False, "the board's words hold digits"

    started = await start(client, student, "meaning_match", "week")
    assert started.status_code == 200, started.text
    assert started.json()["mode"] == "week"
    assert {q["prompt"] for q in started.json()["questions"]} == on_board
    assert (await start(client, student, "scramble", "week")).status_code == 409

    # A board that is still a draft is not this week's list.
    await client.put(
        f"{API}/staff/notice-boards/{monday.isoformat()}/published",
        json={"is_published": False},
        headers=bank.admin.headers,
    )
    assert (await start(client, student, "fill_blank", "week")).status_code == 409


# --- Points, the cap, the streak and the top 10 ------------------------------------


async def test_only_the_first_five_rounds_of_a_day_earn_points_and_the_cap_stops_play(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    await add_words(admin_db, WORDS)
    await admin_db.execute(
        "update app.settings set value = 7 where key = 'fun_fact_max_rounds_per_day'"
    )
    student = await ready_student(client, world)
    earned = [(await play(client, admin_db, student))["points_earned"] for _ in range(4)]
    assert earned == [10, 10, 10, 10]
    state = await home(client, student)
    assert (state["point_rounds_left"], state["rounds_left"], state["rounds_limit"]) == (1, 3, 7)

    # The fifth round is abandoned: it still used a point round.
    await start(client, student, "meaning_match")
    sixth = await play(client, admin_db, student, "scramble")
    assert sixth["score"] == sixth["total"] and sixth["points_earned"] == 0
    assert (await play(client, admin_db, student))["points_earned"] == 0

    limited = await start(client, student)
    assert limited.status_code == 429
    assert limited.json()["error"]["code"] == "fun_fact_daily_limit"
    state = await home(client, student)
    assert (state["points_today"], state["points_week"], state["points_total"]) == (40, 40, 40)
    assert (state["rounds_today"], state["rounds_left"], state["point_rounds_left"]) == (7, 0, 0)
    assert state["best"] == {"meaning_match": 10, "scramble": sixth["total"]}

    # Yesterday's rounds do not count against today.
    await admin_db.execute(
        "update app.game_rounds set day = day - 1 where user_id = $1", student.id
    )
    assert (await play(client, admin_db, student))["points_earned"] == 10


async def test_the_streak_counts_days_played_in_a_row(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    await add_words(admin_db, WORDS)
    student = await ready_student(client, world)
    assert (await home(client, student))["streak"] == 0

    async def played(days_ago: int) -> None:
        await admin_db.execute(
            "insert into app.game_rounds (user_id, game, day, started_at, submitted_at, score, "
            "total) values ($1, 'scramble', app.today() - $2::integer, "
            "now() - make_interval(days => $2::integer), "
            "now() - make_interval(days => $2::integer), 3, 10)",
            student.id,
            days_ago,
        )

    for days_ago in (1, 2, 4):
        await played(days_ago)
    assert (await home(client, student))["streak"] == 2, "yesterday keeps a streak alive"
    await play(client, admin_db, student)
    assert (await home(client, student))["streak"] == 3
    await admin_db.execute(
        "delete from app.game_rounds where user_id = $1 and day >= app.today() - 1", student.id
    )
    assert (await home(client, student))["streak"] == 0, "a missed day ends it"


async def test_the_weekly_top_ten_shows_names_and_points_and_nothing_else(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    await add_words(admin_db, WORDS)
    me = await ready_student(client, world)
    rival = await ready_student(client, world)
    blocked = await ready_student(client, world)
    trainer = await world.user("trainer")
    await world.register_device(client, trainer)
    await admin_db.execute("update app.profiles set full_name = 'Asha Rao' where id = $1", me.id)
    await admin_db.execute("update app.profiles set full_name = '  ' where id = $1", rival.id)

    await play(client, admin_db, me, wrong=4)  # 6
    await play(client, admin_db, rival)  # 10
    await play(client, admin_db, rival, wrong=1)  # 9
    await play(client, admin_db, blocked)
    await play(client, admin_db, trainer)
    await admin_db.execute("update app.profiles set status = 'blocked' where id = $1", blocked.id)
    # Last week's points are last week's.
    await admin_db.execute(
        "insert into app.game_rounds (user_id, game, day, started_at, submitted_at, score, total) "
        "values ($1, 'scramble', app.week_start(app.today()) - 1, now() - interval '8 days', "
        "now() - interval '8 days', 10, 10)",
        me.id,
    )

    response = await client.get(HOME, headers=me.headers)
    board = response.json()["leaderboard"]
    assert board == [
        {"rank": 1, "display_name": "Student", "points": 19, "is_me": False},
        {"rank": 2, "display_name": "Asha Rao", "points": 6, "is_me": True},
    ]
    assert response.json()["points_total"] == 16 and response.json()["points_week"] == 6
    for secret in (str(rival.id), str(me.id), "@"):
        assert secret not in response.text
    assert 'desc="4 round trips"' in response.headers["Server-Timing"]

    # Eleven more players above me: the top 10, then my own row.
    for _ in range(11):
        other = await world.student()
        await admin_db.execute(
            "insert into app.game_rounds (user_id, game, day, submitted_at, score, total) "
            "values ($1, 'scramble', app.today(), now(), 8, 10)",
            other.id,
        )
    board = (await home(client, me))["leaderboard"]
    assert len(board) == 11 and [r["rank"] for r in board[:3]] == [1, 2, 2]
    assert board[-1] == {"rank": 13, "display_name": "Asha Rao", "points": 6, "is_me": True}
    assert sum(1 for row in board if row["is_me"]) == 1

    staff_view = await home(client, trainer)
    assert all(not row["is_me"] for row in staff_view["leaderboard"])


# --- Attacks -----------------------------------------------------------------------


async def test_who_cannot_play(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any], as_api: AsApi
) -> None:
    await add_words(admin_db, WORDS)
    owner = await ready_student(client, world)
    round_id = (await start(client, owner)).json()["round_id"]
    calls = (
        ("GET", HOME, None),
        ("POST", ROUNDS, {"game": "meaning_match"}),
        ("POST", f"{ROUNDS}/{round_id}/submit", {"answers": {}}),
    )
    for method, url, body in calls:
        assert (await client.request(method, url, json=body)).status_code == 401

    general_user = await world.user("user")
    await world.register_device(client, general_user)
    expired = await world.student(access_days=-2)
    await world.register_device(client, expired)
    for actor in (general_user, expired):
        for method, url, body in calls:
            response = await client.request(method, url, json=body, headers=actor.headers)
            assert response.status_code == 403, (method, url)
            assert response.json()["error"]["code"] == "feature_not_available"
        for query in (
            "select app.fun_fact_home()",
            "select app.start_fun_fact_round('scramble')",
            f"select app.submit_fun_fact_round('{round_id}', '{{}}')",
        ):
            with pytest.raises(asyncpg.InsufficientPrivilegeError):
                await as_api.run(actor, query)

    for method, url, body in calls:
        response = await client.request(
            method, url, json=body, headers=on_other_device(owner).headers
        )
        assert response.json()["error"]["code"] == "device_not_current"

    # Someone else's round does not exist for me.
    other = await ready_student(client, world)
    stolen = await submit(client, other, round_id, await key(admin_db, round_id))
    assert stolen.status_code == 404
    assert (await submit(client, other, str(uuid.uuid4()), {})).status_code == 404
    assert (await home(client, other))["open_round"] is None

    await set_feature(admin_db, "fun_fact", "coming_soon")
    for method, url, body in calls:
        response = await client.request(method, url, json=body, headers=owner.headers)
        assert response.status_code == 403
    await set_feature(admin_db, "fun_fact", "enrolled")
    await admin_db.execute("update app.profiles set status = 'blocked' where id = $1", owner.id)
    blocked = await client.get(HOME, headers=owner.headers)
    assert blocked.json()["error"]["code"] == "account_blocked"


async def test_the_answers_cannot_be_read_or_changed_at_the_database(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any], as_api: AsApi
) -> None:
    await add_words(admin_db, WORDS)
    student, other = await ready_student(client, world), await ready_student(client, world)
    admin = await world.user("admin")
    round_id = UUID((await start(client, student)).json()["round_id"])
    await start(client, other)

    for actor in (student, admin):
        for query in (
            "select * from app.game_round_items",
            "select * from app.fun_fact_round_points",
            "select meaning from app.words",
        ):
            if actor is admin and "words" in query:
                continue
            try:
                rows = await as_api.run(actor, query)
            except asyncpg.InsufficientPrivilegeError:
                continue
            assert rows == [], (query, "the key is closed")
        for query in (
            f"select app.fun_fact_round_view('{round_id}')",
            f"select app.fun_fact_result_view('{round_id}')",
        ):
            with pytest.raises(asyncpg.InsufficientPrivilegeError):
                await as_api.run(actor, query)

    mine = await as_api.run(student, "select id from app.game_rounds")
    assert [r["id"] for r in mine] == [round_id], "only my own rounds"
    for query in (
        "update app.game_rounds set score = 10, submitted_at = now()",
        "insert into app.game_rounds (user_id, game, day, total, score, submitted_at) "
        f"values ('{student.id}', 'scramble', app.today(), 10, 10, now())",
        "delete from app.game_rounds",
    ):
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await as_api.run(student, query)


async def test_the_sql_helpers(admin_db: asyncpg.Pool[Any]) -> None:
    blank = "select app.word_blank($1, $2)"
    assert await admin_db.fetchval(blank, "art", "They start with art.") == "They start with _____."
    assert await admin_db.fetchval(blank, "art", "They start early.") is None
    assert await admin_db.fetchval(blank, "Candid", "A candid reply.") == "A _____ reply."
    assert (
        await admin_db.fetchval(blank, "break the ice", "He told a joke to break the ice.")
        == "He told a joke to _____."
    )
    assert await admin_db.fetchval(blank, "a.c", "abc is not a.c here") == "abc is not _____ here"
    for word, expected in (("aaaa", None), ("abc", None), ("two words", None), ("it's", None)):
        assert await admin_db.fetchval("select app.scramble_word($1)", word) is expected
    for _ in range(20):
        mixed = await admin_db.fetchval("select app.scramble_word('Noon')")
        assert sorted(mixed) == sorted("noon") and mixed != "noon"
