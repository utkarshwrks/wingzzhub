"""The client-feature tables at the database (migrations 20261229000601 to 607).

Each test connects as the API's database role, bound to one caller as a request
is, and shows what holds without the API's help: a student who could run any
statement through the API's connection still cannot read an answer key, a
trainer note, a draft, or another student's rows, and cannot write content.
"""

from __future__ import annotations

import datetime as dt
from typing import Any

import asyncpg
import pytest

from tests.conftest import AsApi, World
from tests.helpers_content import restore_features  # noqa: F401  (fixture)
from tests.sql.test_phase3_database import sqlstate

NEW_TABLES = (
    "gd_topics",
    "gd_topic_notes",
    "words",
    "practice_sets",
    "practice_questions",
    "practice_answer_keys",
    "practice_attempts",
    "notice_boards",
    "notice_board_gd_topics",
    "notice_board_rc_sets",
    "notice_board_words",
    "movies",
    "mba_case_studies",
    "mba_presentation_topics",
    "mba_presentations",
    "game_rounds",
    "game_round_items",
)
# What only staff ever read: no student policy exists on these.
STAFF_ONLY = ("gd_topic_notes", "practice_answer_keys", "words")
DENIED = "42501"


async def test_every_new_table_has_row_security_and_a_policy(
    admin_db: asyncpg.Pool[Any],
) -> None:
    rows = await admin_db.fetch(
        """
        select c.relname, c.relrowsecurity,
               (select count(*) from pg_policies p
                where p.schemaname = 'app' and p.tablename = c.relname) as policies
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'app' and c.relname = any($1::text[])
        """,
        list(NEW_TABLES),
    )
    assert {r["relname"] for r in rows} == set(NEW_TABLES)
    assert [r["relname"] for r in rows if not r["relrowsecurity"] or r["policies"] < 1] == []


async def test_the_api_role_holds_only_the_grants_each_table_needs(
    admin_db: asyncpg.Pool[Any],
) -> None:
    rows = await admin_db.fetch(
        "select table_name, privilege_type from information_schema.role_table_grants "
        "where table_schema = 'app' and grantee = 'wingz_api' and table_name = any($1::text[])",
        [*NEW_TABLES, "fun_fact_round_points"],
    )
    held: dict[str, set[str]] = {}
    for row in rows:
        held.setdefault(row["table_name"], set()).add(row["privilege_type"])
    everything = {"SELECT", "INSERT", "UPDATE", "DELETE"}
    assert held == {
        "gd_topics": everything,
        "words": everything,
        "practice_sets": everything,
        "movies": everything,
        "mba_case_studies": everything,
        "mba_presentation_topics": everything,
        "mba_presentations": everything,
        "gd_topic_notes": {"SELECT", "INSERT", "UPDATE"},
        # Written only by the database's own functions.
        "practice_questions": {"SELECT"},
        "practice_answer_keys": {"SELECT"},
        "practice_attempts": {"SELECT"},
        "notice_boards": {"SELECT", "DELETE"},
        "notice_board_gd_topics": {"SELECT"},
        "notice_board_rc_sets": {"SELECT"},
        "notice_board_words": {"SELECT"},
        "game_rounds": {"SELECT"},
        # game_round_items and fun_fact_round_points: nothing at all.
    }
    # Nobody else was handed anything.
    assert not await admin_db.fetchval(
        "select count(*) from information_schema.role_table_grants "
        "where table_schema = 'app' and grantee in ('PUBLIC', 'anon', 'authenticated') "
        "and table_name = any($1::text[])",
        list(NEW_TABLES),
    )


