"""Attacks made straight at the API, as someone with their own script would.

Each test plays a signed-in user with a valid token who ignores the web app
and calls the API directly, trying to reach something they are not allowed.
"""

from __future__ import annotations

import time
import uuid
from typing import Any

import asyncpg
import httpx
from fastapi import FastAPI

from app.core.media_tokens import MediaGrant
from tests.conftest import Actor, World, api_routes, make_token

API = "/api/v1"


# --- 1. A student calling admin routes ---------------------------------------


async def test_non_admins_are_rejected_by_every_admin_route(
    app: FastAPI, client: httpx.AsyncClient, world: World
) -> None:
    admin_routes = [r for r in api_routes(app) if r.path.startswith(f"{API}/admin")]
    assert len(admin_routes) >= 9

    for role in ("user", "student", "trainer"):
        actor = await world.user(role)
        for route in admin_routes:
            for method in route.methods:
                response = await client.request(
                    method,
                    route.example_path(),
                    json={},
                    headers={**actor.headers, "Idempotency-Key": uuid.uuid4().hex},
                )
                assert response.status_code == 403, f"{role} {method} {route.path}"
                assert response.json()["error"]["code"] == "forbidden"


async def test_student_cannot_change_feature_access(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await world.student()
    response = await client.put(
        f"{API}/admin/features/ai_practice", json={"mode": "all_users"}, headers=student.headers
    )
    assert response.status_code == 403
    mode = await admin_db.fetchval(
        "select mode from app.feature_access where feature_key = 'ai_practice'"
    )
    assert mode == "coming_soon"


# --- 2. Reading another student's data ---------------------------------------


async def test_student_cannot_read_another_student(client: httpx.AsyncClient, world: World) -> None:
    alice = await world.student()
    bob = await world.student()

    # There is no route that takes "which student" from a non-admin at all:
    # /me always answers for the caller, whatever else is sent.
    spoofed = await client.get(
        f"{API}/me", params={"id": str(bob.id), "user_id": str(bob.id)}, headers=alice.headers
    )
    assert spoofed.json()["id"] == str(alice.id)

    assert (
        await client.get(f"{API}/admin/students/{bob.id}", headers=alice.headers)
    ).status_code == 403
    assert (
        await client.patch(
            f"{API}/me", json={"id": str(bob.id), "full_name": "Hacked"}, headers=alice.headers
        )
    ).status_code == 422


async def test_token_with_another_users_id_needs_their_signature_and_session(
    client: httpx.AsyncClient, world: World
) -> None:
    alice = await world.student()
    bob = await world.student()
    forged = make_token(bob.id, alice.session_id)
    response = await client.get(f"{API}/me", headers={"Authorization": f"Bearer {forged}"})
    assert response.status_code == 401


# --- 3. Fetching quiz answers -------------------------------------------------


async def test_quiz_questions_never_include_the_answer(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await world.student("spoken-english")
    quiz = await world.quiz("spoken-english")

    await world.register_device(client, student)

    response = await client.post(f"{API}/quizzes/{quiz['quiz']}/start", headers=student.headers)

    assert response.status_code == 200
    questions = response.json()["questions"]
    assert len(questions) == 1
    assert set(questions[0]) == {"id", "position", "prompt", "options"}
    assert "correct_index" not in response.text
    assert "explanation" not in response.text


async def test_quiz_is_closed_before_it_starts_and_to_other_courses(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await world.student("spoken-english")
    upcoming = await world.quiz("spoken-english", opens_in_minutes=30)
    draft = await world.quiz("spoken-english", published=False)
    other_course = await world.quiz("ielts-preparation")

    await world.register_device(client, student)

    for quiz, status, code in (
        (upcoming, 409, "quiz_not_open"),
        (draft, 404, "not_found"),
        (other_course, 404, "not_found"),
    ):
        response = await client.post(f"{API}/quizzes/{quiz['quiz']}/start", headers=student.headers)
        assert response.status_code == status
        assert response.json()["error"]["code"] == code
        assert "prompt" not in response.text
        # The Phase 1 read-only route is gone: questions only come from a started attempt.
        old = await client.get(f"{API}/quizzes/{quiz['quiz']}/questions", headers=student.headers)
        assert old.status_code in (404, 405)


# --- 4. Opening content they are not enrolled in ------------------------------


async def test_student_cannot_open_a_lesson_of_another_course(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await world.student("spoken-english")
    await world.register_device(client, student)
    own = await world.lesson("spoken-english")
    other = await world.lesson("ielts-preparation")

    assert (
        await client.get(f"{API}/lessons/{own['lesson']}", headers=student.headers)
    ).status_code == 200

    lesson = await client.get(f"{API}/lessons/{other['lesson']}", headers=student.headers)
    assert lesson.status_code == 403
    assert lesson.json()["error"]["code"] == "not_enrolled"
    assert "Use it for habits" not in lesson.text

    course = await client.get(
        f"{API}/courses/{await world.course_id('ielts-preparation')}", headers=student.headers
    )
    assert course.status_code == 403

    link = await client.post(f"{API}/lesson-assets/{other['asset']}/link", headers=student.headers)
    assert link.status_code in (403, 404)


async def test_general_user_cannot_open_any_lesson(client: httpx.AsyncClient, world: World) -> None:
    user = await world.user("user")
    lesson = await world.lesson("spoken-english")
    response = await client.get(f"{API}/lessons/{lesson['lesson']}", headers=user.headers)
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "feature_not_available"


async def test_expired_or_paused_enrollment_gives_no_access(
    client: httpx.AsyncClient, world: World
) -> None:
    lesson = await world.lesson("communication")
    expired = await world.student("communication", access_days=-1)
    paused = await world.student("communication", status="paused")
    not_started = await world.student("communication", starts_days_ago=-3)

    for student in (expired, paused, not_started):
        await world.register_device(client, student)
        response = await client.get(f"{API}/lessons/{lesson['lesson']}", headers=student.headers)
        assert response.status_code == 403
        assert "Use it for habits" not in response.text


async def test_unpublished_lesson_is_hidden_from_enrolled_students(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await world.student("spoken-english")
    await world.register_device(client, student)
    draft = await world.lesson("spoken-english", published=False)
    response = await client.get(f"{API}/lessons/{draft['lesson']}", headers=student.headers)
    assert response.status_code == 404


async def test_lesson_response_never_reveals_where_files_are_stored(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await world.student("spoken-english")
    await world.register_device(client, student)
    lesson = await world.lesson("spoken-english")
    response = await client.get(f"{API}/lessons/{lesson['lesson']}", headers=student.headers)
    assert response.status_code == 200
    assert "storage_key" not in response.text
    assert "lessons/" not in response.text


# --- 5. Media links ------------------------------------------------------------


async def _media_link(client: httpx.AsyncClient, student: Actor, asset_id: uuid.UUID) -> str:
    response = await client.post(f"{API}/lesson-assets/{asset_id}/link", headers=student.headers)
    assert response.status_code == 200, response.text
    url: str = response.json()["url"]
    return url


async def test_media_link_redirects_to_a_short_lived_storage_url(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await world.student("spoken-english")
    await world.register_device(client, student)
    lesson = await world.lesson("spoken-english")

    url = await _media_link(client, student, lesson["asset"])
    response = await client.get(url, headers=student.headers)

    assert response.status_code == 307
    assert response.headers["location"].startswith("https://storage.test/lessons/")
    assert "expires_in=60" in response.headers["location"]


async def test_expired_media_link_is_refused(
    app: FastAPI, client: httpx.AsyncClient, world: World
) -> None:
    student = await world.student("spoken-english")
    await world.register_device(client, student)
    lesson = await world.lesson("spoken-english")

    signer = app.state.media_signer
    expired = signer.encode(
        MediaGrant(lesson["asset"], student.id, student.session_id, int(time.time()) - 1)
    )
    response = await client.get(f"{API}/media", params={"token": expired}, headers=student.headers)

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "media_link_invalid"


async def test_media_link_cannot_be_used_by_another_user_or_session(
    client: httpx.AsyncClient, world: World
) -> None:
    owner = await world.student("spoken-english")
    friend = await world.student("spoken-english")  # also enrolled: the link is still not theirs
    for actor in (owner, friend):
        await world.register_device(client, actor)
    lesson = await world.lesson("spoken-english")
    url = await _media_link(client, owner, lesson["asset"])

    shared = await client.get(url, headers=friend.headers)
    assert shared.status_code == 403

    # The owner signs in again elsewhere: a link from the old session is dead.
    new_session = await world.session(owner.id)
    other_session = {
        "Authorization": f"Bearer {make_token(owner.id, new_session)}",
        "X-Device-Id": owner.device_id,
    }
    assert (await client.get(url, headers=other_session)).status_code == 403

    assert (await client.get(url)).status_code == 401  # and never without a sign-in


async def test_tampered_media_link_is_refused(client: httpx.AsyncClient, world: World) -> None:
    student = await world.student("spoken-english")
    await world.register_device(client, student)
    own = await world.lesson("spoken-english")
    other = await world.lesson("ielts-preparation")
    url = await _media_link(client, student, own["asset"])
    token = url.split("token=")[1]
    body, signature = token.split(".")

    import base64
    import json

    payload = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    payload["a"] = str(other["asset"])
    forged_body = base64.urlsafe_b64encode(json.dumps(payload).encode()).rstrip(b"=").decode()

    for forged in (f"{forged_body}.{signature}", f"{body}.{signature[:-2]}xx", "x" * 40):
        response = await client.get(
            f"{API}/media", params={"token": forged}, headers=student.headers
        )
        assert response.status_code == 403


async def test_media_link_stops_working_when_enrollment_ends(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await world.student("spoken-english")
    await world.register_device(client, student)
    lesson = await world.lesson("spoken-english")
    url = await _media_link(client, student, lesson["asset"])

    await admin_db.execute(
        "update app.enrollments set status = 'cancelled' where user_id = $1", student.id
    )

    assert (await client.get(url, headers=student.headers)).status_code == 403


# --- 6. A blocked student with a still-valid session ---------------------------


async def test_blocking_ends_access_on_the_next_request(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    student = await world.student("spoken-english")
    await world.register_device(client, student)
    lesson = await world.lesson("spoken-english")
    lesson_url = f"{API}/lessons/{lesson['lesson']}"
    media_url = await _media_link(client, student, lesson["asset"])
    assert (await client.get(lesson_url, headers=student.headers)).status_code == 200

    blocked = await client.post(
        f"{API}/admin/students/{student.id}/block", json={"reason": "fees"}, headers=admin.headers
    )
    assert blocked.status_code == 200
    assert blocked.json()["status"] == "blocked"

    # Same token, same session, not expired. Every door is now shut.
    for method, url in (
        ("GET", f"{API}/me"),
        ("GET", f"{API}/courses"),
        ("GET", lesson_url),
        ("GET", media_url),
        ("POST", f"{API}/lesson-assets/{lesson['asset']}/link"),
        ("POST", f"{API}/me/password"),
    ):
        response = await client.request(method, url, json={}, headers=student.headers)
        assert response.status_code == 403, url
        assert response.json()["error"]["code"] == "account_blocked"

    await client.post(f"{API}/admin/students/{student.id}/unblock", headers=admin.headers)
    assert (await client.get(lesson_url, headers=student.headers)).status_code == 200


# --- 7. Device limit ------------------------------------------------------------


async def test_student_is_limited_to_two_devices_and_one_at_a_time(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await world.student("spoken-english")
    lesson_url = f"{API}/lessons/{(await world.lesson('spoken-english'))['lesson']}"

    def on(device: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {student.token}", "X-Device-Id": device}

    phone, laptop, tablet = (uuid.uuid4().hex for _ in range(3))

    # No registered device: no content.
    assert (await client.get(lesson_url, headers=on(phone))).status_code == 403

    assert (await client.post(f"{API}/me/session", json={}, headers=on(phone))).json() == {
        "device": "ok"
    }
    assert (await client.get(lesson_url, headers=on(phone))).status_code == 200

    # Signing in on the laptop moves the account there.
    assert (await client.post(f"{API}/me/session", json={}, headers=on(laptop))).json() == {
        "device": "ok"
    }
    assert (await client.get(lesson_url, headers=on(laptop))).status_code == 200
    moved = await client.get(lesson_url, headers=on(phone))
    assert moved.status_code == 403
    assert moved.json()["error"]["code"] == "device_not_current"

    # A third device is refused and flagged for the admin.
    assert (await client.post(f"{API}/me/session", json={}, headers=on(tablet))).json() == {
        "device": "limit"
    }
    assert (await client.get(lesson_url, headers=on(tablet))).status_code == 403
    assert (
        await admin_db.fetchval(
            "select count(*) from app.security_flags where user_id = $1 and kind = 'device_limit'",
            student.id,
        )
        == 1
    )

    # Sending no device id, or someone else's, does not get around it.
    assert (
        await client.get(lesson_url, headers={"Authorization": f"Bearer {student.token}"})
    ).status_code == 403

    # The admin can clear the devices.
    admin = await world.user("admin")
    reset = await client.delete(f"{API}/admin/students/{student.id}/devices", headers=admin.headers)
    assert reset.status_code == 204
    assert (await client.post(f"{API}/me/session", json={}, headers=on(tablet))).json() == {
        "device": "ok"
    }


# --- 8. Logging and unusual patterns --------------------------------------------


async def test_every_lesson_and_file_open_is_logged(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await world.student("spoken-english")
    await world.register_device(client, student)
    lesson = await world.lesson("spoken-english")

    await client.get(f"{API}/lessons/{lesson['lesson']}", headers=student.headers)
    await _media_link(client, student, lesson["asset"])

    rows = await admin_db.fetch(
        "select resource_type::text, resource_id, session_id from app.access_log "
        "where user_id = $1 order by at",
        student.id,
    )
    assert [(r["resource_type"], r["resource_id"]) for r in rows] == [
        ("lesson", lesson["lesson"]),
        ("asset", lesson["asset"]),
    ]
    assert all(r["session_id"] == student.session_id for r in rows)


async def test_opening_many_lessons_quickly_raises_a_flag(
    world: World, admin_db: asyncpg.Pool[Any], as_api: Any
) -> None:
    student = await world.student("spoken-english")
    for _ in range(26):
        await as_api.run(student, "select app.log_access('lesson', $1, null)", uuid.uuid4())

    flags = await admin_db.fetch(
        "select kind::text, details from app.security_flags where user_id = $1", student.id
    )
    assert len(flags) == 1  # one flag, not one per extra lesson
    assert flags[0]["kind"] == "rapid_lesson_access"


# --- 9. Malformed and oversized input -------------------------------------------


async def test_sql_injection_attempts_are_inert(client: httpx.AsyncClient, world: World) -> None:
    admin = await world.user("admin")
    for payload in ("' or 1=1 --", "'; drop table app.profiles; --", "%' union select 1 --"):
        response = await client.get(
            f"{API}/admin/students", params={"q": payload}, headers=admin.headers
        )
        assert response.status_code == 200
        assert response.json()["page"]["total"] == 0

    bad_id = await client.get(f"{API}/admin/students/1 or 1=1", headers=admin.headers)
    assert bad_id.status_code == 422


async def test_errors_never_leak_internals(client: httpx.AsyncClient, world: World) -> None:
    student = await world.student()
    responses = [
        await client.get(f"{API}/lessons/not-a-uuid", headers=student.headers),
        await client.get(f"{API}/admin/overview", headers=student.headers),
        await client.post(f"{API}/me/session", content=b"{not json", headers=student.headers),
    ]
    for response in responses:
        assert response.status_code in (403, 422)
        text = response.text.lower()
        for leak in ("traceback", "asyncpg", "select ", "app.profiles", 'file "'):
            assert leak not in text
