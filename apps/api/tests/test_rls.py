"""Row-level security, tested at the database, with the API out of the picture.

These tests connect as the API's database role and run queries that the API
would never run, to prove the second layer holds on its own.
"""

from __future__ import annotations

import uuid
from typing import Any

import asyncpg
import pytest

from tests.conftest import AsApi, Database, World


async def test_every_table_has_row_level_security(admin_db: asyncpg.Pool[Any]) -> None:
    without = await admin_db.fetch(
        """
        select c.relname from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'app' and c.relkind = 'r' and not c.relrowsecurity
        """
    )
    assert [r["relname"] for r in without] == []


async def test_every_table_has_at_least_one_policy_or_is_function_only(
    admin_db: asyncpg.Pool[Any],
) -> None:
    rows = await admin_db.fetch(
        """
        select c.relname from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'app' and c.relkind = 'r'
          and not exists (select 1 from pg_policy p where p.polrelid = c.oid)
        """
    )
    # A table with no policy is readable by nobody, which is the safe default.
    assert [r["relname"] for r in rows] == []


async def test_all_ids_are_random_uuids(admin_db: asyncpg.Pool[Any]) -> None:
    rows = await admin_db.fetch(
        """
        select table_name, data_type from information_schema.columns
        where table_schema = 'app' and column_name = 'id'
        """
    )
    assert rows
    assert {r["data_type"] for r in rows} == {"uuid"}


async def test_no_stored_fee_total_column(admin_db: asyncpg.Pool[Any]) -> None:
    rows = await admin_db.fetch(
        "select column_name from information_schema.columns "
        "where table_schema = 'app' and table_name = 'profiles'"
    )
    assert "total_fee" not in {r["column_name"] for r in rows}


@pytest.mark.parametrize("role", ["anon", "authenticated"])
async def test_browser_facing_roles_cannot_touch_the_schema(database: Database, role: str) -> None:
    """Someone with the public key and their own token talks to Supabase as
    `authenticated`. That role must get nothing from our tables."""
    conn = await asyncpg.connect(database.admin_dsn)
    try:
        await conn.execute(f"set role {role}")
        for statement in (
            "select * from app.profiles",
            "select * from app.quiz_answer_keys",
            "select app.is_admin()",
            "insert into app.audit_log (action) values ('x.y.z')",
        ):
            with pytest.raises(asyncpg.InsufficientPrivilegeError):
                await conn.execute(statement)
    finally:
        await conn.close()


async def test_api_role_is_not_privileged(database: Database) -> None:
    conn = await asyncpg.connect(database.api_dsn)
    try:
        row = await conn.fetchrow(
            "select rolsuper, rolbypassrls, rolcreaterole, rolcreatedb "
            "from pg_roles where rolname = current_user"
        )
        assert row is not None
        assert tuple(row.values()) == (False, False, False, False)
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await conn.execute("select * from auth.users")
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await conn.execute("create table app.sneaky (id int)")
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await conn.execute("truncate app.audit_log")
    finally:
        await conn.close()


async def test_without_a_caller_the_api_role_sees_nothing(world: World, as_api: AsApi) -> None:
    await world.student()
    for table in ("profiles", "enrollments", "payments", "courses", "lessons", "feature_access"):
        assert await as_api.run(None, f"select 1 from app.{table}") == []