@pytest.mark.usefixtures("restore_features")
async def test_a_student_reads_no_key_no_note_and_no_bank_word(
    world: World, admin_db: asyncpg.Pool[Any], as_api: AsApi
) -> None:
    await admin_db.execute(
        "update app.feature_access set mode = 'all_users' "
        "where feature_key in ('notice_board', 'cat_corner', 'fun_fact', 'movies')"
    )
    admin, student = await world.user("admin"), await world.student(fee=0)
    topic = await admin_db.fetchval(
        "insert into app.gd_topics (title, category, is_published) "
        "values ('Policy topic', 'Economy', true) returning id"
    )
    await admin_db.execute(
        "insert into app.gd_topic_notes (topic_id, facts) values ($1, 'staff only')", topic
    )
    set_id = await admin_db.fetchval(
        "insert into app.practice_sets (kind, track, title, passage) "
        "values ('rc', 'cat', 'Policy set', 'A passage.') returning id"
    )
    question = await admin_db.fetchval(
        "insert into app.practice_questions (set_id, position, prompt, options) "
        """values ($1, 1, 'Q', '["a","b","c","d"]') returning id""",
        set_id,
    )
    await admin_db.execute(
        "insert into app.practice_answer_keys (question_id, correct_index, explanation) "
        "values ($1, 2, 'why')",
        question,
    )
    await admin_db.execute(
        "insert into app.words (word, part_of_speech, meaning, example, is_published) "
        "values ('policyword', 'noun', 'a meaning', 'A policyword here.', true)"
    )
    try:
        for table in STAFF_ONLY:
            assert await as_api.run(student, f"select * from app.{table}") == [], table
            assert len(await as_api.run(admin, f"select * from app.{table}")) >= 1, table
        # A draft set, and its questions, are not a student's to see either.
        assert (
            await as_api.run(student, "select 1 from app.practice_sets where id = $1", set_id) == []
        )
        assert (
            await as_api.run(
                student, "select 1 from app.practice_questions where set_id = $1", set_id
            )
            == []
        )
        # The round's key and the points view cannot even be named.
        for hidden in ("game_round_items", "fun_fact_round_points"):
            for actor in (student, admin):
                assert await sqlstate(as_api.run(actor, f"select * from app.{hidden}")) == DENIED
    finally:
        await admin_db.execute("delete from app.practice_sets where id = $1", set_id)
        await admin_db.execute("delete from app.gd_topics where id = $1", topic)
        await admin_db.execute("delete from app.words where word = 'policyword'")


@pytest.mark.usefixtures("restore_features")
async def test_a_student_cannot_write_content_or_touch_scores(
    world: World, admin_db: asyncpg.Pool[Any], as_api: AsApi
) -> None:
    student, trainer = await world.student(fee=0), await world.user("trainer")
    movie = await admin_db.fetchval(
        "insert into app.movies (title, year, genres, difficulty, why_watch, phrases, "
        "is_published) values ('Policy film', 2020, '{Drama}', 'easy', 'Worth it.', "
        "'{a,b,c,d,e}', true) returning id"
    )
    try:
        writes = (
            "insert into app.gd_topics (title, category) values ('x', 'y')",
            "insert into app.words (word, part_of_speech, meaning, example) "
            "values ('x', 'noun', 'm', 'x')",
            "insert into app.practice_sets (kind, title) values ('parajumble', 'x')",
            "insert into app.mba_presentation_topics (title, category, brief) "
            "values ('x', 'y', 'z')",
            "insert into app.movies (title, year, genres, difficulty, why_watch, phrases) "
            "values ('x', 2020, '{Drama}', 'easy', 'w', '{a,b,c,d,e}')",
        )
        for statement in writes:
            assert await sqlstate(as_api.run(student, statement)) == DENIED, statement
        # Rows the grant lets the role update are still closed by the policy.
        changed = await as_api.run(
            student, "update app.movies set is_featured = true where id = $1 returning id", movie
        )
        assert changed == []
        assert (
            await as_api.run(student, "delete from app.movies where id = $1 returning id", movie)
            == []
        )
        # Movies are the admin's: a trainer writes nothing there.
        assert await sqlstate(as_api.run(trainer, writes[-1])) == DENIED
        assert (
            await as_api.run(
                trainer,
                "update app.movies set is_featured = true where id = $1 returning id",
                movie,
            )
            == []
        )
        # No grant at all on what the scoring functions own.
        for statement in (
            "insert into app.practice_attempts (set_id, user_id) values (gen_random_uuid(), $1)",
            "update app.practice_attempts set score = 99 where user_id = $1",
            "insert into app.game_rounds (user_id, game, mode) values ($1, 'scramble', 'all')",
            "update app.game_rounds set score = 10 where user_id = $1",
            "delete from app.game_rounds where user_id = $1",
        ):
            assert await sqlstate(as_api.run(student, statement, student.id)) == DENIED, statement
        # A staff function called by a student is refused by the function.
        for call in (
            "select app.save_notice_board($1::date, '{}', '{}', '{}')",
            "select app.reorder_movies('{}')",
            "select app.reorder_mba('case-studies', '{}')",
        ):
            args = (dt.date(2026, 12, 21),) if "$1" in call else ()
            assert await sqlstate(as_api.run(student, call, *args)) == DENIED, call
    finally:
        await admin_db.execute("delete from app.movies where id = $1", movie)


