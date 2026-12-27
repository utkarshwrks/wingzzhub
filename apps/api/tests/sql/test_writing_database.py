"""The Writing section in the database: policies, grants and the functions' own rules."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from typing import Any

import asyncpg
import pytest
import pytest_asyncio

from tests.conftest import Actor, AsApi, World
from tests.sql.test_phase3_database import sqlstate

TABLES = ("writing_prompts", "writing_prompt_notes", "writing_attempts", "writing_reviews")
WIPE = (
    "delete from app.writing_reviews; delete from app.writing_attempts; "
    "delete from app.writing_prompts"
)


@pytest_asyncio.fixture(autouse=True)
async def clean(admin_db: asyncpg.Pool[Any]) -> AsyncIterator[None]:
    await admin_db.execute(WIPE)
    yield
    await admin_db.execute(WIPE)


async def prompt(db: asyncpg.Pool[Any], kind: str = "essay", published: bool = True) -> Any:
    image = kind == "ppdt"
    prompt_id = await db.fetchval(
        "insert into app.writing_prompts (kind, title, instructions, min_words, max_words, "
        "image_key, image_name, image_type, image_bytes, is_published) "
        "values ($1::app.writing_kind, 'ZZ ' || $1, 'What the picture shows.', 10, 200, "
        "$2, $3, $4, $5, $6) returning id",
        kind,
        f"prompts/{kind}{published}" if image else None,
        "p.png" if image else None,
        "image/png" if image else None,
        10 if image else None,
        published,
    )
    await db.execute(
        "insert into app.writing_prompt_notes (prompt_id, reviewer_notes, model_answer) "
        "values ($1, 'Secret notes.', 'The model answer.')",
        prompt_id,
    )
    return prompt_id


async def submitted(as_api: AsApi, student: Actor, prompt_id: Any, text: str) -> Any:
    attempt = (await as_api.run(student, "select app.start_writing_attempt($1) as id", prompt_id))[
        0
    ]["id"]
    await as_api.run(student, "select app.submit_writing_attempt($1, $2)", attempt, text)
    return attempt


async def test_tables_have_row_level_security_and_least_privilege_grants(
    admin_db: asyncpg.Pool[Any],
) -> None:
    for table in TABLES:
        assert await admin_db.fetchval(
            "select relrowsecurity from pg_class where oid = ('app.' || $1)::regclass", table
        ), table
    grants = {
        (r["table_name"], r["privilege_type"])
        for r in await admin_db.fetch(
            "select table_name, privilege_type from information_schema.role_table_grants "
            "where grantee = 'wingz_api' and table_schema = 'app' and table_name = any($1::text[])",
            list(TABLES),
        )
    }
    assert grants == {
        ("writing_prompts", "SELECT"), ("writing_prompts", "INSERT"),
        ("writing_prompts", "UPDATE"), ("writing_prompts", "DELETE"),
        ("writing_prompt_notes", "SELECT"), ("writing_prompt_notes", "INSERT"),
        ("writing_prompt_notes", "UPDATE"),
        ("writing_attempts", "SELECT"), ("writing_reviews", "SELECT"),
    }  # fmt: skip
    modes = dict(
        await admin_db.fetch(
            "select feature_key, mode::text from app.feature_access "
            "where feature_key in ('writing', 'ppdt')"
        )
    )
    assert modes == {"writing": "enrolled", "ppdt": "enrolled"}


async def test_students_read_published_prompts_only_and_never_the_notes(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    shown, draft = await prompt(admin_db), await prompt(admin_db, published=False)
    student, outsider = await world.student(), await world.user("student")
    trainer, admin = await world.user("trainer"), await world.user("admin")

    seen = await as_api.run(student, "select id from app.writing_prompts")
    assert [r["id"] for r in seen] == [shown]
    assert await as_api.run(outsider, "select id from app.writing_prompts") == []
    assert await as_api.run(None, "select id from app.writing_prompts") == []
    assert await as_api.run(student, "select * from app.writing_prompt_notes") == []
    assert {r["id"] for r in await as_api.run(trainer, "select id from app.writing_prompts")} == {
        shown, draft,
    }  # fmt: skip
    assert len(await as_api.run(trainer, "select * from app.writing_prompt_notes")) == 2

    for query in (
        "insert into app.writing_prompts (kind, title, instructions) values ('essay', 't', 'i')",
        "insert into app.writing_prompt_notes (prompt_id) select id from app.writing_prompts",
    ):
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await as_api.run(student, query)
    # An update a student may not make matches no row.
    await as_api.run(student, "update app.writing_prompts set title = 'x'")
    assert (
        await admin_db.fetchval("select count(*) from app.writing_prompts where title = 'x'") == 0
    )
    await as_api.run(student, "update app.writing_prompt_notes set reviewer_notes = 'x'")
    assert (
        await admin_db.fetchval(
            "select count(*) from app.writing_prompt_notes where reviewer_notes = 'x'"
        )
        == 0
    )
    # Only admins delete.
    await as_api.run(trainer, "delete from app.writing_prompts where id = $1", draft)
    assert await admin_db.fetchval("select count(*) from app.writing_prompts") == 2
    await as_api.run(admin, "delete from app.writing_prompts where id = $1", draft)
    assert await admin_db.fetchval("select count(*) from app.writing_prompts") == 1
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(admin, "delete from app.writing_prompt_notes")


async def test_a_picture_column_is_written_only_through_an_upload_and_a_ppdt_needs_one(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    essay = await prompt(admin_db)
    admin = await world.user("admin")
    assert (
        await sqlstate(
            as_api.run(
                admin,
                "update app.writing_prompts set image_key = 'prompts/x', image_name = 'x', "
                "image_type = 'image/png', image_bytes = 1 where id = $1",
                essay,
            )
        )
        == "42501"
    )
    assert (
        await sqlstate(
            as_api.run(
                admin,
                "insert into app.writing_prompts (kind, title, instructions, image_key, image_name, "
                "image_type, image_bytes) values ('essay', 't', 'i', 'prompts/y', 'y', 'image/png', 1)",
            )
        )
        == "42501"
    )
    assert (
        await sqlstate(
            as_api.run(
                admin,
                "insert into app.writing_prompts (kind, title, instructions, is_published) "
                "values ('ppdt', 't', 'i', true)",
            )
        )
        == "WZ911"
    )
    ppdt = await prompt(admin_db, "ppdt")
    assert await sqlstate(as_api.run(admin, "select app.remove_prompt_image($1)", ppdt)) == "WZ911"
    student = await world.student()
    for query in ("select app.remove_prompt_image($1)", "select app.attach_prompt_image($1, $1)"):
        assert await sqlstate(as_api.run(student, query, ppdt)) == "42501"
    # The kind is fixed once somebody has written for the prompt.
    await submitted(as_api, student, essay, "Some words to submit here.")
    assert (
        await sqlstate(
            as_api.run(admin, "update app.writing_prompts set kind = 'story' where id = $1", essay)
        )
        == "22023"
    )


async def test_attempts_and_reviews_are_for_their_owner_only_not_even_staff(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    essay = await prompt(admin_db)
    owner, other = await world.student(), await world.student()
    trainer, admin = await world.user("trainer"), await world.user("admin")
    attempt = await submitted(as_api, owner, essay, "one two three four five six " * 5)
    await as_api.run(
        owner,
        "select app.store_writing_review($1, $2::jsonb, 'fake', 'm', 'writing-1', '{}')",
        attempt,
        '{"scores": {"content": {"score": 4, "comment": "c"}, '
        '"grammar": {"score": 2, "comment": "c"}}, "summary": "s"}',
    )

    for table in ("writing_attempts", "writing_reviews"):
        assert len(await as_api.run(owner, f"select * from app.{table}")) == 1
        for actor in (other, trainer, admin, None):
            assert await as_api.run(actor, f"select * from app.{table}") == [], table
        for query in (
            f"delete from app.{table}",
            f"update app.{table} set user_id = user_id",
        ):
            with pytest.raises(asyncpg.InsufficientPrivilegeError):
                await as_api.run(owner, query)

    for query, args in (
        ("select app.writing_attempt_detail($1)", (attempt,)),
        ("select app.save_writing_draft($1, 'x')", (attempt,)),
        ("select app.submit_writing_attempt($1)", (attempt,)),
        ("select app.start_writing_revision($1)", (attempt,)),
        ("select app.writing_review_context($1)", (attempt,)),
        ("select * from app.writing_vocabulary($1, null, null, null, 0)", (attempt,)),
        ("select app.store_writing_review($1, '{}'::jsonb, '', '', '', '{}')", (attempt,)),
        ("select app.issue_ppdt_picture($1)", (attempt,)),
    ):
        assert await sqlstate(as_api.run(other, query, *args)) == "P0002", query
        assert await sqlstate(as_api.run(None, query, *args)) == "42501", query
    # A second review does not replace the first.
    kept = await as_api.run(
        owner,
        "select app.store_writing_review($1, '{\"summary\": \"changed\"}'::jsonb, '', '', '', '{}')"
        " as r",
        attempt,
    )
    assert "changed" not in str(kept[0]["r"])

    # Staff get counts and an average, and only staff.
    counts = await as_api.run(trainer, "select * from app.writing_prompt_counts()")
    assert [
        (r["attempts"], r["submitted"], r["reviews"], float(r["average_score"])) for r in counts
    ] == [(1, 1, 1, 3.0)]
    assert await sqlstate(as_api.run(owner, "select * from app.writing_prompt_counts()")) == "42501"
    assert await sqlstate(as_api.run(None, "select app.my_writing(10, 0)")) == "42501"
    assert (
        await sqlstate(as_api.run(None, "select app.writing_prompts_for_me('essay', 10, 0)"))
        == "42501"
    )
    assert await sqlstate(as_api.run(owner, "select app.my_writing(500, 0)")) == "22023"


async def test_internal_functions_cannot_be_called_by_the_api_role(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    essay = await prompt(admin_db)
    student = await world.student()
    attempt = await submitted(as_api, student, essay, "Some words to submit here.")
    for query in (
        "select app.own_writing_attempt($1)",
        "select app.apply_writing_text(a, 'x', null, null) from app.writing_attempts a "
        "where a.id = $1",
    ):
        assert await sqlstate(as_api.run(student, query, attempt)) == "42501", query


async def test_one_attempt_and_one_revision_even_when_requests_race(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    essay = await prompt(admin_db)
    student = await world.student()
    ids = await asyncio.gather(
        *(
            as_api.run(student, "select app.start_writing_attempt($1) as id", essay)
            for _ in range(6)
        )
    )
    assert len({rows[0]["id"] for rows in ids}) == 1
    attempt = ids[0][0]["id"]
    assert (
        await sqlstate(as_api.run(student, "select app.start_writing_revision($1)", attempt))
        == "WZ917"
    )
    await as_api.run(
        student, "select app.submit_writing_attempt($1, 'Five words are right here.')", attempt
    )
    await admin_db.execute(
        "insert into app.writing_reviews (attempt_id, user_id, review) values ($1, $2, '{}')",
        attempt,
        student.id,
    )
    revisions = await asyncio.gather(
        *(
            as_api.run(student, "select app.start_writing_revision($1) as id", attempt)
            for _ in range(6)
        )
    )
    assert len({rows[0]["id"] for rows in revisions}) == 1
    assert (
        await sqlstate(
            as_api.run(student, "select app.start_writing_revision($1)", revisions[0][0]["id"])
        )
        == "WZ916"
    )
    assert await admin_db.fetchval("select count(*) from app.writing_attempts") == 2
    # Unpublished since: nobody new can start it.
    await admin_db.execute("update app.writing_prompts set is_published = false")
    assert (
        await sqlstate(
            as_api.run(await world.student(), "select app.start_writing_attempt($1)", essay)
        )
        == "P0002"
    )


async def test_a_ppdt_picture_is_reachable_only_just_after_it_was_released(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    ppdt, hidden = await prompt(admin_db, "ppdt"), await prompt(admin_db, "ppdt", published=False)
    student, other, trainer = (
        await world.student(),
        await world.student(),
        await world.user("trainer"),
    )
    picture = "select storage_key from app.writing_picture($1)"
    assert await as_api.run(student, picture, ppdt) == []
    assert len(await as_api.run(trainer, picture, ppdt)) == 1
    assert len(await as_api.run(trainer, picture, hidden)) == 1
    assert await as_api.run(None, picture, ppdt) == []

    attempt = (await as_api.run(student, "select app.start_writing_attempt($1) as id", ppdt))[0][
        "id"
    ]
    assert (
        await sqlstate(as_api.run(student, "select app.save_writing_draft($1, 'x')", attempt))
        == "WZ914"
    )
    await as_api.run(student, "select app.issue_ppdt_picture($1)", attempt)
    assert len(await as_api.run(student, picture, ppdt)) == 1
    assert await as_api.run(other, picture, ppdt) == []
    assert (
        await sqlstate(as_api.run(student, "select app.issue_ppdt_picture($1)", attempt)) == "WZ912"
    )
    await admin_db.execute(
        "update app.writing_attempts set picture_issued_at = now() - interval '51 seconds'"
    )
    assert await as_api.run(student, picture, ppdt) == []
    assert (
        await sqlstate(as_api.run(student, "select app.start_writing_attempt($1)", hidden))
        == "P0002"
    )


async def test_helpers_count_words_check_characters_and_keep_the_clock(
    admin_db: asyncpg.Pool[Any],
) -> None:
    for text, expected in (
        ("", 0),
        ("   \n ", 0),
        ("one", 1),
        (" one  two\nthree\t4 ", 4),
        (None, 0),
    ):
        assert await admin_db.fetchval("select app.count_words($1)", text) == expected
    good = '[{"sex": "male", "age": 20, "mood": "positive"}]'
    for value, expected in (
        ("[]", True),
        (good, True),
        ('{"sex": "male"}', False),
        ('[{"sex": "male", "age": 20}]', False),
        ('[{"sex": "male", "age": "20", "mood": "positive"}]', False),
        ('[{"sex": "male", "age": 101, "mood": "positive"}]', False),
        ('[{"sex": "male", "age": 20, "mood": "positive", "name": "Asha"}]', False),
        ("[" + ",".join([good[1:-1]] * 7) + "]", False),
    ):
        assert (
            await admin_db.fetchval("select app.ppdt_characters_ok($1::text::jsonb)", value)
            is expected
        ), value
    steps = await admin_db.fetchrow(
        "select extract(epoch from (c ->> 'starts_at')::timestamptz - t)::int as starts, "
        "extract(epoch from (c ->> 'view_ends_at')::timestamptz - t)::int as view, "
        "extract(epoch from (c ->> 'notes_end_at')::timestamptz - t)::int as notes, "
        "extract(epoch from (c ->> 'story_ends_at')::timestamptz - t)::int as story, "
        "(c ->> 'grace_seconds')::int as grace "
        "from (select now() as t, app.ppdt_clock(now()) as c) x"
    )
    assert steps is not None
    assert tuple(steps) == (5, 35, 95, 335, 10)
