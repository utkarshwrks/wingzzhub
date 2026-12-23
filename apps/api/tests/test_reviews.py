"""Resume and LinkedIn review: submitting, the staff queue, and no orphaned files."""

from __future__ import annotations

import uuid
from typing import Any

import asyncpg
import httpx
from fastapi import FastAPI

from app.modules.reviews import linkedin_url
from tests.conftest import Actor, World, make_token
from tests.helpers_people import (
    API,
    audit_actions,
    completed_resume_upload,
    review_student,
    upload_status,
)

RESUME = f"{API}/reviews/resume"
LINKEDIN = f"{API}/reviews/linkedin"
QUEUE = f"{API}/staff/submissions"
PROFILE = "https://www.linkedin.com/in/asha-verma-123/"


async def submit_linkedin(
    client: httpx.AsyncClient, actor: Actor, url: str = PROFILE
) -> httpx.Response:
    return await client.post(LINKEDIN, json={"url": url}, headers=actor.headers)


async def test_student_submits_a_linkedin_link(client: httpx.AsyncClient, world: World) -> None:
    student = await review_student(world)

    response = await submit_linkedin(client, student, "HTTPS://IN.LinkedIn.com/in/asha-verma")

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["kind"] == "linkedin"
    assert body["status"] == "pending"
    assert body["url"] == "https://in.linkedin.com/in/asha-verma"
    assert body["feedback"] is None
    listed = (await client.get(LINKEDIN, headers=student.headers)).json()
    assert [s["id"] for s in listed] == [body["id"]]


