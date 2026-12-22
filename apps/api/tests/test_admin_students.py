"""Admin creates and manages students."""

from __future__ import annotations

import uuid
from typing import Any

import asyncpg
import httpx

from tests.conftest import Actor, FakeAuthAdmin, World

STUDENTS = "/api/v1/admin/students"


def idem() -> dict[str, str]:
    return {"Idempotency-Key": uuid.uuid4().hex}


async def new_student_body(world: World, **overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "full_name": "Ravi Kumar",
        "email": f"ravi-{uuid.uuid4().hex[:10]}@example.com",
        "phone": "+91 98765 43210",
        "enrollments": [
            {"course_id": str(await world.course_id("spoken-english")), "fee_amount": "5000.00"},
            {"course_id": str(await world.course_id("verbal-ability")), "fee_amount": "3000"},
        ],
    }
    body.update(overrides)
    return body


async def create(client: httpx.AsyncClient, admin: Actor, body: dict[str, Any]) -> httpx.Response:
    return await client.post(STUDENTS, json=body, headers={**admin.headers, **idem()})


async def test_admin_creates_a_student(
    client: httpx.AsyncClient,
    world: World,
    admin_db: asyncpg.Pool[Any],
    auth_admin: FakeAuthAdmin,
) -> None:
    admin = await world.user("admin")
    body = await new_student_body(world)

    response = await create(client, admin, body)

    assert response.status_code == 201, response.text
    created = response.json()
    student_id = uuid.UUID(created["id"])
    assert created["email"] == body["email"]
    assert len(created["temporary_password"]) == 14
    assert auth_admin.passwords[student_id] == created["temporary_password"]

    profile = await admin_db.fetchrow("select * from app.profiles where id = $1", student_id)
    assert profile is not None
    assert profile["role"] == "student"
    assert profile["must_change_password"] is True
    assert profile["created_by"] == admin.id
    assert (
        await admin_db.fetchval(
            "select count(*) from app.enrollments where user_id = $1", student_id
        )
        == 2
    )

    audit = await admin_db.fetchrow(
        "select * from app.audit_log where entity_id = $1 and action = 'student.created'",
        student_id,
    )
    assert audit is not None
    assert audit["actor_id"] == admin.id
    # The audit log holds ids only: no email, phone or password.
    assert body["email"] not in str(dict(audit))
    assert created["temporary_password"] not in str(dict(audit))