async def test_student_sees_only_their_own_rows(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    alice = await world.student("spoken-english")
    bob = await world.student("spoken-english")
    for student in (alice, bob):
        await admin_db.execute(
            "insert into app.payments (user_id, amount, mode) values ($1, 1000, 'cash')", student.id
        )
        await admin_db.execute(
            "insert into app.submissions (user_id, kind, url) "
            "values ($1, 'linkedin', 'https://www.linkedin.com/in/x')",
            student.id,
        )

    for table, column in (
        ("profiles", "id"),
        ("enrollments", "user_id"),
        ("payments", "user_id"),
        ("submissions", "user_id"),
    ):
        rows = await as_api.run(alice, f"select {column} as owner from app.{table}")
        assert {r["owner"] for r in rows} == {alice.id}, table

    # Asking for Bob's rows by id returns nothing rather than an error.
    assert await as_api.run(alice, "select 1 from app.payments where user_id = $1", bob.id) == []
    assert await as_api.run(alice, "select 1 from app.profiles where id = $1", bob.id) == []


async def test_student_cannot_promote_themselves(world: World, as_api: AsApi) -> None:
    student = await world.user("student", must_change_password=True)
    for change in (
        "role = 'admin'",
        "role = 'trainer'",
        "must_change_password = false",
        "status = 'blocked'",
        "email = 'someone-else@example.com'",
        "created_by = id",
    ):
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await as_api.run(student, f"update app.profiles set {change} where id = $1", student.id)

    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(
            student, "insert into app.profiles (id, email) values ($1, 'x@y.z')", uuid.uuid4()
        )
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(student, "delete from app.profiles where id = $1", student.id)
    # A student's name and phone are on the watermark and the leaderboard:
    # only the academy changes them.
    for change in ("full_name = 'Topper Of The Year'", "phone = '9999999999'"):
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await as_api.run(student, f"update app.profiles set {change} where id = $1", student.id)
    # A general user's are their own to edit.
    user = await world.user("user")
    await as_api.run(user, "update app.profiles set full_name = 'Me' where id = $1", user.id)


async def test_student_cannot_write_enrollments_payments_or_content(
    world: World, as_api: AsApi
) -> None:
    student = await world.student("spoken-english")
    course = await world.course_id("ielts-preparation")
    lesson = await world.lesson("spoken-english")

    denied = [
        ("insert into app.enrollments (user_id, course_id) values ($1, $2)", (student.id, course)),
        (
            "insert into app.payments (user_id, amount, mode) values ($1, 99999, 'cash')",
            (student.id,),
        ),
        ("insert into app.courses (slug, title) values ('free-stuff', 'Free')", ()),
        (
            "insert into app.feature_access (feature_key, title, mode) "
            "values ('everything', 'x', 'all_users')",
            (),
        ),
        # Nobody's API session may edit or delete a payment, admin included.
        ("update app.payments set amount = 0", ()),
        ("delete from app.payments", ()),
    ]
    for statement, args in denied:
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await as_api.run(student, statement, *args)

    # Updates and deletes simply match no rows.
    silent = [
        "update app.enrollments set access_until = null, fee_amount = 0 returning 1",
        "update app.feature_access set mode = 'all_users' returning 1",
        "update app.lessons set body = 'defaced' returning 1",
        "delete from app.lessons returning 1",
    ]
    for statement in silent:
        assert await as_api.run(student, statement) == [], statement
    assert lesson  # still there


async def test_content_follows_enrollment_at_the_database(world: World, as_api: AsApi) -> None:
    student = await world.student("spoken-english")
    expired = await world.student("spoken-english", access_days=-2)
    own = await world.lesson("spoken-english")
    other = await world.lesson("ielts-preparation")
    draft = await world.lesson("spoken-english", published=False)

    visible = {r["id"] for r in await as_api.run(student, "select id from app.lessons")}
    assert own["lesson"] in visible
    assert other["lesson"] not in visible
    assert draft["lesson"] not in visible

    assets = {r["id"] for r in await as_api.run(student, "select id from app.lesson_assets")}
    assert own["asset"] in assets
    assert other["asset"] not in assets

    assert await as_api.run(expired, "select id from app.lessons") == []
    assert await as_api.run(expired, "select id from app.lesson_assets") == []


async def test_answer_keys_are_invisible_to_students_at_the_database(
    world: World, as_api: AsApi
) -> None:
    student = await world.student("spoken-english")
    trainer = await world.user("trainer")
    quiz = await world.quiz("spoken-english")
    upcoming = await world.quiz("spoken-english", opens_in_minutes=60)

    assert await as_api.run(student, "select * from app.quiz_answer_keys") == []
    assert (
        await as_api.run(
            student,
            "select k.correct_index from app.quiz_questions q "
            "join app.quiz_answer_keys k on k.question_id = q.id",
        )
        == []
    )
    assert len(await as_api.run(trainer, "select * from app.quiz_answer_keys")) >= 2

    # Questions: not before the quiz opens, and not before the student has
    # started it (which is what starts their clock).
    assert await as_api.run(student, "select id from app.quiz_questions") == []
    await as_api.run(student, "select * from app.start_quiz($1)", quiz["quiz"])
    questions = {r["id"] for r in await as_api.run(student, "select id from app.quiz_questions")}
    assert quiz["question"] in questions
    assert upcoming["question"] not in questions


async def test_student_cannot_write_their_own_quiz_score(world: World, as_api: AsApi) -> None:
    student = await world.student("spoken-english")
    quiz = await world.quiz("spoken-english")

    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(
            student,
            "insert into app.quiz_attempts (quiz_id, user_id, score, total, submitted_at) "
            "values ($1, $2, 20, 20, now())",
            quiz["quiz"],
            student.id,
        )
    await as_api.run(
        student,
        "insert into app.quiz_attempts (quiz_id, user_id) values ($1, $2)",
        quiz["quiz"],
        student.id,
    )
    assert await as_api.run(student, "update app.quiz_attempts set score = 20 returning 1") == []


async def test_blocked_student_sees_nothing_at_the_database(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await world.student("spoken-english")
    await world.lesson("spoken-english")
    assert await as_api.run(student, "select 1 from app.lessons") != []

    await admin_db.execute("update app.profiles set status = 'blocked' where id = $1", student.id)

    for table in (
        "profiles",
        "enrollments",
        "lessons",
        "lesson_assets",
        "courses",
        "feature_access",
    ):
        assert await as_api.run(student, f"select 1 from app.{table}") == [], table
    assert (await as_api.run(student, "select app.feature_allowed('library') as ok"))[0][
        "ok"
    ] is False


async def test_audit_log_is_append_only_and_admin_readable(world: World, as_api: AsApi) -> None:
    admin = await world.user("admin")
    student = await world.student()
    insert = "insert into app.audit_log (actor_id, action) values ($1, 'test.event')"

    await as_api.run(admin, insert, admin.id)
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(student, insert, admin.id)  # cannot write as someone else
    for statement in ("update app.audit_log set action = 'x.y.z'", "delete from app.audit_log"):
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await as_api.run(admin, statement)  # not even an admin can rewrite history

    assert await as_api.run(student, "select 1 from app.audit_log") == []
    assert await as_api.run(admin, "select 1 from app.audit_log") != []


async def test_trainer_is_staff_but_not_admin(world: World, as_api: AsApi) -> None:
    trainer = await world.user("trainer")
    student = await world.student()

    assert await as_api.run(trainer, "select 1 from app.profiles where id = $1", student.id) != []
    assert await as_api.run(trainer, "select 1 from app.payments") == []
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(
            trainer, "update app.profiles set role = 'admin' where id = $1", trainer.id
        )
    # A trainer cannot edit a student's profile at all: the update matches no rows.
    assert (
        await as_api.run(
            trainer, "update app.profiles set full_name = 'x' where id = $1 returning 1", student.id
        )
        == []
    )
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(
            trainer,
            "insert into app.enrollments (user_id, course_id) values ($1, $2)",
            student.id,
            await world.course_id("communication"),
        )


async def test_payment_must_belong_to_the_enrollments_student(
    world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    alice = await world.user("student")
    bob = await world.user("student")
    enrollment = await world.enroll(alice, "communication")
    with pytest.raises(asyncpg.ForeignKeyViolationError):
        await admin_db.execute(
            "insert into app.payments (user_id, enrollment_id, amount, mode) values ($1, $2, 10, 'cash')",
            bob.id,
            enrollment,
        )


# --- Findings of the Phase 2 security review (L5) --------------------------------


async def test_questions_are_hidden_until_the_student_has_started_the_quiz(
    world: World, as_api: AsApi
) -> None:
    """Reading the questions without an attempt means reading them with no clock running."""
    student = await world.student("spoken-english")
    classmate = await world.student("spoken-english")
    outsider = await world.student("ielts-preparation")
    trainer = await world.user("trainer")
    quiz = await world.quiz("spoken-english")
    read = "select id from app.quiz_questions where quiz_id = $1"

    assert await as_api.run(student, read, quiz["quiz"]) == []
    # The number of questions is still there for the quiz list; the questions are not.
    count = await as_api.run(student, "select app.quiz_question_count($1) as n", quiz["quiz"])
    assert count[0]["n"] == 1
    assert (await as_api.run(outsider, "select app.quiz_question_count($1) as n", quiz["quiz"]))[0][
        "n"
    ] is None

    await as_api.run(student, "select * from app.start_quiz($1)", quiz["quiz"])
    assert [r["id"] for r in await as_api.run(student, read, quiz["quiz"])] == [quiz["question"]]

    # One student starting does not open the questions to anybody else.
    assert await as_api.run(classmate, read, quiz["quiz"]) == []
    assert await as_api.run(outsider, read, quiz["quiz"]) == []
    # Staff manage the questions, so they always see them.
    assert len(await as_api.run(trainer, read, quiz["quiz"])) == 1

    # An attempt somebody else made up for the student is not possible either.
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(
            classmate,
            "insert into app.quiz_attempts (quiz_id, user_id, started_at, deadline_at) "
            "values ($1, $2, now(), now() + interval '1 hour')",
            quiz["quiz"],
            student.id,
        )


async def test_audit_log_accepts_only_the_entries_a_caller_may_write(
    world: World, as_api: AsApi, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await world.student("spoken-english")
    user = await world.user("user")
    trainer = await world.user("trainer")
    admin = await world.user("admin")
    blocked = await world.user("student", status="blocked")
    insert = "insert into app.audit_log (actor_id, action, details) values ($1, $2, '{}'::jsonb)"

    forged = (
        "payment.recorded",
        "student.blocked",
        "team.member_created",
        "quiz.results_exported",
        "upload.completed",
        "authx.sign_in",
        "auth",
        "profile.updated.extra",
    )
    for actor in (student, user):
        for action in forged:
            with pytest.raises(asyncpg.InsufficientPrivilegeError):
                await as_api.run(actor, insert, actor.id, action)
        # What they do write: their own sign-ins and password changes ...
        for action in ("auth.sign_in", "auth.password_changed", "profile.updated"):
            await as_api.run(actor, insert, actor.id, action)
        # ... and never in somebody else's name.
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await as_api.run(actor, insert, admin.id, "auth.sign_in")

    # Staff write the admin actions, in their own name only.
    await as_api.run(trainer, insert, trainer.id, "quiz.question_added")
    await as_api.run(admin, insert, admin.id, "payment.recorded")
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(trainer, insert, admin.id, "payment.recorded")

    # A blocked account, and no caller at all, write nothing.
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(blocked, insert, blocked.id, "auth.sign_in")
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(None, insert, student.id, "auth.sign_in")

    assert (
        await admin_db.fetchval(
            "select count(*) from app.audit_log where actor_id = any ($1::uuid[]) "
            "and action = any ($2::text[])",
            [student.id, user.id],
            list(forged),
        )
        == 0
    )