async def test_linkedin_link_must_be_an_https_linkedin_address(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await review_student(world)
    bad = [
        "http://www.linkedin.com/in/asha",
        "https://evil.example/in/asha",
        "https://linkedin.com.evil.example/in/asha",
        "https://notlinkedin.com/in/asha",
        "https://www.linkedin.com@evil.example/in/asha",
        "https://evil.example/?https://www.linkedin.com/in/asha",
        "https://www.linkedin.com:8443/in/asha",
        "https://www.linkedin.com",
        "https://www.linkedin.com/",
        "javascript:alert(1)//linkedin.com/",
        "//www.linkedin.com/in/asha",
        "www.linkedin.com/in/asha",
        "https://www.linkedin.com/in/a b",
        "https://www.linkedin.com/in/" + "a" * 500,
        "",
    ]
    for url in bad:
        response = await submit_linkedin(client, student, url)
        assert response.status_code == 422, url
        assert response.json()["error"]["code"] == "validation_error"
        # The reply names the field, with a message a person can act on.
        assert response.json()["error"]["details"][0]["field"] == "url"

    with_extra = await client.post(
        LINKEDIN,
        json={"url": PROFILE, "status": "reviewed", "feedback": "great"},
        headers=student.headers,
    )
    assert with_extra.status_code == 422
    assert (
        await admin_db.fetchval(
            "select count(*) from app.submissions where user_id = $1", student.id
        )
        == 0
    )


async def test_only_a_profile_link_is_accepted(client: httpx.AsyncClient, world: World) -> None:
    """Company, school, post and feed links are LinkedIn links, but not profiles."""
    student = await review_student(world)
    not_profiles = [
        "https://www.linkedin.com/company/wingz-academy/",
        "https://www.linkedin.com/school/some-university/",
        "https://www.linkedin.com/posts/asha-verma_activity-123",
        "https://www.linkedin.com/feed/",
        "https://www.linkedin.com/pulse/how-to-interview-asha-verma",
        "https://www.linkedin.com/jobs/view/123456",
        "https://www.linkedin.com/in/",
        "https://www.linkedin.com/in",
        "https://www.linkedin.com/in//",
        "https://www.linkedin.com/in/asha/detail/recent-activity/",
        "https://www.linkedin.com/in/../company/wingz",
        "https://www.linkedin.com/in/..",
        "https://www.linkedin.com/in/%2e%2e",
        "https://www.linkedin.com/in/%2E%2e/",
        "https://www.linkedin.com/IN/asha",
        "https://www.linkedin.com/in/asha.verma",
        "https://www.linkedin.com/company/x?next=/in/asha",
        "https://www.linkedin.com/company/x#/in/asha",
    ]
    for url in not_profiles:
        response = await submit_linkedin(client, student, url)
        assert response.status_code == 422, url
        detail = response.json()["error"]["details"][0]
        assert detail["field"] == "url"
        assert "/in/your-name" in detail["message"]

    profiles = [
        "https://www.linkedin.com/in/asha-verma-123",
        "https://in.linkedin.com/in/asha_verma/",
        "https://linkedin.com/in/asha-verma?utm_source=share",
    ]
    for url in profiles:
        response = await submit_linkedin(client, student, url)
        assert response.status_code == 201, url
        assert response.json()["url"] == url


def test_profile_handles_in_other_alphabets_are_accepted() -> None:
    assert linkedin_url("https://www.linkedin.com/in/%E0%A4%86%E0%A4%B6%E0%A4%BE-1/").endswith(
        "/in/%E0%A4%86%E0%A4%B6%E0%A4%BE-1/"
    )


async def test_fourth_pending_submission_is_refused(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await review_student(world)
    trainer = await world.user("trainer")
    ids = []
    for _ in range(3):
        response = await submit_linkedin(client, student)
        assert response.status_code == 201
        ids.append(response.json()["id"])

    fourth = await submit_linkedin(client, student)
    assert fourth.status_code == 409
    assert fourth.json()["error"]["code"] == "too_many_pending"

    # One picked up for review still counts; one finished frees a place.
    await client.post(f"{QUEUE}/{ids[0]}/start", headers=trainer.headers)
    assert (await submit_linkedin(client, student)).status_code == 409
    await client.post(
        f"{QUEUE}/{ids[0]}/review", json={"feedback": "Good."}, headers=trainer.headers
    )
    assert (await submit_linkedin(client, student)).status_code == 201
    assert len((await client.get(LINKEDIN, headers=student.headers)).json()) == 4


async def test_student_submits_an_uploaded_resume(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await review_student(world)
    upload_id = await completed_resume_upload(world, student)

    response = await client.post(
        RESUME, json={"upload_id": str(upload_id)}, headers=student.headers
    )

    assert response.status_code == 201, response.text
    body = response.json()
    assert (body["kind"], body["status"], body["file_name"]) == (
        "resume",
        "pending",
        "my-resume.pdf",
    )
    # Where the file is stored never reaches the browser.
    assert "resumes/" not in response.text
    assert "storage_key" not in response.text
    assert await upload_status(world, upload_id) == "attached"

    # The same upload cannot become a second submission.
    again = await client.post(RESUME, json={"upload_id": str(upload_id)}, headers=student.headers)
    assert again.status_code == 409
    assert again.json()["error"]["code"] == "upload_state"
    assert await upload_status(world, upload_id) == "attached"
    assert (
        await admin_db.fetchval(
            "select count(*) from app.submissions where user_id = $1", student.id
        )
        == 1
    )


async def test_failed_resume_submit_leaves_the_upload_discarded(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    """The old app left the file in the bucket when the save failed."""
    student = await review_student(world)
    for _ in range(3):
        upload_id = await completed_resume_upload(world, student)
        ok = await client.post(RESUME, json={"upload_id": str(upload_id)}, headers=student.headers)
        assert ok.status_code == 201

    orphan = await completed_resume_upload(world, student)
    refused = await client.post(RESUME, json={"upload_id": str(orphan)}, headers=student.headers)

    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "too_many_pending"
    assert refused.json()["error"]["request_id"]
    row = await admin_db.fetchrow(
        "select status::text as status, failure_reason, discarded_at from app.uploads where id = $1",
        orphan,
    )
    assert row is not None
    # Committed, although the request failed: this is the list of files to delete.
    assert (row["status"], row["failure_reason"]) == ("deleted", "submission_failed")
    assert row["discarded_at"] is not None
    assert (
        await admin_db.fetchval(
            "select count(*) from app.submissions where user_id = $1 and kind = 'resume'",
            student.id,
        )
        == 3
    )

    # A course the student is not in: refused, and that upload is discarded too.
    other = await review_student(world)
    upload_id = await completed_resume_upload(world, other)
    wrong_course = await client.post(
        RESUME,
        json={
            "upload_id": str(upload_id),
            "course_id": str(await world.course_id("ielts-preparation")),
        },
        headers=other.headers,
    )
    assert wrong_course.status_code == 403
    assert await upload_status(world, upload_id) == "deleted"


async def test_resume_submit_cannot_use_or_discard_someone_elses_upload(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    alice = await review_student(world)
    mallory = await review_student(world)
    alices_upload = await completed_resume_upload(world, alice)
    unfinished = await completed_resume_upload(world, mallory, status="initiated")

    stolen = await client.post(
        RESUME, json={"upload_id": str(alices_upload)}, headers=mallory.headers
    )
    assert stolen.status_code == 404
    assert stolen.json()["error"]["code"] == "not_found"
    assert await upload_status(world, alices_upload) == "completed"

    missing = await client.post(
        RESUME, json={"upload_id": str(uuid.uuid4())}, headers=mallory.headers
    )
    assert missing.status_code == 404

    # An upload still in progress is refused but not thrown away.
    early = await client.post(RESUME, json={"upload_id": str(unfinished)}, headers=mallory.headers)
    assert early.status_code == 409
    assert early.json()["error"]["code"] == "upload_state"
    assert await upload_status(world, unfinished) == "initiated"
    assert (
        await admin_db.fetchval(
            "select count(*) from app.submissions where user_id = $1", mallory.id
        )
        == 0
    )


async def test_reviews_are_closed_to_people_without_the_feature(
    client: httpx.AsyncClient, world: World
) -> None:
    outsiders = [await world.user("user"), await world.student("spoken-english")]
    for actor in outsiders:
        upload_id = await completed_resume_upload(world, actor)
        attempts = [
            await submit_linkedin(client, actor),
            await client.get(LINKEDIN, headers=actor.headers),
            await client.get(RESUME, headers=actor.headers),
            await client.post(RESUME, json={"upload_id": str(upload_id)}, headers=actor.headers),
        ]
        for response in attempts:
            assert response.status_code == 403
            assert response.json()["error"]["code"] == "feature_not_available"


async def test_student_cannot_see_or_review_another_students_submission(
    client: httpx.AsyncClient, world: World
) -> None:
    alice = await review_student(world)
    bob = await review_student(world)
    bobs = (await submit_linkedin(client, bob, "https://www.linkedin.com/in/bob-secret/")).json()
    upload_id = await completed_resume_upload(world, bob)
    await client.post(RESUME, json={"upload_id": str(upload_id)}, headers=bob.headers)

    for path in (LINKEDIN, RESUME):
        mine = await client.get(path, params={"user_id": str(bob.id)}, headers=alice.headers)
        assert mine.status_code == 200
        assert mine.json() == []

    for method, path in (
        ("GET", QUEUE),
        ("GET", f"{QUEUE}/{bobs['id']}"),
        ("POST", f"{QUEUE}/{bobs['id']}/start"),
        ("POST", f"{QUEUE}/{bobs['id']}/review"),
        ("POST", f"{QUEUE}/{bobs['id']}/file-link"),
        ("DELETE", f"{API}/admin/submissions/{bobs['id']}"),
    ):
        response = await client.request(method, path, json={"feedback": "x"}, headers=alice.headers)
        assert response.status_code == 403, path
        assert "bob-secret" not in response.text


async def test_trainer_reviews_and_the_student_sees_the_feedback(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await world.user("student", full_name="Queue Student")
    await world.enroll(student, "campus-placement")
    trainer = await world.user("trainer", full_name="Tara Trainer")
    submission = (await submit_linkedin(client, student)).json()
    sid = submission["id"]

    queue = await client.get(
        QUEUE,
        params={"kind": "linkedin", "status": "pending", "student_id": str(student.id)},
        headers=trainer.headers,
    )
    assert queue.status_code == 200, queue.text
    assert queue.json()["page"]["total"] == 1
    item = queue.json()["items"][0]
    assert (item["id"], item["student_name"], item["url"]) == (sid, "Queue Student", PROFILE)

    started = await client.post(f"{QUEUE}/{sid}/start", headers=trainer.headers)
    assert started.status_code == 200, started.text
    assert (started.json()["status"], started.json()["reviewer_name"]) == (
        "in_review",
        "Tara Trainer",
    )
    # A draft or half-written note is not shown early.
    mine = (await client.get(LINKEDIN, headers=student.headers)).json()[0]
    assert (mine["status"], mine["feedback"]) == ("in_review", None)

    for body in (
        {},
        {"feedback": ""},
        {"feedback": "ok", "reviewed_by": str(student.id)},
        {"feedback": "ok", "status": "pending"},
        {"feedback": "x" * 10_001},
    ):
        assert (
            await client.post(f"{QUEUE}/{sid}/review", json=body, headers=trainer.headers)
        ).status_code == 422

    reviewed = await client.post(
        f"{QUEUE}/{sid}/review", json={"feedback": "Add a headline."}, headers=trainer.headers
    )
    assert reviewed.status_code == 200, reviewed.text
    body = reviewed.json()
    assert (body["status"], body["feedback"], body["reviewer_id"]) == (
        "reviewed",
        "Add a headline.",
        str(trainer.id),
    )
    assert body["reviewed_at"] is not None

    mine = (await client.get(LINKEDIN, headers=student.headers)).json()[0]
    assert (mine["status"], mine["feedback"]) == ("reviewed", "Add a headline.")
    assert mine["reviewed_at"] is not None
    # The student is not told who reviewed it, only what was said.
    assert "Tara" not in str(mine)

    restart = await client.post(f"{QUEUE}/{sid}/start", headers=trainer.headers)
    assert restart.status_code == 409
    assert restart.json()["error"]["code"] == "already_reviewed"
    assert (await client.get(f"{QUEUE}/{uuid.uuid4()}", headers=trainer.headers)).status_code == 404

    assert await audit_actions(world, trainer) == [
        "submission.review_started",
        "submission.reviewed",
    ]
    logged = await admin_db.fetchval(
        "select string_agg(details::text, ' ') from app.audit_log where actor_id = $1", trainer.id
    )
    assert "headline" not in logged

    by_status = await client.get(
        QUEUE, params={"status": "reviewed", "student_id": str(student.id)}, headers=trainer.headers
    )
    assert [i["id"] for i in by_status.json()["items"]] == [sid]
    assert (
        await client.get(QUEUE, params={"kind": "writing"}, headers=trainer.headers)
    ).status_code == 422
    assert (
        await client.get(QUEUE, params={"limit": 101}, headers=trainer.headers)
    ).status_code == 422


async def test_queue_filters_by_course(client: httpx.AsyncClient, world: World) -> None:
    student = await review_student(world)
    trainer = await world.user("trainer")
    course = str(await world.course_id("campus-placement"))
    with_course = await client.post(
        LINKEDIN, json={"url": PROFILE, "course_id": course}, headers=student.headers
    )
    assert with_course.status_code == 201, with_course.text
    await submit_linkedin(client, student)
    not_enrolled = await client.post(
        LINKEDIN,
        json={"url": PROFILE, "course_id": str(await world.course_id("ielts-preparation"))},
        headers=student.headers,
    )
    assert not_enrolled.status_code == 403

    listed = await client.get(
        QUEUE, params={"course_id": course, "student_id": str(student.id)}, headers=trainer.headers
    )
    assert [i["id"] for i in listed.json()["items"]] == [with_course.json()["id"]]
    assert listed.json()["items"][0]["course_title"]


async def test_staff_open_a_resume_through_a_short_lived_link(
    app: FastAPI, client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await review_student(world)
    trainer = await world.user("trainer")
    upload_id = await completed_resume_upload(world, student)
    sid = (
        await client.post(RESUME, json={"upload_id": str(upload_id)}, headers=student.headers)
    ).json()["id"]
    linkedin = (await submit_linkedin(client, student)).json()["id"]

    item = (await client.get(f"{QUEUE}/{sid}", headers=trainer.headers)).json()
    assert (item["file_name"], item["content_type"], item["size_bytes"]) == (
        "my-resume.pdf",
        "application/pdf",
        2048,
    )
    assert "resumes/" not in str(item)

    link = await client.post(f"{QUEUE}/{sid}/file-link", headers=trainer.headers)
    assert link.status_code == 200, link.text
    url = link.json()["url"]
    assert "resumes/" not in url

    opened = await client.get(url, headers=trainer.headers)
    assert opened.status_code == 307
    assert opened.headers["location"].startswith("https://storage.test/resumes/")
    # A file a student sent is saved, never opened inside the browser.
    assert "disposition=attachment" in opened.headers["location"]
    assert opened.headers["cache-control"] == "no-store"
    assert (
        await admin_db.fetchval(
            "select count(*) from app.access_log where user_id = $1 "
            "and resource_type = 'submission_file' and resource_id = $2",
            trainer.id,
            uuid.UUID(sid),
        )
        == 1
    )

    # The link is bound to the staff member and the session it was made for.
    other_trainer = await world.user("trainer")
    assert (await client.get(url, headers=other_trainer.headers)).status_code == 403
    new_session = await world.session(trainer.id)
    relogged = {"Authorization": f"Bearer {make_token(trainer.id, new_session)}"}
    assert (await client.get(url, headers=relogged)).status_code == 403
    # The owner cannot use the staff route, and nor can anyone with a tampered link.
    assert (await client.get(url, headers=student.headers)).status_code == 403
    assert (await client.get(url[:-3] + "AAA", headers=trainer.headers)).status_code == 403

    # A link made for a submission opens nothing on the lesson-file route, and the reverse.
    token = url.split("token=")[1]
    wrong_door = await client.get(f"{API}/media", params={"token": token}, headers=trainer.headers)
    assert wrong_door.status_code == 403
    assert wrong_door.json()["error"]["code"] == "media_link_invalid"
    lesson = await world.lesson("spoken-english")
    lesson_link = await client.post(
        f"{API}/lesson-assets/{lesson['asset']}/link", headers=trainer.headers
    )
    lesson_token = lesson_link.json()["url"].split("token=")[1]
    crossed = await client.get(
        f"{API}/staff/submission-files", params={"token": lesson_token}, headers=trainer.headers
    )
    assert crossed.status_code == 403
    assert crossed.json()["error"]["code"] == "media_link_invalid"

    no_file = await client.post(f"{QUEUE}/{linkedin}/file-link", headers=trainer.headers)
    assert no_file.status_code == 400
    assert no_file.json()["error"]["code"] == "no_file"

    # Without storage configured the answer is a clear 503, not a crash.
    storage, app.state.storage = app.state.storage, None
    try:
        down = await client.get(url, headers=trainer.headers)
    finally:
        app.state.storage = storage
    assert down.status_code == 503
    assert down.json()["error"]["code"] == "storage_not_configured"


async def test_only_an_admin_deletes_a_submission_and_its_file_is_released(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await review_student(world)
    trainer = await world.user("trainer")
    admin = await world.user("admin")
    upload_id = await completed_resume_upload(world, student)
    sid = (
        await client.post(RESUME, json={"upload_id": str(upload_id)}, headers=student.headers)
    ).json()["id"]
    path = f"{API}/admin/submissions/{sid}"

    for actor in (student, trainer):
        assert (await client.delete(path, headers=actor.headers)).status_code == 403
    assert (
        await admin_db.fetchval(
            "select count(*) from app.submissions where id = $1", uuid.UUID(sid)
        )
        == 1
    )

    deleted = await client.delete(path, headers=admin.headers)
    assert deleted.status_code == 204
    assert (await client.delete(path, headers=admin.headers)).status_code == 404
    assert (await client.get(RESUME, headers=student.headers)).json() == []
    # The stored file is queued for deletion, not forgotten.
    assert await upload_status(world, upload_id) == "deleted"
    assert await audit_actions(world, admin) == ["submission.deleted"]
