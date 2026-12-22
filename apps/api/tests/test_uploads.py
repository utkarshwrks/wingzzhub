"""Uploads: straight to storage in parts, verified by content, never orphaned."""

from __future__ import annotations

import io
import uuid
import zipfile
from typing import Any
from uuid import UUID

import asyncpg
import httpx
import pytest
from fastapi import FastAPI

from app.modules.uploads import PART_SIZE_BYTES, sniff_content_types
from tests.conftest import (
    EXE_BYTES,
    HTML_BYTES,
    MP3_BYTES,
    MP4_BYTES,
    PDF_BYTES,
    PNG_BYTES,
    FakeStorage,
    PartRefusedError,
    World,
    send_parts,
    start_upload,
    upload_file,
)

API = "/api/v1"
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


async def _key(db: asyncpg.Pool[Any], upload_id: str) -> str:
    key: str = await db.fetchval(
        "select storage_key from app.uploads where id = $1", UUID(upload_id)
    )
    return key


async def _status(db: asyncpg.Pool[Any], upload_id: str) -> tuple[str, str | None]:
    row = await db.fetchrow(
        "select status::text, failure_reason from app.uploads where id = $1", UUID(upload_id)
    )
    assert row is not None
    return row["status"], row["failure_reason"]


async def _lesson(world: World) -> str:
    return str((await world.lesson("spoken-english", with_file=False))["lesson"])


def _lesson_pdf(lesson_id: str, **overrides: Any) -> dict[str, Any]:
    return {
        "purpose": "lesson_asset",
        "filename": "notes.pdf",
        "content_type": "application/pdf",
        "asset_kind": "pdf",
        "lesson_id": lesson_id,
        **overrides,
    }


RESUME = {"purpose": "resume", "filename": "cv.pdf", "content_type": "application/pdf"}


# --- The happy path -----------------------------------------------------------