async def test_new_student_must_change_password_then_sees_their_courses(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    created = (await create(client, admin, await new_student_body(world))).json()
    student_id = uuid.UUID(created["id"])

    from tests.conftest import make_token

    session_id = await world.session(student_id)
    headers = {"Authorization": f"Bearer {make_token(student_id, session_id)}"}

    assert (await client.get("/api/v1/courses", headers=headers)).status_code == 403
    await client.post(
        "/api/v1/me/password", json={"new_password": "my-own-secret-77"}, headers=headers
    )

    me = (await client.get("/api/v1/me", headers=headers)).json()
    assert me["role"] == "student"
    assert sorted(e["course_slug"] for e in me["enrollments"]) == [
        "spoken-english",
        "verbal-ability",
    ]
    assert all(e["has_access"] for e in me["enrollments"])


async def test_retry_with_the_same_key_does_not_create_a_second_student(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    body = await new_student_body(world)
    headers = {**admin.headers, **idem()}

    first = await client.post(STUDENTS, json=body, headers=headers)
    second = await client.post(STUDENTS, json=body, headers=headers)

    assert first.status_code == 201
    assert second.status_code == 200
    assert second.json()["id"] == first.json()["id"]
    assert second.json()["replayed"] is True
    # The password is shown once and is not kept anywhere to replay.
    assert second.json()["temporary_password"] is None
    assert (
        await admin_db.fetchval("select count(*) from app.profiles where email = $1", body["email"])
        == 1
    )
    stored = await admin_db.fetchval(
        "select response_body::text from app.idempotency_keys where user_id = $1 and key = $2",
        admin.id,
        headers["Idempotency-Key"],
    )
    assert first.json()["temporary_password"] not in stored


async def test_same_key_with_a_different_request_is_refused(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    headers = {**admin.headers, **idem()}
    await client.post(STUDENTS, json=await new_student_body(world), headers=headers)
    response = await client.post(STUDENTS, json=await new_student_body(world), headers=headers)
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "idempotency_key_reused"


async def test_idempotency_key_is_required(client: httpx.AsyncClient, world: World) -> None:
    admin = await world.user("admin")
    response = await client.post(
        STUDENTS, json=await new_student_body(world), headers=admin.headers
    )
    assert response.status_code == 422


async def test_duplicate_email_is_refused(client: httpx.AsyncClient, world: World) -> None:
    admin = await world.user("admin")
    body = await new_student_body(world)
    assert (await create(client, admin, body)).status_code == 201
    again = await create(client, admin, body)
    assert again.status_code == 409
    assert again.json()["error"]["code"] == "email_in_use"


async def test_failed_creation_leaves_nothing_behind(
    client: httpx.AsyncClient,
    world: World,
    admin_db: asyncpg.Pool[Any],
    auth_admin: FakeAuthAdmin,
) -> None:
    """The login is created first; if the enrollments then fail, the login is removed."""
    admin = await world.user("admin")
    body = await new_student_body(
        world, enrollments=[{"course_id": str(uuid.uuid4()), "fee_amount": "100"}]
    )

    response = await create(client, admin, body)

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "unknown_course"
    assert (
        await admin_db.fetchval("select count(*) from auth.users where email = $1", body["email"])
        == 0
    )
    assert (
        await admin_db.fetchval("select count(*) from app.profiles where email = $1", body["email"])
        == 0
    )
    assert len(auth_admin.deleted) >= 1


async def test_unknown_fields_and_bad_values_are_rejected(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    cases: list[dict[str, Any]] = [
        await new_student_body(world, role="admin"),
        await new_student_body(world, must_change_password=False),
        await new_student_body(world, email="not-an-email"),
        await new_student_body(world, full_name=""),
        await new_student_body(world, enrollments=[]),
        await new_student_body(
            world,
            enrollments=[
                {"course_id": str(await world.course_id("communication")), "fee_amount": "-1"}
            ],
        ),
    ]
    for body in cases:
        response = await create(client, admin, body)
        assert response.status_code == 422, body
        assert response.json()["error"]["code"] == "validation_error"


async def test_fee_totals_are_derived_from_enrollments_and_payments(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    created = (await create(client, admin, await new_student_body(world))).json()
    url = f"{STUDENTS}/{created['id']}"

    before = (await client.get(url, headers=admin.headers)).json()
    assert (before["total_fee"], before["total_paid"], before["total_due"]) == (
        "8000.00",
        "0.00",
        "8000.00",
    )

    enrollment_id = uuid.UUID(before["enrollments"][0]["id"])
    await admin_db.execute(
        "insert into app.payments (user_id, enrollment_id, amount, mode) values ($1, $2, 2500, 'upi')",
        uuid.UUID(created["id"]),
        enrollment_id,
    )
    # Changing a course fee changes the total with no extra bookkeeping.
    await admin_db.execute(
        "update app.enrollments set fee_amount = 6000 where id = $1", enrollment_id
    )

    after = (await client.get(url, headers=admin.headers)).json()
    assert (after["total_fee"], after["total_paid"], after["total_due"]) == (
        "9000.00",
        "2500.00",
        "6500.00",
    )
    assert after["enrollments"][0]["due_amount"] == "3500.00"


async def test_list_is_paginated_and_capped(client: httpx.AsyncClient, world: World) -> None:
    admin = await world.user("admin")
    marker = uuid.uuid4().hex[:8]
    for i in range(3):
        await create(client, admin, await new_student_body(world, full_name=f"Zed{marker} {i}"))

    page = await client.get(
        STUDENTS, params={"q": f"Zed{marker}", "limit": 2}, headers=admin.headers
    )
    assert page.status_code == 200
    assert len(page.json()["items"]) == 2
    assert page.json()["page"] == {"total": 3, "limit": 2, "offset": 0}

    rest = await client.get(
        STUDENTS, params={"q": f"Zed{marker}", "limit": 2, "offset": 2}, headers=admin.headers
    )
    assert len(rest.json()["items"]) == 1

    too_big = await client.get(STUDENTS, params={"limit": 101}, headers=admin.headers)
    assert too_big.status_code == 422


async def test_search_treats_wildcards_as_plain_text(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    response = await client.get(STUDENTS, params={"q": "%"}, headers=admin.headers)
    assert response.status_code == 200
    assert response.json()["page"]["total"] == 0


async def test_missing_student_is_not_found_not_an_error(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    response = await client.get(f"{STUDENTS}/{uuid.uuid4()}", headers=admin.headers)
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"


async def test_enrolling_a_general_user_makes_them_a_student(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    user = await world.user("user")
    course = str(await world.course_id("ielts-preparation"))

    response = await client.post(
        f"/api/v1/admin/users/{user.id}/enrollments",
        json={"enrollments": [{"course_id": course, "fee_amount": "12000"}]},
        headers=admin.headers,
    )

    assert response.status_code == 201, response.text
    me = (await client.get("/api/v1/me", headers=user.headers)).json()
    assert me["role"] == "student"
    assert me["enrollments"][0]["course_slug"] == "ielts-preparation"


async def test_only_admins_can_create_students(client: httpx.AsyncClient, world: World) -> None:
    body = await new_student_body(world)
    for role in ("user", "student", "trainer"):
        actor = await world.user(role)
        response = await client.post(STUDENTS, json=body, headers={**actor.headers, **idem()})
        assert response.status_code == 403, role
        assert response.json()["error"]["code"] == "forbidden"