async def test_only_admins_delete_staff_content(
    world: World, admin_db: asyncpg.Pool[Any], as_api: AsApi
) -> None:
    trainer, admin = await world.user("trainer"), await world.user("admin")
    made = {
        "gd_topics": "insert into app.gd_topics (title, category) values ('Del', 'Cat')",
        "words": "insert into app.words (word, part_of_speech, meaning, example) "
        "values ('deleteword', 'noun', 'm', 'A deleteword.')",
        "practice_sets": "insert into app.practice_sets (kind, title) values ('parajumble', 'Del')",
        "mba_presentation_topics": "insert into app.mba_presentation_topics "
        "(title, category, brief) values ('Del', 'Cat', 'Brief')",
    }
    for table, insert in made.items():
        row_id = await admin_db.fetchval(f"{insert} returning id")
        delete = f"delete from app.{table} where id = $1 returning id"
        assert await as_api.run(trainer, delete, row_id) == [], table
        assert len(await as_api.run(admin, delete, row_id)) == 1, table


async def test_week_start_is_the_monday_of_any_day(admin_db: asyncpg.Pool[Any]) -> None:
    days = [dt.date(2026, 12, 21) + dt.timedelta(days=n) for n in range(7)]
    assert (
        await admin_db.fetchval(
            "select array_agg(app.week_start(d) order by d) from unnest($1::date[]) as t (d)", days
        )
        == [dt.date(2026, 12, 21)] * 7
    )
    # Across a year end, and the board's own column refuses any other weekday.
    assert await admin_db.fetchval("select app.week_start('2027-01-03')") == dt.date(2026, 12, 28)
    assert (
        await sqlstate(
            admin_db.execute("insert into app.notice_boards (week_start) values ('2026-12-22')")
        )
        == "23514"
    )


async def test_text_lists_are_bounded_in_count_length_and_content(
    admin_db: asyncpg.Pool[Any],
) -> None:
    async def ok(items: list[str | None] | None, low: int, high: int, longest: int) -> bool:
        return bool(
            await admin_db.fetchval(
                "select app.text_list_ok($1::text[], $2, $3, $4)", items, low, high, longest
            )
        )

    assert await ok(["a", "b"], 1, 5, 10)
    assert await ok([], 0, 5, 10)
    assert not await ok([], 1, 5, 10)
    assert not await ok(["a"] * 6, 1, 5, 10)
    assert not await ok(["a", "x" * 11], 1, 5, 10)
    assert not await ok(["a", " "], 1, 5, 10)
    assert not await ok(["a", None], 1, 5, 10)
    assert not await ok(None, 0, 5, 10)
    # The columns use it: a film needs 5 to 10 phrases.
    assert (
        await sqlstate(
            admin_db.execute(
                "insert into app.movies (title, year, genres, difficulty, why_watch, phrases) "
                "values ('x', 2020, '{Drama}', 'easy', 'w', '{only,four,phrases,here}')"
            )
        )
        == "23514"
    )


@pytest.mark.parametrize(
    ("url", "safe"),
    [
        ("https://www.ted.com/talks/a_talk", True),
        ("https://example.com/path?x=1", True),
        ("http://example.com/", False),
        ("javascript:alert(1)", False),
        ("data:text/html,x", False),
        ("//example.com/", False),
        ("https://user:pass@example.com/", False),
        ("https://exa mple.com/", False),
        ("https://example.com/" + "a" * 500, False),
        ("", False),
    ],
)
async def test_an_external_link_must_be_plain_https(
    admin_db: asyncpg.Pool[Any], url: str, safe: bool
) -> None:
    assert await admin_db.fetchval("select app.external_url_is_safe($1)", url) is safe
    # The same rule guards both columns that hold a link.
    for statement in (
        "insert into app.movies (title, year, genres, difficulty, why_watch, phrases, watch_url) "
        "values ('link film', 2020, '{Drama}', 'easy', 'w', '{a,b,c,d,e}', $1)",
        "insert into app.mba_presentations (title, what_works, slides_url) "
        "values ('link deck', 'w', $1)",
    ):
        async with admin_db.acquire() as conn:
            tx = conn.transaction()
            await tx.start()
            try:
                assert (await sqlstate(conn.execute(statement, url)) is None) is safe
            finally:
                await tx.rollback()


