"""Lesson files end to end: an admin uploads a video, who can and cannot watch it."""

from __future__ import annotations

from typing import Any
from uuid import UUID

import asyncpg
import httpx

from tests.conftest import (
    PDF_BYTES,
    Actor,
    FakeStorage,
    World,
    add_file,
    build_course,
)

API = "/api/v1"


async def _key(db: asyncpg.Pool[Any], upload_id: str) -> str:
    key: str = await db.fetchval(
        "select storage_key from app.uploads where id = $1", UUID(upload_id)
    )
    return key


async def _enrolled(client: httpx.AsyncClient, world: World, slug: str, **enroll: Any) -> Actor:
    student = await world.student(slug, **enroll)
    await world.register_device(client, student)
    return student


async def test_admin_uploads_a_video_and_only_an_enrolled_student_can_watch_it(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    built = await build_course(client, admin)
    video = await add_file(client, storage, admin, built["lesson"])
    key = await _key(admin_db, video["upload_id"])
    link_url = f"{API}/lesson-assets/{video['id']}/link"

    # The enrolled student: sees the lesson, gets a link, and the link leads to the file.
    student = await _enrolled(client, world, built["slug"])
    lesson = await client.get(f"{API}/lessons/{built['lesson']}", headers=student.headers)
    assert lesson.status_code == 200, lesson.text
    assert [(a["id"], a["kind"], a["content_type"]) for a in lesson.json()["assets"]] == [
        (video["id"], "video", "video/mp4")
    ]
    link = await client.post(link_url, headers=student.headers)
    assert link.status_code == 200, link.text
    opened = await client.get(link.json()["url"], headers=student.headers)
    assert opened.status_code == 307
    assert opened.headers["location"].startswith(f"https://storage.test/{key}?")
    assert opened.headers["cache-control"] == "no-store"
    assert key not in lesson.text and key not in link.text

    # Seeking: the player repeats the request with a Range header and is sent on
    # to storage again, which serves the byte range itself.
    seek = await client.get(
        link.json()["url"], headers={**student.headers, "Range": "bytes=1048576-"}
    )
    assert seek.status_code == 307
    assert seek.headers["location"].startswith(f"https://storage.test/{key}?")

    # Everyone else.
    general = await world.user("user")
    other_course = await _enrolled(client, world, "spoken-english")
    expired = await _enrolled(client, world, built["slug"], access_days=-1)
    paused = await _enrolled(client, world, built["slug"], status="paused")
    blocked = await _enrolled(client, world, built["slug"])
    await admin_db.execute("update app.profiles set status = 'blocked' where id = $1", blocked.id)
    no_device = await world.student(built["slug"])  # enrolled, but not on a registered device

    for name, actor in (
        ("general user", general),
        ("student of another course", other_course),
        ("expired enrolment", expired),
        ("paused enrolment", paused),
        ("blocked student", blocked),
        ("unregistered device", no_device),
    ):
        refused = await client.post(link_url, headers=actor.headers)
        assert refused.status_code in (403, 404), name
        assert "url" not in refused.json(), name
        page = await client.get(f"{API}/lessons/{built['lesson']}", headers=actor.headers)
        assert page.status_code in (403, 404), name
        assert "Secret paid notes" not in page.text, name
        # The enrolled student's own link, passed on, is useless to them.
        shared = await client.get(link.json()["url"], headers=actor.headers)
        assert shared.status_code in (403, 404), name
        assert "location" not in shared.headers, name


async def test_link_dies_when_the_asset_or_the_enrolment_goes(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    built = await build_course(client, admin)
    video = await add_file(client, storage, admin, built["lesson"])
    student = await _enrolled(client, world, built["slug"])
    link = await client.post(f"{API}/lesson-assets/{video['id']}/link", headers=student.headers)
    url = link.json()["url"]
    assert (await client.get(url, headers=student.headers)).status_code == 307

    # The admin unpublishes the lesson: the link in the student's hand stops working.
    await client.patch(
        f"{API}/admin/lessons/{built['lesson']}",
        json={"is_published": False},
        headers=admin.headers,
    )
    assert (await client.get(url, headers=student.headers)).status_code == 404
    await client.patch(
        f"{API}/admin/lessons/{built['lesson']}", json={"is_published": True}, headers=admin.headers
    )
    assert (await client.get(url, headers=student.headers)).status_code == 307

    # The admin deletes the file.
    await client.delete(f"{API}/admin/lesson-assets/{video['id']}", headers=admin.headers)
    assert (await client.get(url, headers=student.headers)).status_code == 404
    assert not storage.holds(await _key(admin_db, video["upload_id"]))


async def test_drafts_are_invisible_to_students_at_every_level(
    client: httpx.AsyncClient, world: World, storage: FakeStorage
) -> None:
    admin = await world.user("admin")
    h = admin.headers
    built = await build_course(client, admin, lessons=2)
    public, draft = built["lessons"]
    await client.patch(f"{API}/admin/lessons/{draft}", json={"is_published": False}, headers=h)
    hidden_file = await add_file(client, storage, admin, draft)
    shown_file = await add_file(client, storage, admin, public)
    student = await _enrolled(client, world, built["slug"])
    s = student.headers

    async def student_sees() -> dict[str, int]:
        outline = await client.get(f"{API}/courses/{built['course']}", headers=s)
        return {
            "outline": outline.status_code,
            "lessons": sum(len(m["lessons"]) for m in outline.json().get("modules", [])),
            "public": (await client.get(f"{API}/lessons/{public}", headers=s)).status_code,
            "draft": (await client.get(f"{API}/lessons/{draft}", headers=s)).status_code,
            "public_file": (
                await client.post(f"{API}/lesson-assets/{shown_file['id']}/link", headers=s)
            ).status_code,
            "draft_file": (
                await client.post(f"{API}/lesson-assets/{hidden_file['id']}/link", headers=s)
            ).status_code,
        }

    # A draft lesson: not listed, not openable, its file not linkable.
    assert await student_sees() == {
        "outline": 200,
        "lessons": 1,
        "public": 200,
        "draft": 404,
        "public_file": 200,
        "draft_file": 404,
    }
    outline = await client.get(f"{API}/courses/{built['course']}", headers=s)
    assert draft not in outline.text
    assert outline.json()["progress"]["total_lessons"] == 1

    # A draft module hides everything in it.
    await client.patch(
        f"{API}/admin/modules/{built['module']}", json={"is_published": False}, headers=h
    )
    assert await student_sees() == {
        "outline": 200,
        "lessons": 0,
        "public": 404,
        "draft": 404,
        "public_file": 404,
        "draft_file": 404,
    }
    await client.patch(
        f"{API}/admin/modules/{built['module']}", json={"is_published": True}, headers=h
    )

    # A draft course is not there at all.
    await client.patch(
        f"{API}/admin/courses/{built['course']}", json={"is_published": False}, headers=h
    )
    seen = await student_sees()
    assert seen["outline"] == 404
    assert (seen["public"], seen["public_file"], seen["draft_file"]) == (404, 404, 404)
    listed = await client.get(f"{API}/courses", headers=s)
    assert built["course"] not in listed.text

    # Published again, the draft lesson is still a draft.
    await client.patch(
        f"{API}/admin/courses/{built['course']}", json={"is_published": True}, headers=h
    )
    assert (await student_sees())["lessons"] == 1
    # The admin sees all of it throughout.
    tree = await client.get(f"{API}/admin/courses/{built['course']}", headers=h)
    assert len(tree.json()["modules"][0]["lessons"]) == 2


async def test_storage_keys_never_appear_in_any_response_body(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    built = await build_course(client, admin)
    video = await add_file(client, storage, admin, built["lesson"])
    pdf = await add_file(
        client,
        storage,
        admin,
        built["lesson"],
        PDF_BYTES,
        kind="pdf",
        content_type="application/pdf",
        filename="notes.pdf",
    )
    keys = [await _key(admin_db, a["upload_id"]) for a in (video, pdf)]
    student = await _enrolled(client, world, built["slug"])

    responses = []
    for actor in (student, admin):
        h = actor.headers
        responses += [
            await client.get(f"{API}/courses", headers=h),
            await client.get(f"{API}/courses/{built['course']}", headers=h),
            await client.get(f"{API}/lessons/{built['lesson']}", headers=h),
            await client.post(f"{API}/lesson-assets/{video['id']}/link", headers=h),
            await client.put(
                f"{API}/lesson-assets/{video['id']}/position",
                json={"position_seconds": 5},
                headers=h,
            ),
            await client.post(
                f"{API}/lessons/{built['lesson']}/progress", json={"completed": True}, headers=h
            ),
        ]
    h = admin.headers
    responses += [
        await client.get(f"{API}/admin/courses", headers=h),
        await client.get(f"{API}/admin/courses/{built['course']}", headers=h),
        await client.get(f"{API}/admin/lessons/{built['lesson']}", headers=h),
        await client.get(f"{API}/uploads/{video['upload_id']}", headers=h),
        await client.patch(
            f"{API}/admin/lesson-assets/{pdf['id']}", json={"title": "Notes"}, headers=h
        ),
    ]
    for response in responses:
        assert response.status_code == 200, response.request.url
        for key in keys:
            assert key not in response.text, response.request.url
        assert "storage_key" not in response.text
        assert "lessons/" not in response.text
        assert "storage.test" not in response.text

    # The one place a storage address is ever given out: the final redirect of
    # a media link, after every check, and it lasts a minute.
    link = (
        await client.post(f"{API}/lesson-assets/{pdf['id']}/link", headers=student.headers)
    ).json()
    assert "storage.test" not in link["url"]
    final = await client.get(link["url"], headers=student.headers)
    assert final.status_code == 307
    assert "expires_in=60" in final.headers["location"]
    assert final.text in ("", "null")
