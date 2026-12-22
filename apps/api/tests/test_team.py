"""The admin team: adding and removing admins and trainers."""

from __future__ import annotations

import uuid
from typing import Any

import asyncpg
import httpx
import pytest

from tests.conftest import FakeAuthAdmin, World, make_token
from tests.helpers_people import API, idem

TEAM = f"{API}/admin/team"


async def test_admin_creates_a_new_staff_account(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any], auth_admin: FakeAuthAdmin
) -> None:
    admin = await world.user("admin")
    email = f"New.Trainer-{uuid.uuid4().hex[:8]}@Example.com"
    headers = {**admin.headers, **idem()}
    body = {"full_name": "Nina Trainer", "email": email, "role": "trainer"}

    response = await client.post(TEAM, json=body, headers=headers)

    assert response.status_code == 201, response.text
    created = response.json()
    member_id = uuid.UUID(created["id"])
    assert (created["email"], created["role"]) == (email.lower(), "trainer")
    assert len(created["temporary_password"]) == 14
    assert auth_admin.passwords[member_id] == created["temporary_password"]
    profile = await admin_db.fetchrow("select * from app.profiles where id = $1", member_id)
    assert profile is not None
    assert (profile["role"], profile["must_change_password"], profile["created_by"]) == (
        "trainer",
        True,
        admin.id,
    )

    # A retry returns the same account, without the password.
    replay = await client.post(TEAM, json=body, headers=headers)
    assert replay.status_code == 200
    assert (replay.json()["id"], replay.json()["temporary_password"]) == (created["id"], None)
    stored = await admin_db.fetchval(
        "select string_agg(response_body::text, ' ') from app.idempotency_keys where user_id = $1",
        admin.id,
    )
    assert created["temporary_password"] not in stored
    logged = await admin_db.fetchval(
        "select details::text from app.audit_log where entity_id = $1 and action = 'team.member_created'",
        member_id,
    )
    assert created["temporary_password"] not in logged
    assert email.lower() not in logged

    # The new trainer must set their own password before anything else.
    session = await world.session(member_id)
    trainer_headers = {"Authorization": f"Bearer {make_token(member_id, session)}"}
    first = await client.get(f"{API}/staff/submissions", headers=trainer_headers)
    assert first.json()["error"]["code"] == "password_change_required"

    listed = (await client.get(TEAM, headers=admin.headers)).json()
    row = next(m for m in listed if m["id"] == created["id"])
    assert (row["role"], row["is_you"], row["must_change_password"]) == ("trainer", False, True)
    assert next(m for m in listed if m["id"] == str(admin.id))["is_you"] is True
    assert {m["role"] for m in listed} <= {"admin", "trainer"}


async def test_creating_staff_with_a_taken_email_or_bad_input_is_refused(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any], auth_admin: FakeAuthAdmin
) -> None:
    admin = await world.user("admin")
    existing = await world.user("user")

    taken = await client.post(
        TEAM,
        json={"full_name": "Dup", "email": existing.email, "role": "admin"},
        headers={**admin.headers, **idem()},
    )
    assert taken.status_code == 409
    assert taken.json()["error"]["code"] == "email_in_use"
    assert (
        await admin_db.fetchval("select role::text from app.profiles where id = $1", existing.id)
        == "user"
    )

    for body in (
        {"full_name": "X", "email": "x@example.com", "role": "student"},
        {"full_name": "X", "email": "x@example.com", "role": "user"},
        {"full_name": "X", "email": "x@example.com", "role": "superadmin"},
        {"full_name": "X", "email": "nope", "role": "admin"},
        {"full_name": "X", "email": "x@example.com", "role": "admin", "status": "active"},
        {"full_name": "X", "email": "x@example.com", "role": "admin", "password": "chosen-by-me-1"},
    ):
        response = await client.post(TEAM, json=body, headers={**admin.headers, **idem()})
        assert response.status_code == 422, body

    # The login service fails: nothing is left behind.
    auth_admin.fail_next_create = "auth_unreachable"
    email = f"down-{uuid.uuid4().hex[:8]}@example.com"
    down = await client.post(
        TEAM,
        json={"full_name": "Down", "email": email, "role": "admin"},
        headers={**admin.headers, **idem()},
    )
    assert down.status_code == 503
    assert await admin_db.fetchval("select count(*) from app.profiles where email = $1", email) == 0