async def test_admin_uploads_a_file_and_no_response_says_where_it_is_stored(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    lesson_id = await _lesson(world)

    started = await start_upload(client, admin, PDF_BYTES, **_lesson_pdf(lesson_id))
    assert started.status_code == 201, started.text
    body = started.json()
    assert set(body) == {
        "upload_id",
        "part_size_bytes",
        "part_count",
        "max_bytes",
        "part_url_ttl_seconds",
        "expires_at",
    }
    assert body["part_count"] == 1
    assert body["part_size_bytes"] == PART_SIZE_BYTES
    key = await _key(admin_db, body["upload_id"])
    assert key.startswith("lessons/")

    await send_parts(client, storage, admin, body, PDF_BYTES)
    state = await client.get(f"{API}/uploads/{body['upload_id']}", headers=admin.headers)
    assert state.json()["status"] == "initiated"
    assert state.json()["parts"] == [{"part_number": 1, "size_bytes": len(PDF_BYTES)}]

    done = await client.post(f"{API}/uploads/{body['upload_id']}/complete", headers=admin.headers)
    assert done.status_code == 200, done.text
    assert done.json() == {
        "upload_id": body["upload_id"],
        "status": "completed",
        "content_type": "application/pdf",
        "size_bytes": len(PDF_BYTES),
    }
    assert storage.objects[key] == PDF_BYTES
    # Completing twice (a retry after a lost answer) changes nothing.
    again = await client.post(f"{API}/uploads/{body['upload_id']}/complete", headers=admin.headers)
    assert again.status_code == 200
    assert again.json() == done.json()

    after = await client.get(f"{API}/uploads/{body['upload_id']}", headers=admin.headers)
    for response in (started, state, done, after):
        assert key not in response.text
        assert "storage_key" not in response.text
        assert "lessons/" not in response.text

    actions = await admin_db.fetch(
        "select action from app.audit_log where actor_id = $1 and entity_id = $2 order by at",
        admin.id,
        UUID(body["upload_id"]),
    )
    assert [a["action"] for a in actions] == ["upload.started", "upload.completed"]


async def test_large_file_goes_up_in_parts_and_resumes_after_an_interruption(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    lesson_id = await _lesson(world)
    video = MP4_BYTES + bytes(2 * PART_SIZE_BYTES - len(MP4_BYTES)) + b"the end"

    started = await start_upload(
        client,
        admin,
        video,
        purpose="lesson_asset",
        filename="lesson.mp4",
        content_type="video/mp4",
        asset_kind="video",
        lesson_id=lesson_id,
    )
    assert started.status_code == 201, started.text
    body = started.json()
    assert body["part_count"] == 3

    # The connection drops after two of three parts.
    await send_parts(client, storage, admin, body, video, only=[1, 3])
    early = await client.post(f"{API}/uploads/{body['upload_id']}/complete", headers=admin.headers)
    assert early.status_code == 409
    assert early.json()["error"]["code"] == "upload_incomplete"

    # After a refresh the browser asks what storage already has, and sends the rest.
    state = await client.get(f"{API}/uploads/{body['upload_id']}", headers=admin.headers)
    assert [p["part_number"] for p in state.json()["parts"]] == [1, 3]
    assert state.json()["part_count"] == 3
    await send_parts(client, storage, admin, body, video, only=[2])

    done = await client.post(f"{API}/uploads/{body['upload_id']}/complete", headers=admin.headers)
    assert done.status_code == 200, done.text
    assert done.json()["size_bytes"] == len(video)
    assert storage.objects[await _key(admin_db, body["upload_id"])] == video


async def test_part_urls_are_limited_to_the_parts_of_the_upload(
    client: httpx.AsyncClient, world: World, storage: FakeStorage
) -> None:
    admin = await world.user("admin")
    started = await start_upload(client, admin, PDF_BYTES, **_lesson_pdf(await _lesson(world)))
    url = f"{API}/uploads/{started.json()['upload_id']}/parts"

    for bad in ([2], [0], [1, 1], [], list(range(1, 30)), ["1; drop table"]):
        response = await client.post(url, json={"part_numbers": bad}, headers=admin.headers)
        assert response.status_code == 422, bad
    extra = await client.post(
        url, json={"part_numbers": [1], "storage_key": "lessons/x"}, headers=admin.headers
    )
    assert extra.status_code == 422


# --- Who may upload what --------------------------------------------------------


async def test_only_admins_can_upload_lesson_files(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    lesson_id = await _lesson(world)
    for actor in (
        await world.student("spoken-english"),
        await world.user("user"),
        await world.user("trainer"),
    ):
        response = await start_upload(client, actor, PDF_BYTES, **_lesson_pdf(lesson_id))
        assert response.status_code == 403
        assert response.json()["error"]["code"] == "forbidden"
        assert (
            await admin_db.fetchval(
                "select count(*) from app.uploads where owner_id = $1", actor.id
            )
            == 0
        )


async def test_resume_upload_needs_the_resume_feature(
    client: httpx.AsyncClient, world: World, storage: FakeStorage
) -> None:
    allowed = await world.student("campus-placement")
    ok = await start_upload(client, allowed, PDF_BYTES, **RESUME)
    assert ok.status_code == 201, ok.text

    for actor in (
        await world.user("user"),
        await world.student("spoken-english"),
        await world.student("campus-placement", access_days=-1),
        await world.student("campus-placement", status="paused"),
    ):
        response = await start_upload(client, actor, PDF_BYTES, **RESUME)
        assert response.status_code == 403

    # A resume upload cannot be dressed up as a lesson file.
    sneaky = await start_upload(
        client,
        allowed,
        PDF_BYTES,
        **{**RESUME, "asset_kind": "pdf", "lesson_id": str(uuid.uuid4())},
    )
    assert sneaky.status_code == 422


async def test_blocked_student_cannot_upload(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await world.student("campus-placement")
    await admin_db.execute("update app.profiles set status = 'blocked' where id = $1", student.id)
    response = await start_upload(client, student, PDF_BYTES, **RESUME)
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "account_blocked"


async def test_a_student_cannot_touch_another_students_upload(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    alice = await world.student("campus-placement")
    started = await start_upload(client, alice, PDF_BYTES, **RESUME)
    assert started.status_code == 201, started.text
    upload_id = started.json()["upload_id"]
    await send_parts(client, storage, alice, started.json(), PDF_BYTES)
    key = await _key(admin_db, upload_id)

    for intruder in (
        await world.student("campus-placement"),
        await world.user("user"),
        await world.user("trainer"),
    ):
        attempts = [
            await client.get(f"{API}/uploads/{upload_id}", headers=intruder.headers),
            await client.post(
                f"{API}/uploads/{upload_id}/parts",
                json={"part_numbers": [1]},
                headers=intruder.headers,
            ),
            await client.post(f"{API}/uploads/{upload_id}/complete", headers=intruder.headers),
            await client.delete(f"{API}/uploads/{upload_id}", headers=intruder.headers),
        ]
        for response in attempts:
            assert response.status_code == 404, response.request.url
            assert key not in response.text

    # Untouched: still Alice's, still in progress, bytes still there.
    assert await _status(admin_db, upload_id) == ("initiated", None)
    assert storage.holds(key)
    mine = await client.post(f"{API}/uploads/{upload_id}/complete", headers=alice.headers)
    assert mine.status_code == 200, mine.text


async def test_a_student_cannot_run_the_cleanup(
    client: httpx.AsyncClient, world: World, storage: FakeStorage
) -> None:
    for role in ("user", "student", "trainer"):
        actor = await world.user(role)
        response = await client.post(f"{API}/admin/uploads/cleanup", headers=actor.headers)
        assert response.status_code == 403


# --- Files that are not what they claim ----------------------------------------


@pytest.mark.parametrize(
    ("announced", "sent", "fields", "code"),
    [
        # A web page with a script, called a PDF.
        (PDF_BYTES, HTML_BYTES, {"asset_kind": "pdf", "content_type": "application/pdf"}, None),
        # A Windows program, called a video.
        (
            MP4_BYTES,
            EXE_BYTES,
            {"asset_kind": "video", "content_type": "video/mp4", "filename": "lesson.mp4"},
            "file_type_not_allowed",
        ),
        # A real picture (allowed as a "file"), announced as a PDF.
        (
            PNG_BYTES,
            PNG_BYTES,
            {"asset_kind": "file", "content_type": "application/pdf"},
            "file_type_mismatch",
        ),
        # A real MP3, announced as a video.
        (
            MP3_BYTES,
            MP3_BYTES,
            {"asset_kind": "video", "content_type": "video/mp4", "filename": "lesson.mp4"},
            "file_type_not_allowed",
        ),
    ],
)
async def test_a_file_whose_bytes_are_not_what_it_claims_is_rejected_and_deleted(
    client: httpx.AsyncClient,
    world: World,
    storage: FakeStorage,
    admin_db: asyncpg.Pool[Any],
    announced: bytes,
    sent: bytes,
    fields: dict[str, str],
    code: str | None,
) -> None:
    admin = await world.user("admin")
    lesson_id = await _lesson(world)
    # Same length as announced, so only the content gives it away.
    sent = (sent + bytes(len(announced)))[: len(announced)] if len(sent) < len(announced) else sent
    data = announced if len(announced) == len(sent) else bytes(len(sent))

    upload_id, done = await upload_file(
        client, storage, admin, data, sent=sent, **_lesson_pdf(lesson_id, **fields)
    )

    assert done.status_code == 422, done.text
    error = done.json()["error"]
    assert error["code"] in ({code} if code else {"file_type_mismatch", "file_type_not_allowed"})
    key = await _key(admin_db, upload_id)
    assert key not in done.text
    assert not storage.holds(key)
    status, reason = await _status(admin_db, upload_id)
    assert status == "deleted"
    assert reason in ("type_mismatch", "type_not_allowed")

    # It cannot be attached to a lesson afterwards.
    attach = await client.post(
        f"{API}/admin/lessons/{lesson_id}/assets/upload",
        json={"upload_id": upload_id, "title": "Sneaky"},
        headers=admin.headers,
    )
    assert attach.status_code == 409
    assert (
        await admin_db.fetchval(
            "select count(*) from app.lesson_assets where lesson_id = $1", UUID(lesson_id)
        )
        == 0
    )


async def test_students_fake_resume_is_rejected_and_deleted(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await world.student("campus-placement")
    upload_id, done = await upload_file(client, storage, student, HTML_BYTES, **RESUME)
    assert done.status_code == 422
    assert not storage.holds(await _key(admin_db, upload_id))
    assert (await _status(admin_db, upload_id))[0] == "deleted"


async def test_type_that_is_not_allowed_is_refused_before_anything_is_stored(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    lesson_id = await _lesson(world)
    before = len(storage.multiparts)
    for content_type in ("text/html", "application/x-msdownload", "image/svg+xml", "video/mp4"):
        response = await start_upload(
            client, admin, HTML_BYTES, **_lesson_pdf(lesson_id, content_type=content_type)
        )
        assert response.status_code == 422, content_type
        assert response.json()["error"]["code"] == "file_type_not_allowed"
    assert len(storage.multiparts) == before
    assert (
        await admin_db.fetchval("select count(*) from app.uploads where owner_id = $1", admin.id)
        == 0
    )


async def test_oversize_file_is_rejected(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await world.student("campus-placement")
    # Announced honestly: refused before anything is stored (resumes: 5 MB).
    too_big = await client.post(
        f"{API}/uploads",
        json={**RESUME, "size_bytes": 5 * 1024 * 1024 + 1},
        headers=student.headers,
    )
    assert too_big.status_code == 422
    assert too_big.json()["error"]["code"] == "file_size_not_allowed"

    # Announced small, sent big. First line: the part URL is signed for the
    # announced size, so storage refuses the bigger body outright.
    started = await start_upload(client, student, PDF_BYTES, **RESUME)
    urls = await client.post(
        f"{API}/uploads/{started.json()['upload_id']}/parts",
        json={"part_numbers": [1]},
        headers=student.headers,
    )
    part_url = urls.json()["parts"][0]["url"]
    oversized = PDF_BYTES + bytes(6 * 1024 * 1024)
    with pytest.raises(PartRefusedError):
        storage.put_part(part_url, oversized)
    # Second line, should storage ever let it in: caught when storage is asked
    # what it holds.
    storage.put_part(part_url, oversized, enforce_size=False)
    upload_id = started.json()["upload_id"]
    done = await client.post(f"{API}/uploads/{upload_id}/complete", headers=student.headers)
    assert done.status_code == 422
    assert done.json()["error"]["code"] == "file_size_mismatch"
    key = await _key(admin_db, upload_id)
    assert not storage.holds(key)
    assert key not in storage.objects  # the oversized object was never even assembled
    assert await _status(admin_db, upload_id) == ("deleted", "size_mismatch")


async def test_truncated_file_is_rejected(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    upload_id, done = await upload_file(
        client, storage, admin, PDF_BYTES, sent=PDF_BYTES[:20], **_lesson_pdf(await _lesson(world))
    )
    assert done.status_code == 422
    assert done.json()["error"]["code"] == "file_size_mismatch"
    assert not storage.holds(await _key(admin_db, upload_id))


# --- Nothing is left behind ------------------------------------------------------


async def test_cancelling_an_upload_removes_what_was_sent(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    lesson_id = await _lesson(world)

    # Cancelled half-way.
    started = await start_upload(client, admin, PDF_BYTES, **_lesson_pdf(lesson_id))
    await send_parts(client, storage, admin, started.json(), PDF_BYTES)
    upload_id = started.json()["upload_id"]
    key = await _key(admin_db, upload_id)
    assert storage.holds(key)
    gone = await client.delete(f"{API}/uploads/{upload_id}", headers=admin.headers)
    assert gone.status_code == 200
    assert gone.json() == {"upload_id": upload_id, "status": "deleted"}
    assert not storage.holds(key)
    assert await _status(admin_db, upload_id) == ("deleted", "cancelled")

    # Cancelled after it was completed.
    upload_id, done = await upload_file(client, storage, admin, PDF_BYTES, **_lesson_pdf(lesson_id))
    assert done.status_code == 200
    key = await _key(admin_db, upload_id)
    assert (
        await client.delete(f"{API}/uploads/{upload_id}", headers=admin.headers)
    ).status_code == 200
    assert not storage.holds(key)

    # A cancelled upload is dead.
    for response in (
        await client.post(f"{API}/uploads/{upload_id}/complete", headers=admin.headers),
        await client.post(
            f"{API}/uploads/{upload_id}/parts", json={"part_numbers": [1]}, headers=admin.headers
        ),
    ):
        assert response.status_code == 409
        assert response.json()["error"]["code"] == "upload_state"


async def test_an_upload_that_is_in_use_cannot_be_cancelled(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    lesson_id = await _lesson(world)
    upload_id, _ = await upload_file(client, storage, admin, PDF_BYTES, **_lesson_pdf(lesson_id))
    attached = await client.post(
        f"{API}/admin/lessons/{lesson_id}/assets/upload",
        json={"upload_id": upload_id, "title": "Notes"},
        headers=admin.headers,
    )
    assert attached.status_code == 201, attached.text

    response = await client.delete(f"{API}/uploads/{upload_id}", headers=admin.headers)
    assert response.status_code == 409
    assert storage.holds(await _key(admin_db, upload_id))


async def test_an_upload_that_is_never_attached_is_cleaned_up(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    student = await world.student("campus-placement")
    lesson_id = await _lesson(world)

    # Three abandoned uploads from two days ago: one finished but never saved to
    # a lesson, one that stopped half-way, one student's resume.
    finished, done = await upload_file(client, storage, admin, PDF_BYTES, **_lesson_pdf(lesson_id))
    assert done.status_code == 200
    half = await start_upload(client, admin, PDF_BYTES, **_lesson_pdf(lesson_id))
    await send_parts(client, storage, admin, half.json(), PDF_BYTES)
    resume, _ = await upload_file(client, storage, student, PDF_BYTES, **RESUME)
    old = [finished, half.json()["upload_id"], resume]
    await admin_db.execute(
        "update app.uploads set created_at = now() - interval '2 days' where id = any ($1::uuid[])",
        [UUID(i) for i in old],
    )
    # And one started just now, which must survive.
    fresh = await start_upload(client, admin, PDF_BYTES, **_lesson_pdf(lesson_id))
    await send_parts(client, storage, admin, fresh.json(), PDF_BYTES)

    keys = [await _key(admin_db, i) for i in old]
    assert all(storage.holds(k) for k in keys)

    response = await client.post(f"{API}/admin/uploads/cleanup", headers=admin.headers)
    assert response.status_code == 200, response.text
    assert response.json()["discarded"] >= 3
    assert response.json()["deleted"] >= 3
    assert response.json()["remaining"] == 0

    assert not any(storage.holds(k) for k in keys)
    for upload_id in old:
        assert await _status(admin_db, upload_id) == ("deleted", "stale")
    fresh_id = fresh.json()["upload_id"]
    assert await _status(admin_db, fresh_id) == ("initiated", None)
    assert storage.holds(await _key(admin_db, fresh_id))
    assert (
        await admin_db.fetchval(
            "select count(*) from app.audit_log where actor_id = $1 and action = 'uploads.cleanup'",
            admin.id,
        )
        == 1
    )


async def test_a_new_resume_upload_replaces_the_unfinished_one(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await world.student("campus-placement")
    first, done = await upload_file(client, storage, student, PDF_BYTES, **RESUME)
    assert done.status_code == 200
    first_key = await _key(admin_db, first)
    assert storage.holds(first_key)

    second = await start_upload(client, student, PDF_BYTES, **RESUME)
    assert second.status_code == 201

    assert not storage.holds(first_key)
    assert await _status(admin_db, first) == ("deleted", "superseded")


async def test_object_that_storage_fails_to_delete_is_retried_by_cleanup(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    upload_id, _ = await upload_file(
        client, storage, admin, PDF_BYTES, **_lesson_pdf(await _lesson(world))
    )
    key = await _key(admin_db, upload_id)

    storage.fail_next("delete")
    storage.fail_next("delete")  # the route tries twice
    response = await client.delete(f"{API}/uploads/{upload_id}", headers=admin.headers)
    assert response.status_code == 200
    assert response.json()["status"] == "discarded"  # remembered, not lost
    assert storage.holds(key)

    cleanup = await client.post(f"{API}/admin/uploads/cleanup", headers=admin.headers)
    assert cleanup.status_code == 200
    assert not storage.holds(key)
    assert (await _status(admin_db, upload_id))[0] == "deleted"


async def test_storage_failure_while_starting_leaves_no_row(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    storage.fail_next("create_multipart")
    response = await start_upload(client, admin, PDF_BYTES, **_lesson_pdf(await _lesson(world)))
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "storage_unavailable"
    assert (
        await admin_db.fetchval("select count(*) from app.uploads where owner_id = $1", admin.id)
        == 0
    )


async def test_storage_failure_while_completing_can_be_retried(
    client: httpx.AsyncClient, world: World, storage: FakeStorage
) -> None:
    admin = await world.user("admin")
    started = await start_upload(client, admin, PDF_BYTES, **_lesson_pdf(await _lesson(world)))
    await send_parts(client, storage, admin, started.json(), PDF_BYTES)
    url = f"{API}/uploads/{started.json()['upload_id']}/complete"

    for operation in ("complete_multipart", "head"):
        storage.fail_next(operation)
        failed = await client.post(url, headers=admin.headers)
        assert failed.status_code == 503
    assert (await client.post(url, headers=admin.headers)).status_code == 200


async def test_uploads_answer_503_when_storage_is_not_configured(
    app: FastAPI, client: httpx.AsyncClient, world: World, storage: FakeStorage
) -> None:
    admin = await world.user("admin")
    lesson_id = await _lesson(world)
    upload_id = str(uuid.uuid4())
    app.state.storage = None
    try:
        responses = [
            await start_upload(client, admin, PDF_BYTES, **_lesson_pdf(lesson_id)),
            await client.get(f"{API}/uploads/{upload_id}", headers=admin.headers),
            await client.post(
                f"{API}/uploads/{upload_id}/parts",
                json={"part_numbers": [1]},
                headers=admin.headers,
            ),
            await client.post(f"{API}/uploads/{upload_id}/complete", headers=admin.headers),
            await client.delete(f"{API}/uploads/{upload_id}", headers=admin.headers),
            await client.post(f"{API}/admin/uploads/cleanup", headers=admin.headers),
        ]
    finally:
        app.state.storage = storage
    for response in responses:
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "storage_not_configured"


async def test_students_are_rate_limited_when_starting_uploads(
    app: FastAPI, client: httpx.AsyncClient, world: World, storage: FakeStorage
) -> None:
    student = await world.student("campus-placement")
    limiter = app.state.sensitive_limiter
    original = limiter.limit
    limiter.limit = 2
    try:
        codes = [
            (await start_upload(client, student, PDF_BYTES, **RESUME)).status_code for _ in range(3)
        ]
    finally:
        limiter.limit = original
    assert codes == [201, 201, 429]


async def test_upload_requests_are_validated_strictly(
    client: httpx.AsyncClient, world: World, storage: FakeStorage
) -> None:
    admin = await world.user("admin")
    lesson_id = await _lesson(world)
    good = {**_lesson_pdf(lesson_id), "size_bytes": 10}
    for change in (
        {"storage_key": "lessons/mine"},
        {"owner_id": str(uuid.uuid4())},
        {"size_bytes": 0},
        {"size_bytes": -5},
        {"purpose": "avatar"},
        {"asset_kind": "link"},
        {"filename": ""},
        {"lesson_id": "not-a-uuid"},
    ):
        response = await client.post(
            f"{API}/uploads", json={**good, **change}, headers=admin.headers
        )
        assert response.status_code == 422, change
    missing_lesson = await client.post(
        f"{API}/uploads", json={**good, "lesson_id": str(uuid.uuid4())}, headers=admin.headers
    )
    assert missing_lesson.status_code == 404
    no_kind = await client.post(
        f"{API}/uploads", json={**good, "asset_kind": None}, headers=admin.headers
    )
    assert no_kind.status_code == 422

    # A path in the file name is dropped; only the name is kept, for display.
    tricky = await client.post(
        f"{API}/uploads", json={**good, "filename": "../../etc/passwd.pdf"}, headers=admin.headers
    )
    assert tricky.status_code == 201
    state = await client.get(f"{API}/uploads/{tricky.json()['upload_id']}", headers=admin.headers)
    assert state.json()["filename"] == "passwd.pdf"


# --- Content sniffing -------------------------------------------------------------


def _zip(*names: str) -> bytes:
    """A real zip archive holding these (empty-ish) entries."""
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        for name in names:
            archive.writestr(name, f"<x>{name}</x>")
    return out.getvalue()


def _whole(data: bytes) -> tuple[bytes, bytes]:
    """(head, tail) of a small file: both are simply the file."""
    return data, data


@pytest.mark.parametrize(
    ("head", "tail", "expected"),
    [
        (PDF_BYTES, b"", "application/pdf"),
        (PNG_BYTES, b"", "image/png"),
        (b"\xff\xd8\xff\xe0" + bytes(20), b"", "image/jpeg"),
        (MP4_BYTES, b"", "video/mp4"),
        (b"\x00\x00\x00\x20ftypM4A \x00\x00\x00\x00", b"", "audio/mp4"),
        (b"\x00\x00\x00\x14ftypqt  \x00\x00\x00\x00", b"", "video/quicktime"),
        (b"\x1a\x45\xdf\xa3\x9fB\x86\x81\x01B\xf7\x81\x01B\x82\x84webm", b"", "video/webm"),
        (b"\x1a\x45\xdf\xa3\x9fB\x82\x88matroska", b"", "video/x-matroska"),
        (MP3_BYTES, b"", "audio/mpeg"),
        (b"\xff\xfb\x90\x64" + bytes(20), b"", "audio/mpeg"),
        (b"\xff\xf1\x50\x80" + bytes(20), b"", "audio/aac"),
        (b"RIFF\x24\x00\x00\x00WAVEfmt ", b"", "audio/wav"),
        (b"OggS\x00\x02" + bytes(20), b"", "audio/ogg"),
        (*_whole(_zip("[Content_Types].xml", "word/document.xml")), DOCX),
        (
            *_whole(_zip("[Content_Types].xml", "ppt/presentation.xml")),
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        ),
        (
            *_whole(_zip("[Content_Types].xml", "xl/workbook.xml")),
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ),
        (*_whole(_zip("evil.exe")), "application/zip"),
        # Names the right entries but lists none: not a document, not even a zip.
        (
            *_whole(
                b"PK\x03\x04MZ\x90\x00 not a zip [Content_Types].xml word/document.xml" + bytes(50)
            ),
            None,
        ),
        # A Word document with macros is not a Word document here.
        (
            *_whole(_zip("[Content_Types].xml", "word/document.xml", "word/vbaProject.bin")),
            "application/zip",
        ),
        # Any OLE container (.doc, .xls, .ppt, .msi): named, and allowed nowhere.
        (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + bytes(20), b"", "application/x-ole-storage"),
        ("Plain notes, with a rupee sign ₹ and Hindi: नमस्ते".encode(), b"", "text/plain"),
        (HTML_BYTES, b"", "text/plain"),
        (EXE_BYTES, b"", None),
        (b"\x7fELF\x02\x01\x01" + bytes(20), b"", None),
        (b"", b"", None),
        (b"\xff\xfe\x00\x00", b"", None),
    ],
)
def test_content_type_is_worked_out_from_the_bytes(
    head: bytes, tail: bytes, expected: str | None
) -> None:
    found = sniff_content_types(head, tail)
    assert (found[0] if found else None) == expected


async def test_word_document_is_checked_by_its_table_of_contents(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await world.student("campus-placement")
    docx = _zip("[Content_Types].xml", "word/document.xml", "docProps/core.xml")
    fields = {"purpose": "resume", "filename": "cv.docx", "content_type": DOCX}

    upload_id, done = await upload_file(client, storage, student, docx, **fields)
    assert done.status_code == 200, done.text
    assert done.json()["content_type"] == DOCX

    # Any other zip called a Word document is thrown away.
    upload_id, done = await upload_file(client, storage, student, _zip("payload.exe"), **fields)
    assert done.status_code == 422
    assert not storage.holds(await _key(admin_db, upload_id))