async def test_fill_the_blank_and_scramble_use_only_words_that_work(
    admin_db: asyncpg.Pool[Any],
) -> None:
    blank = "select app.word_blank($1, $2)"
    assert await admin_db.fetchval(blank, "candid", "She gave a candid answer.") == (
        "She gave a _____ answer."
    )
    assert await admin_db.fetchval(blank, "Candid", "A CANDID reply.") == "A _____ reply."
    # Every use is blanked, so a sentence that repeats the word does not show it.
    assert await admin_db.fetchval(blank, "candid", "Be candid: a candid reply helps.") == (
        "Be _____: a _____ reply helps."
    )
    # Part of a longer word is not the word; nor is a sentence without it.
    assert await admin_db.fetchval(blank, "art", "She started early.") is None
    assert await admin_db.fetchval(blank, "candid", "An honest answer.") is None

    fits = "select app.word_fits_game($1::app.word_game, $2, $3)"
    assert await admin_db.fetchval(fits, "meaning_match", "by and large", "By and large, yes.")
    assert await admin_db.fetchval(fits, "fill_blank", "candid", "A candid answer.")
    assert not await admin_db.fetchval(fits, "fill_blank", "candid", "An honest answer.")
    assert await admin_db.fetchval(fits, "scramble", "candid", "x")
    for unfit in ("cat", "by and large", "a" * 16, "co-op"):
        assert not await admin_db.fetchval(fits, "scramble", unfit, "x"), unfit

    # The same letters, never the word itself, whatever the draw.
    for word in ("candid", "noon", "eloquent", "aabb"):
        seen = await admin_db.fetch(
            "select app.scramble_word($1) as s from generate_series(1, 40)", word
        )
        for row in seen:
            assert sorted(row["s"]) == sorted(word) and row["s"] != word, word


@pytest.mark.parametrize(
    ("full_name", "shown"),
    [
        ("Asha Rao", "Asha R."),
        ("  asha   kumari   rao ", "asha R."),
        ("Asha", "Asha"),
        ("   ", "Student"),
        (None, "Student"),
    ],
)
async def test_the_weekly_table_shows_a_first_name_and_an_initial(
    admin_db: asyncpg.Pool[Any], full_name: str | None, shown: str
) -> None:
    assert await admin_db.fetchval("select app.short_name($1)", full_name) == shown


@pytest.mark.usefixtures("restore_features")
async def test_a_student_sees_a_gd_topic_only_while_it_is_on_a_live_board(
    world: World, admin_db: asyncpg.Pool[Any], as_api: AsApi
) -> None:
    await admin_db.execute(
        "update app.feature_access set mode = 'all_users' where feature_key = 'notice_board'"
    )
    student = await world.student(fee=0)
    topic = await admin_db.fetchval(
        "insert into app.gd_topics (title, category, is_published) "
        "values ('Queued topic', 'Economy', true) returning id"
    )
    monday = await admin_db.fetchval("select app.week_start(app.today())")
    await admin_db.execute("delete from app.notice_boards where week_start >= $1", monday)
    board = await admin_db.fetchval(
        "insert into app.notice_boards (week_start, is_published, published_at) "
        "values ($1, true, now()) returning id",
        monday + dt.timedelta(days=7),
    )
    await admin_db.execute(
        "insert into app.notice_board_gd_topics (board_id, topic_id, position) values ($1, $2, 1)",
        board,
        topic,
    )
    read = "select 1 from app.gd_topics where id = $1"
    try:
        # Published and on next week's board: not yet a student's to read.
        assert await as_api.run(student, read, topic) == []
        await admin_db.execute(
            "update app.notice_boards set week_start = $2 where id = $1", board, monday
        )
        assert len(await as_api.run(student, read, topic)) == 1
        await admin_db.execute(
            "update app.notice_boards set is_published = false where id = $1", board
        )
        assert await as_api.run(student, read, topic) == []
    finally:
        await admin_db.execute("delete from app.notice_boards where id = $1", board)
        await admin_db.execute("delete from app.gd_topics where id = $1", topic)