async def test_admin_grants_a_role_to_an_existing_account_by_email_or_id(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    by_email = await world.user("user")
    by_id = await world.student()

    first = await client.post(
        f"{TEAM}/grant",
        json={"email": by_email.email.upper(), "role": "trainer"},
        headers=admin.headers,
    )
    second = await client.post(
        f"{TEAM}/grant", json={"user_id": str(by_id.id), "role": "admin"}, headers=admin.headers
    )

    assert first.status_code == 200, first.text
    assert (first.json()["id"], first.json()["role"]) == (str(by_email.id), "trainer")
    assert second.json()["role"] == "admin"
    # It applies on their very next request, with the token they already had.
    assert (
        await client.get(f"{API}/staff/submissions", headers=by_email.headers)
    ).status_code == 200
    assert (await client.get(f"{API}/admin/overview", headers=by_email.headers)).status_code == 403
    assert (await client.get(f"{API}/admin/overview", headers=by_id.headers)).status_code == 200

    for body, status in (
        ({"email": "nobody@example.com", "role": "admin"}, 404),
        ({"user_id": str(uuid.uuid4()), "role": "admin"}, 404),
        ({"role": "admin"}, 422),
        ({"user_id": str(by_id.id), "email": by_email.email, "role": "admin"}, 422),
        ({"user_id": str(by_id.id), "role": "student"}, 422),
        ({"user_id": str(by_id.id), "role": "user"}, 422),
    ):
        response = await client.post(f"{TEAM}/grant", json=body, headers=admin.headers)
        assert response.status_code == status, body


async def test_removed_admin_becomes_a_plain_user_at_once_and_is_not_a_student(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    """In the old app a removed admin turned into a student with no courses."""
    admin = await world.user("admin")
    marker = f"Gone{uuid.uuid4().hex[:8]}"
    leaving = await world.user("admin", full_name=f"{marker} Admin")
    assert (await client.get(f"{API}/admin/overview", headers=leaving.headers)).status_code == 200

    response = await client.delete(f"{TEAM}/{leaving.id}", headers=admin.headers)

    assert response.status_code == 200, response.text
    assert response.json() == {"id": str(leaving.id), "role": "user"}
    assert (
        await admin_db.fetchval("select role::text from app.profiles where id = $1", leaving.id)
        == "user"
    )

    # Same token, same session, next request: no admin powers.
    for path in ("/admin/overview", "/admin/students", "/admin/team", "/staff/submissions"):
        assert (await client.get(f"{API}{path}", headers=leaving.headers)).status_code == 403, path
    me = await client.get(f"{API}/me", headers=leaving.headers)
    assert me.status_code == 200  # the session itself is still good
    assert me.json()["role"] == "user"

    students = await client.get(
        f"{API}/admin/students", params={"q": marker}, headers=admin.headers
    )
    assert students.json()["page"]["total"] == 0
    users = await client.get(f"{API}/admin/users", params={"q": marker}, headers=admin.headers)
    assert users.json()["page"]["total"] == 1
    assert str(leaving.id) not in [
        m["id"] for m in (await client.get(TEAM, headers=admin.headers)).json()
    ]

    audit = await admin_db.fetchrow(
        "select actor_id, details from app.audit_log where entity_id = $1 and action = 'team.role_revoked'",
        leaving.id,
    )
    assert audit is not None
    assert audit["actor_id"] == admin.id

    again = await client.delete(f"{TEAM}/{leaving.id}", headers=admin.headers)
    assert again.status_code == 409
    assert again.json()["error"]["code"] == "not_staff"
    assert (await client.delete(f"{TEAM}/{uuid.uuid4()}", headers=admin.headers)).status_code == 404


async def test_removed_trainer_with_a_course_goes_back_to_being_a_student(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    trainer = await world.user("trainer")
    await world.enroll(trainer, "spoken-english")
    cancelled_only = await world.user("trainer")
    await world.enroll(cancelled_only, "spoken-english", status="cancelled")

    assert (await client.delete(f"{TEAM}/{trainer.id}", headers=admin.headers)).json()[
        "role"
    ] == "student"
    assert (await client.delete(f"{TEAM}/{cancelled_only.id}", headers=admin.headers)).json()[
        "role"
    ] == "user"
    assert (await client.get(f"{API}/me", headers=trainer.headers)).json()["role"] == "student"


async def test_admin_cannot_demote_or_remove_themself(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")

    attempts = [
        await client.delete(f"{TEAM}/{admin.id}", headers=admin.headers),
        await client.post(
            f"{TEAM}/grant",
            json={"user_id": str(admin.id), "role": "trainer"},
            headers=admin.headers,
        ),
        await client.post(
            f"{TEAM}/grant", json={"email": admin.email, "role": "trainer"}, headers=admin.headers
        ),
    ]

    for response in attempts:
        assert response.status_code == 409, response.text
        assert response.json()["error"]["code"] == "cannot_change_self"
    assert (
        await admin_db.fetchval("select role::text from app.profiles where id = $1", admin.id)
        == "admin"
    )
    # Nor can an admin block themself.
    blocked = await client.post(
        f"{API}/admin/students/{admin.id}/block", json={}, headers=admin.headers
    )
    assert blocked.status_code == 409
    assert blocked.json()["error"]["code"] == "cannot_change_self"
    assert (
        await admin_db.fetchval("select status::text from app.profiles where id = $1", admin.id)
        == "active"
    )
    assert (await client.get(f"{API}/admin/overview", headers=admin.headers)).status_code == 200


async def test_the_last_active_admin_cannot_be_removed(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    """Through the API the caller is always a second admin, so the last-admin rule
    can only be reached by a race. It is enforced by the database for every path;
    this runs it there, inside a transaction that is rolled back."""
    last = await world.user("admin")
    async with admin_db.acquire() as conn:
        tx = conn.transaction()
        await tx.start()
        try:
            await conn.execute(
                "update app.profiles set status = 'blocked' where role = 'admin' and id <> $1",
                last.id,
            )
            for statement in (
                "update app.profiles set role = 'user' where id = $1",
                "update app.profiles set role = 'trainer' where id = $1",
                "update app.profiles set status = 'blocked' where id = $1",
            ):
                with pytest.raises(asyncpg.PostgresError) as caught:
                    async with conn.transaction():
                        await conn.execute(statement, last.id)
                assert caught.value.sqlstate == "WZ202", statement
        finally:
            await tx.rollback()

    # And the API turns that database refusal into a clear answer.
    from app.core.errors import DATABASE_RULES

    assert DATABASE_RULES["WZ202"][:2] == (409, "last_admin")
    assert (await client.get(f"{API}/admin/overview", headers=last.headers)).status_code == 200
