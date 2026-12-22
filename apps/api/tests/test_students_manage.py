"""Admin: editing students, passwords, devices, general users, the dashboard."""

from __future__ import annotations

import uuid
from typing import Any

import asyncpg
import httpx
from fastapi import FastAPI

from tests.conftest import FakeAuthAdmin, World
from tests.helpers_people import API, on_other_device, record_payment, session_ending_auth

STUDENTS = f"{API}/admin/students"


async def test_student_edit_changes_details_and_courses_together(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    student = await world.student("spoken-english", fee=5000)
    english = str(await world.course_id("spoken-english"))
    ielts = str(await world.course_id("ielts-preparation"))

    response = await client.patch(
        f"{STUDENTS}/{student.id}",
        json={
            "full_name": "Asha Verma",
            "phone": "+91 90000 11111",
            "enrollments": [
                {"course_id": english, "fee_amount": "6500.00", "status": "paused"},
                {"course_id": ielts, "fee_amount": "12000"},
            ],
        },
        headers=admin.headers,
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["full_name"] == "Asha Verma"
    assert body["total_fee"] == "18500.00"
    by_course = {e["course_id"]: e for e in body["enrollments"]}
    assert by_course[english]["status"] == "paused"
    assert by_course[english]["fee_amount"] == "6500.00"
    # A field that was not sent is left alone.
    assert by_course[english]["access_until"] is not None
    assert by_course[ielts]["status"] == "active"

    audit = await admin_db.fetchrow(
        "select details::text as details from app.audit_log "
        "where entity_id = $1 and action = 'student.updated'",
        student.id,
    )
    assert audit is not None
    # Field names and ids only, never the values.
    assert "Asha" not in audit["details"]
    assert "90000" not in audit["details"]


async def test_student_edit_is_all_or_nothing(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    """The old app saved a student in three steps and could stop half way."""
    admin = await world.user("admin")
    student = await world.student("spoken-english", fee=5000)
    english = str(await world.course_id("spoken-english"))
    ielts = str(await world.course_id("ielts-preparation"))

    async def snapshot() -> tuple[Any, ...]:
        profile = await admin_db.fetchrow(
            "select full_name, phone from app.profiles where id = $1", student.id
        )
        rows = await admin_db.fetch(
            "select course_id, fee_amount, status, access_until, next_due_on "
            "from app.enrollments where user_id = $1 order by course_id",
            student.id,
        )
        assert profile is not None
        return (tuple(profile), [tuple(r) for r in rows])

    before = await snapshot()
    bad_requests: list[tuple[list[dict[str, Any]], str]] = [
        # The last item names a course that does not exist.
        (
            [
                {"course_id": english, "fee_amount": "9999"},
                {"course_id": ielts, "fee_amount": "100"},
                {"course_id": str(uuid.uuid4()), "fee_amount": "100"},
            ],
            "unknown_course",
        ),
        # The last item has an access date before the course started.
        (
            [
                {"course_id": english, "fee_amount": "9999", "status": "cancelled"},
                {"course_id": ielts, "access_until": "2001-01-01"},
            ],
            "invalid_dates",
        ),
        (
            [
                {"course_id": english, "fee_amount": "9999"},
                {"course_id": ielts, "status": "cancelled"},
            ],
            "not_enrolled_in_course",
        ),
    ]
    for enrollments, code in bad_requests:
        response = await client.patch(
            f"{STUDENTS}/{student.id}",
            json={"full_name": "Half Saved", "phone": None, "enrollments": enrollments},
            headers=admin.headers,
        )
        assert response.status_code == 400, response.text
        assert response.json()["error"]["code"] == code
        assert await snapshot() == before, code

    assert (
        await admin_db.fetchval(
            "select count(*) from app.audit_log where entity_id = $1 and action = 'student.updated'",
            student.id,
        )
        == 0
    )


async def test_removing_a_course_cancels_it_and_keeps_its_payments(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    student = await world.user("student")
    enrollment_id = await world.enroll(student, "spoken-english", fee=5000)
    assert (
        await record_payment(client, admin, student.id, enrollment_id=str(enrollment_id))
    ).status_code == 201

    response = await client.patch(
        f"{STUDENTS}/{student.id}",
        json={
            "enrollments": [
                {"course_id": str(await world.course_id("spoken-english")), "status": "cancelled"}
            ]
        },
        headers=admin.headers,
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["enrollments"][0]["status"] == "cancelled"
    assert body["total_fee"] == "0.00"
    assert body["total_paid"] == "1000.00"
    assert (
        await admin_db.fetchval("select count(*) from app.payments where user_id = $1", student.id)
        == 1
    )
    # The course is gone for the student at once.
    me = (await client.get(f"{API}/me", headers=student.headers)).json()
    assert me["enrollments"] == []


async def test_student_edit_rejects_fields_it_does_not_own(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    student = await world.student()
    for body in (
        {"role": "admin"},
        {"email": "new@example.com"},
        {"status": "blocked"},
        {"enrollments": [{"course_id": str(uuid.uuid4()), "paid_amount": "5"}]},
        {"full_name": ""},
        {"phone": "call me"},
    ):
        response = await client.patch(f"{STUDENTS}/{student.id}", json=body, headers=admin.headers)
        assert response.status_code == 422, body


async def test_list_filters_and_sorting(client: httpx.AsyncClient, world: World) -> None:
    admin = await world.user("admin")
    marker = f"Filt{uuid.uuid4().hex[:8]}"
    owing = await world.user("student", full_name=f"{marker} Owing")
    await world.enroll(owing, "spoken-english", fee=5000, access_days=3)
    cleared = await world.user("student", full_name=f"{marker} Cleared")
    cleared_enrollment = await world.enroll(cleared, "ielts-preparation", fee=1000)
    await record_payment(client, admin, cleared.id, enrollment_id=str(cleared_enrollment))
    free = await world.user("student", full_name=f"{marker} Free", status="blocked")
    await world.enroll(free, "spoken-english", fee=0)
    await world.register_device(client, owing)  # owing has signed in

    async def names(**params: Any) -> list[str]:
        response = await client.get(STUDENTS, params={"q": marker, **params}, headers=admin.headers)
        assert response.status_code == 200, response.text
        assert response.json()["page"]["total"] == len(response.json()["items"])
        return [i["full_name"].removeprefix(marker).strip() for i in response.json()["items"]]

    assert sorted(await names()) == ["Cleared", "Free", "Owing"]
    assert await names(fee_state="due") == ["Owing"]
    assert await names(fee_state="cleared") == ["Cleared"]
    assert await names(fee_state="no_fee") == ["Free"]
    assert await names(status="blocked") == ["Free"]
    assert await names(course_id=str(await world.course_id("ielts-preparation"))) == ["Cleared"]
    assert await names(signed_in="true") == ["Owing"]
    assert sorted(await names(signed_in="false")) == ["Cleared", "Free"]
    assert await names(expiring_within_days=7) == ["Owing"]
    assert await names(sort="name") == ["Cleared", "Free", "Owing"]
    assert (await names(sort="due"))[0] == "Owing"

    for bad in (
        {"sort": "full_name; drop table"},
        {"fee_state": "x"},
        {"expiring_within_days": -1},
    ):
        assert (await client.get(STUDENTS, params=bad, headers=admin.headers)).status_code == 422

    listed = await client.get(STUDENTS, params={"q": f"{marker} Owing"}, headers=admin.headers)
    assert listed.json()["items"][0]["last_sign_in_at"] is not None


async def test_reset_password_gives_a_new_one_once_and_forces_a_change(
    client: httpx.AsyncClient,
    world: World,
    admin_db: asyncpg.Pool[Any],
    auth_admin: FakeAuthAdmin,
) -> None:
    admin = await world.user("admin")
    student = await world.student()
    assert (await client.get(f"{API}/courses", headers=student.headers)).status_code == 200

    first = await client.post(f"{STUDENTS}/{student.id}/reset-password", headers=admin.headers)
    second = await client.post(f"{STUDENTS}/{student.id}/reset-password", headers=admin.headers)

    assert first.status_code == 200, first.text
    password = first.json()["temporary_password"]
    assert len(password) == 14
    assert second.json()["temporary_password"] != password
    assert auth_admin.passwords[student.id] == second.json()["temporary_password"]
    assert await admin_db.fetchval(
        "select must_change_password from app.profiles where id = $1", student.id
    )
    # Never stored: not in the audit log, not anywhere in the profile.
    logged = await admin_db.fetch(
        "select details::text as d from app.audit_log where entity_id = $1", student.id
    )
    assert len(logged) >= 2
    assert all(password not in row["d"] for row in logged)

    # Whatever session was open can do nothing until a new password is chosen.
    blocked = await client.get(f"{API}/courses", headers=student.headers)
    assert blocked.status_code == 403
    assert blocked.json()["error"]["code"] == "password_change_required"


async def test_reset_password_ends_the_sessions_that_were_open(
    app: FastAPI, client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    """Supabase Auth signs a user out everywhere when an admin changes the password.
    The fake used here does the same, and the API then refuses the old session."""
    admin = await world.user("admin")
    student = await world.student()
    assert (await client.get(f"{API}/me", headers=student.headers)).status_code == 200

    with session_ending_auth(app, admin_db):
        response = await client.post(
            f"{STUDENTS}/{student.id}/reset-password", headers=admin.headers
        )
    assert response.status_code == 200

    old = await client.get(f"{API}/me", headers=student.headers)
    assert old.status_code == 401
    assert old.json()["error"]["code"] == "session_revoked"
    changing = await client.post(
        f"{API}/me/password", json={"new_password": "attacker-chosen-99"}, headers=student.headers
    )
    assert changing.status_code == 401


async def test_reset_password_is_for_students_only(client: httpx.AsyncClient, world: World) -> None:
    admin = await world.user("admin")
    for role in ("admin", "trainer", "user"):
        other = await world.user(role)
        response = await client.post(f"{STUDENTS}/{other.id}/reset-password", headers=admin.headers)
        assert response.status_code == 404, role


async def test_admin_lists_and_removes_a_students_devices(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    student = await world.student()
    phone = on_other_device(student)
    await client.post(f"{API}/me/session", json={"device_label": "Laptop"}, headers=student.headers)
    await client.post(f"{API}/me/session", json={"device_label": "Phone"}, headers=phone.headers)

    listed = await client.get(f"{STUDENTS}/{student.id}/devices", headers=admin.headers)

    assert listed.status_code == 200
    devices = listed.json()
    assert [(d["label"], d["is_current"]) for d in devices] == [("Phone", True), ("Laptop", False)]
    # The device fingerprint never leaves the server.
    assert set(devices[0]) == {"id", "label", "is_current", "first_seen_at", "last_seen_at"}
    assert "hash" not in listed.text

    laptop = devices[1]["id"]
    other_student = await world.student()
    wrong_owner = await client.delete(
        f"{STUDENTS}/{other_student.id}/devices/{laptop}", headers=admin.headers
    )
    assert wrong_owner.status_code == 404
    removed = await client.delete(
        f"{STUDENTS}/{student.id}/devices/{laptop}", headers=admin.headers
    )
    assert removed.status_code == 204
    again = await client.delete(f"{STUDENTS}/{student.id}/devices/{laptop}", headers=admin.headers)
    assert again.status_code == 404
    assert (
        await admin_db.fetchval(
            "select count(*) from app.user_devices where user_id = $1", student.id
        )
        == 1
    )
    assert (
        await admin_db.fetchval(
            "select count(*) from app.audit_log where entity_id = $1 and action = 'student.device_removed'",
            student.id,
        )
        == 1
    )


async def test_general_users_are_listed_and_upgraded_by_enrolling(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    marker = f"Gen{uuid.uuid4().hex[:8]}"
    user = await world.user("user", full_name=f"{marker} Visitor")
    await world.user("student", full_name=f"{marker} Student")
    await world.user("trainer", full_name=f"{marker} Trainer")

    listed = await client.get(f"{API}/admin/users", params={"q": marker}, headers=admin.headers)
    assert listed.status_code == 200
    assert [u["id"] for u in listed.json()["items"]] == [str(user.id)]
    assert listed.json()["page"]["total"] == 1

    enrolled = await client.post(
        f"{API}/admin/users/{user.id}/enrollments",
        json={"enrollments": [{"course_id": str(await world.course_id("spoken-english"))}]},
        headers=admin.headers,
    )
    assert enrolled.status_code == 201, enrolled.text

    after = await client.get(f"{API}/admin/users", params={"q": marker}, headers=admin.headers)
    assert after.json()["page"]["total"] == 0
    students = await client.get(STUDENTS, params={"q": f"{marker} Visitor"}, headers=admin.headers)
    assert students.json()["page"]["total"] == 1


async def test_staff_cannot_be_enrolled_as_students(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    trainer = await world.user("trainer")
    response = await client.post(
        f"{API}/admin/users/{trainer.id}/enrollments",
        json={"enrollments": [{"course_id": str(await world.course_id("spoken-english"))}]},
        headers=admin.headers,
    )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "staff_cannot_enroll"


async def test_dashboard_has_expiring_access_dues_and_course_fees(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    student = await world.user("student", full_name="Expiring Soon")
    await world.enroll(student, "spoken-english", fee=987654, access_days=0)

    response = await client.get(f"{API}/admin/overview", headers=admin.headers)

    assert response.status_code == 200, response.text
    body = response.json()
    # The fields the web app already uses are still there.
    for key in (
        "students",
        "students_blocked",
        "general_users",
        "staff",
        "fees_total",
        "fees_collected",
        "fees_pending",
        "submissions_pending",
        "security_flags_open",
    ):
        assert key in body
    assert body["access_expiring_days"] == 7
    assert body["access_expiring_count"] >= 1
    assert body["access_expiring"][0]["days_left"] == 0
    assert len(body["access_expiring"]) <= 5
    assert body["top_pending_dues"][0]["student_id"] == str(student.id)
    assert body["top_pending_dues"][0]["total_due"] == "987654.00"
    assert len(body["course_fees"]) >= 5
    assert {
        "course_id",
        "course_title",
        "enrollments",
        "fee_total",
        "paid_total",
        "due_total",
    } == set(body["course_fees"][0])
