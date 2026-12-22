"""The admin content manager: courses, modules, lessons, assets."""

from __future__ import annotations

import uuid
from typing import Any
from uuid import UUID

import asyncpg
import httpx

from tests.conftest import (
    PDF_BYTES,
    FakeStorage,
    World,
    add_file,
    build_course,
    start_upload,
    upload_file,
)

API = "/api/v1"


async def _audit(db: asyncpg.Pool[Any], actor_id: UUID) -> list[str]:
    rows = await db.fetch(
        "select action from app.audit_log where actor_id = $1 order by at, id", actor_id
    )
    return [r["action"] for r in rows]


async def _upload_key(db: asyncpg.Pool[Any], upload_id: str) -> str:
    key: str = await db.fetchval(
        "select storage_key from app.uploads where id = $1", UUID(upload_id)
    )
    return key


async def _upload_status(db: asyncpg.Pool[Any], upload_id: str) -> str:
    status: str = await db.fetchval(
        "select status::text from app.uploads where id = $1", UUID(upload_id)
    )
    return status


# --- Who may use it ------------------------------------------------------------


async def test_non_admins_are_rejected_by_every_content_route_even_with_valid_requests(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    built = await build_course(client, admin)
    asset = await add_file(client, storage, admin, built["lesson"])
    upload_id, _ = await upload_file(
        client,
        storage,
        admin,
        PDF_BYTES,
        purpose="lesson_asset",
        filename="n.pdf",
        content_type="application/pdf",
        asset_kind="pdf",
        lesson_id=built["lesson"],
    )
    course, module, lesson = built["course"], built["module"], built["lesson"]
    calls: list[tuple[str, str, dict[str, Any] | None]] = [
        ("GET", "/admin/courses", None),
        ("POST", "/admin/courses", {"title": "Mine"}),
        ("POST", "/admin/courses/reorder", {"ids": [course]}),
        ("GET", f"/admin/courses/{course}", None),
        ("PATCH", f"/admin/courses/{course}", {"title": "Hacked"}),
        ("DELETE", f"/admin/courses/{course}", None),
        ("POST", f"/admin/courses/{course}/modules", {"title": "Mine"}),
        ("POST", f"/admin/courses/{course}/modules/reorder", {"ids": [module]}),
        ("PATCH", f"/admin/modules/{module}", {"is_published": False}),
        ("DELETE", f"/admin/modules/{module}", None),
        ("POST", f"/admin/modules/{module}/lessons", {"title": "Mine"}),
        ("POST", f"/admin/modules/{module}/lessons/reorder", {"ids": [lesson]}),
        ("GET", f"/admin/lessons/{lesson}", None),
        ("PATCH", f"/admin/lessons/{lesson}", {"body": "Hacked"}),
        ("DELETE", f"/admin/lessons/{lesson}", None),
        ("POST", f"/admin/lessons/{lesson}/assets/link", {"title": "x", "url": "https://a.test/x"}),
        ("POST", f"/admin/lessons/{lesson}/assets/upload", {"upload_id": upload_id, "title": "x"}),
        ("POST", f"/admin/lessons/{lesson}/assets/reorder", {"ids": [asset["id"]]}),
        ("PATCH", f"/admin/lesson-assets/{asset['id']}", {"title": "Hacked"}),
        ("DELETE", f"/admin/lesson-assets/{asset['id']}", None),
        ("POST", "/admin/uploads/cleanup", None),
    ]
    before = await client.get(f"{API}/admin/courses/{course}", headers=admin.headers)

    intruders = [
        await world.user("user"),
        await world.student(built["slug"]),  # even enrolled in this very course
        await world.user("trainer"),
    ]
    for intruder in intruders:
        for method, path, body in calls:
            response = await client.request(
                method, f"{API}{path}", json=body, headers=intruder.headers
            )
            assert response.status_code == 403, f"{method} {path}"
            assert response.json()["error"]["code"] == "forbidden"
            assert "Secret paid notes" not in response.text

    after = await client.get(f"{API}/admin/courses/{course}", headers=admin.headers)
    assert after.json() == before.json()
    assert storage.holds(await _upload_key(admin_db, asset["upload_id"]))
    assert storage.holds(await _upload_key(admin_db, upload_id))
    for intruder in intruders:
        assert await _audit(admin_db, intruder.id) == []


# --- Courses, modules, lessons ---------------------------------------------------


async def test_admin_builds_a_course_and_every_write_is_audited(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    h = admin.headers

    course = await client.post(
        f"{API}/admin/courses",
        json={"title": "Interview Skills 2027!", "description": "Mock interviews.", "icon": "🎤"},
        headers=h,
    )
    assert course.status_code == 201, course.text
    c = course.json()
    assert c["slug"] == "interview-skills-2027"
    assert c["is_published"] is False  # a draft until published
    cid = c["id"]

    module = await client.post(
        f"{API}/admin/courses/{cid}/modules", json={"title": "HR round"}, headers=h
    )
    assert module.status_code == 201, module.text
    mid = module.json()["id"]
    assert module.json()["slug"] == "hr-round"

    lessons = {}
    for level in ("basic", "intermediate", "advanced"):
        created = await client.post(
            f"{API}/admin/modules/{mid}/lessons",
            json={"title": f"Tell me about yourself ({level})", "level": level, "body": "Notes."},
            headers=h,
        )
        assert created.status_code == 201, created.text
        assert created.json()["level"] == level
        assert created.json()["body"] == "Notes."
        lessons[level] = created.json()["id"]

    # Edit, publish at each level.
    edited = await client.patch(
        f"{API}/admin/lessons/{lessons['basic']}",
        json={"title": "Introduce yourself", "summary": "Two minutes.", "duration_seconds": 120},
        headers=h,
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["title"] == "Introduce yourself"
    assert edited.json()["duration_seconds"] == 120
    assert edited.json()["body"] == "Notes."  # untouched fields stay
    cleared = await client.patch(
        f"{API}/admin/lessons/{lessons['basic']}", json={"duration_seconds": None}, headers=h
    )
    assert cleared.json()["duration_seconds"] is None
    assert cleared.json()["title"] == "Introduce yourself"

    for path in (
        f"/admin/lessons/{lessons['basic']}",
        f"/admin/modules/{mid}",
        f"/admin/courses/{cid}",
    ):
        published = await client.patch(f"{API}{path}", json={"is_published": True}, headers=h)
        assert published.status_code == 200, published.text
        assert published.json()["is_published"] is True
    icon = await client.patch(f"{API}/admin/courses/{cid}", json={"icon": ""}, headers=h)
    assert icon.json()["icon"] is None
    assert icon.json()["is_published"] is True

    tree = await client.get(f"{API}/admin/courses/{cid}", headers=h)
    assert tree.status_code == 200
    t = tree.json()
    assert [m["title"] for m in t["modules"]] == ["HR round"]
    listed = t["modules"][0]["lessons"]
    assert [(lesson["level"], lesson["is_published"]) for lesson in listed] == [
        ("basic", True),
        ("intermediate", False),
        ("advanced", False),
    ]

    cards = await client.get(f"{API}/admin/courses", headers=h)
    card = next(x for x in cards.json() if x["id"] == cid)
    assert (card["module_count"], card["lesson_count"], card["published_lesson_count"]) == (1, 3, 1)

    assert await _audit(admin_db, admin.id) == [
        "course.created",
        "module.created",
        "lesson.created",
        "lesson.created",
        "lesson.created",
        "lesson.updated",
        "lesson.updated",
        "lesson.updated",
        "module.updated",
        "course.updated",
        "course.updated",
    ]
    details = await admin_db.fetchval(
        "select details::text from app.audit_log where actor_id = $1 and action = 'lesson.updated' "
        "order by at, id limit 1",
        admin.id,
    )
    assert "Introduce yourself" not in details  # which fields changed, never their content


async def test_reordering_is_all_or_nothing(client: httpx.AsyncClient, world: World) -> None:
    admin = await world.user("admin")
    h = admin.headers
    built = await build_course(client, admin, lessons=3)
    other = await build_course(client, admin, lessons=1)
    a, b, c = built["lessons"]

    done = await client.post(
        f"{API}/admin/modules/{built['module']}/lessons/reorder", json={"ids": [c, a, b]}, headers=h
    )
    assert done.status_code == 200, done.text
    assert done.json() == {"count": 3}
    tree = (await client.get(f"{API}/admin/courses/{built['course']}", headers=h)).json()
    assert [lesson["id"] for lesson in tree["modules"][0]["lessons"]] == [c, a, b]

    # A lesson of another module, a duplicate, or an unknown id: nothing changes.
    for ids in ([b, other["lesson"], a], [a, a, b], [a, str(uuid.uuid4())], []):
        bad = await client.post(
            f"{API}/admin/modules/{built['module']}/lessons/reorder", json={"ids": ids}, headers=h
        )
        assert bad.status_code == 422, ids
    tree = (await client.get(f"{API}/admin/courses/{built['course']}", headers=h)).json()
    assert [lesson["id"] for lesson in tree["modules"][0]["lessons"]] == [c, a, b]

    second = await client.post(
        f"{API}/admin/courses/{built['course']}/modules", json={"title": "Module two"}, headers=h
    )
    swapped = await client.post(
        f"{API}/admin/courses/{built['course']}/modules/reorder",
        json={"ids": [second.json()["id"], built["module"]]},
        headers=h,
    )
    assert swapped.status_code == 200
    tree = (await client.get(f"{API}/admin/courses/{built['course']}", headers=h)).json()
    assert [m["title"] for m in tree["modules"]] == ["Module two", "Module one"]
    foreign = await client.post(
        f"{API}/admin/courses/{built['course']}/modules/reorder",
        json={"ids": [other["module"]]},
        headers=h,
    )
    assert foreign.status_code == 422

    courses = await client.post(
        f"{API}/admin/courses/reorder", json={"ids": [other["course"], built["course"]]}, headers=h
    )
    assert courses.status_code == 200
    order = [x["id"] for x in (await client.get(f"{API}/admin/courses", headers=h)).json()]
    assert order.index(other["course"]) < order.index(built["course"])


async def test_content_requests_are_validated(client: httpx.AsyncClient, world: World) -> None:
    admin = await world.user("admin")
    h = admin.headers
    built = await build_course(client, admin)

    taken = await client.post(
        f"{API}/admin/courses", json={"title": "Copy", "slug": built["slug"]}, headers=h
    )
    assert taken.status_code == 409
    assert taken.json()["error"]["code"] == "slug_taken"
    renamed = await client.patch(
        f"{API}/admin/courses/{built['course']}", json={"slug": "spoken-english"}, headers=h
    )
    assert renamed.status_code == 409
    twin = await client.post(
        f"{API}/admin/courses/{built['course']}/modules", json={"title": "Module one"}, headers=h
    )
    assert twin.status_code == 409

    for path, body in (
        ("/admin/courses", {"title": ""}),
        ("/admin/courses", {"title": "x", "slug": "Not A Slug"}),
        ("/admin/courses", {"title": "x", "sort_order": 1}),
        ("/admin/courses", {"title": "x", "id": str(uuid.uuid4())}),
        (f"/admin/modules/{built['module']}/lessons", {"title": "x", "level": "expert"}),
        (f"/admin/modules/{built['module']}/lessons", {"title": "x", "created_by": str(admin.id)}),
        (f"/admin/modules/{built['module']}/lessons", {"title": "x", "duration_seconds": -1}),
        (f"/admin/modules/{built['module']}/lessons", {"title": "x" * 201}),
    ):
        response = await client.post(f"{API}{path}", json=body, headers=h)
        assert response.status_code == 422, body

    missing = str(uuid.uuid4())
    for method, path, body in (
        ("GET", f"/admin/courses/{missing}", None),
        ("PATCH", f"/admin/courses/{missing}", {"title": "x"}),
        ("DELETE", f"/admin/courses/{missing}", None),
        ("POST", f"/admin/courses/{missing}/modules", {"title": "x"}),
        ("PATCH", f"/admin/modules/{missing}", {"title": "x"}),
        ("DELETE", f"/admin/modules/{missing}", None),
        ("POST", f"/admin/modules/{missing}/lessons", {"title": "x"}),
        ("GET", f"/admin/lessons/{missing}", None),
        ("PATCH", f"/admin/lessons/{missing}", {"title": "x"}),
        ("DELETE", f"/admin/lessons/{missing}", None),
        ("POST", f"/admin/lessons/{missing}/assets/link", {"title": "x", "url": "https://a.test"}),
        ("PATCH", f"/admin/lesson-assets/{missing}", {"title": "x"}),
        ("DELETE", f"/admin/lesson-assets/{missing}", None),
    ):
        response = await client.request(method, f"{API}{path}", json=body, headers=h)
        assert response.status_code == 404, f"{method} {path}"

    # Text is stored as text: markup and SQL are inert.
    nasty = "<script>alert(1)</script>'; drop table app.lessons; --"
    lesson = await client.post(
        f"{API}/admin/modules/{built['module']}/lessons",
        json={"title": nasty, "body": nasty},
        headers=h,
    )
    assert lesson.status_code == 201
    assert lesson.json()["title"] == nasty
    assert (await client.get(f"{API}/admin/lessons/{lesson.json()['id']}", headers=h)).json()[
        "body"
    ] == nasty


async def test_course_with_students_cannot_be_deleted(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    built = await build_course(client, admin)
    await world.student(built["slug"])

    response = await client.delete(f"{API}/admin/courses/{built['course']}", headers=admin.headers)
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "course_in_use"
    still = await client.get(f"{API}/admin/courses/{built['course']}", headers=admin.headers)
    assert still.status_code == 200
    assert len(still.json()["modules"]) == 1


# --- Assets ------------------------------------------------------------------------


async def test_links_must_be_https(client: httpx.AsyncClient, world: World) -> None:
    admin = await world.user("admin")
    built = await build_course(client, admin)
    url = f"{API}/admin/lessons/{built['lesson']}/assets/link"

    for bad in (
        "http://example.com/a",
        "javascript:alert(1)",
        "data:text/html,<script>1</script>",
        "//example.com",
        "https://",
        "https://exa mple.com",
        'https://example.com/"><script>',
        "ftp://example.com/x",
    ):
        response = await client.post(url, json={"title": "Link", "url": bad}, headers=admin.headers)
        assert response.status_code == 422, bad

    good = await client.post(
        url,
        json={"title": "Practice sheet", "url": "https://example.com/sheet?id=1"},
        headers=admin.headers,
    )
    assert good.status_code == 201, good.text
    assert good.json()["kind"] == "link"
    assert good.json()["external_url"] == "https://example.com/sheet?id=1"

    changed = await client.patch(
        f"{API}/admin/lesson-assets/{good.json()['id']}",
        json={"title": "Sheet", "url": "https://example.com/v2"},
        headers=admin.headers,
    )
    assert changed.status_code == 200
    assert (changed.json()["title"], changed.json()["external_url"]) == (
        "Sheet",
        "https://example.com/v2",
    )
    downgraded = await client.patch(
        f"{API}/admin/lesson-assets/{good.json()['id']}",
        json={"url": "http://example.com/v2"},
        headers=admin.headers,
    )
    assert downgraded.status_code == 422


async def test_uploaded_file_becomes_an_asset_and_its_location_is_never_shown(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    h = admin.headers
    built = await build_course(client, admin)
    asset = await add_file(client, storage, admin, built["lesson"])
    key = await _upload_key(admin_db, asset["upload_id"])

    assert asset["kind"] == "video"
    assert asset["content_type"] == "video/mp4"
    assert asset["filename"] == "lesson.mp4"
    assert asset["size_bytes"] == len(storage.objects[key])
    assert await _upload_status(admin_db, asset["upload_id"]) == "attached"

    link = await client.post(
        f"{API}/admin/lessons/{built['lesson']}/assets/link",
        json={"title": "Slides", "url": "https://example.com/slides"},
        headers=h,
    )
    order = await client.post(
        f"{API}/admin/lessons/{built['lesson']}/assets/reorder",
        json={"ids": [link.json()["id"], asset["id"]]},
        headers=h,
    )
    assert order.status_code == 200
    renamed = await client.patch(
        f"{API}/admin/lesson-assets/{asset['id']}",
        json={"title": "Watch this", "duration_seconds": 95},
        headers=h,
    )
    assert renamed.status_code == 200
    assert (renamed.json()["title"], renamed.json()["duration_seconds"]) == ("Watch this", 95)
    # A file has no address to edit, and its stored details cannot be set by request.
    for body in (
        {"url": "https://example.com/x"},
        {"storage_key": "lessons/other"},
        {"kind": "link"},
        {"size_bytes": 1},
    ):
        assert (
            await client.patch(f"{API}/admin/lesson-assets/{asset['id']}", json=body, headers=h)
        ).status_code == 422

    tree = await client.get(f"{API}/admin/courses/{built['course']}", headers=h)
    detail = await client.get(f"{API}/admin/lessons/{built['lesson']}", headers=h)
    assert [a["title"] for a in detail.json()["assets"]] == ["Slides", "Watch this"]
    assert [a["title"] for a in tree.json()["modules"][0]["lessons"][0]["assets"]] == [
        "Slides",
        "Watch this",
    ]
    for response in (tree, detail, renamed, order):
        assert key not in response.text
        assert "storage_key" not in response.text
        assert "lessons/" not in response.text

    # The same upload cannot be attached twice.
    again = await client.post(
        f"{API}/admin/lessons/{built['lesson']}/assets/upload",
        json={"upload_id": asset["upload_id"], "title": "Twice"},
        headers=h,
    )
    assert again.status_code == 409
    assert storage.holds(key)


async def test_only_a_verified_upload_for_this_lesson_can_be_attached(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    h = admin.headers
    built = await build_course(client, admin, lessons=2)
    lesson, other_lesson = built["lessons"]
    fields = {
        "purpose": "lesson_asset",
        "filename": "n.pdf",
        "content_type": "application/pdf",
        "asset_kind": "pdf",
        "lesson_id": lesson,
    }
    url = f"{API}/admin/lessons/{lesson}/assets/upload"

    # Not finished (never verified).
    unfinished = await start_upload(client, admin, PDF_BYTES, **fields)
    response = await client.post(
        url, json={"upload_id": unfinished.json()["upload_id"], "title": "x"}, headers=h
    )
    assert response.status_code == 409

    # Uploaded for one lesson, attached to another.
    upload_id, _ = await upload_file(client, storage, admin, PDF_BYTES, **fields)
    wrong = await client.post(
        f"{API}/admin/lessons/{other_lesson}/assets/upload",
        json={"upload_id": upload_id, "title": "x"},
        headers=h,
    )
    assert wrong.status_code == 409

    # A student's resume is not lesson material.
    student = await world.student("campus-placement")
    resume, done = await upload_file(
        client,
        storage,
        student,
        PDF_BYTES,
        purpose="resume",
        filename="cv.pdf",
        content_type="application/pdf",
    )
    assert done.status_code == 200
    assert (
        await client.post(url, json={"upload_id": resume, "title": "x"}, headers=h)
    ).status_code == 404
    assert (
        await client.post(url, json={"upload_id": str(uuid.uuid4()), "title": "x"}, headers=h)
    ).status_code == 404
    for body in (
        {"upload_id": upload_id, "title": ""},
        {"upload_id": upload_id},
        {"upload_id": upload_id, "title": "x", "storage_key": "k"},
    ):
        assert (await client.post(url, json=body, headers=h)).status_code == 422

    assert (
        await admin_db.fetchval(
            "select count(*) from app.lesson_assets where lesson_id = any ($1::uuid[])",
            [UUID(lesson), UUID(other_lesson)],
        )
        == 0
    )
    # The good upload is still usable where it belongs.
    ok = await client.post(url, json={"upload_id": upload_id, "title": "Notes"}, headers=h)
    assert ok.status_code == 201, ok.text


# --- Nothing is left behind -----------------------------------------------------------


async def test_deleting_an_asset_removes_its_file_from_storage(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    built = await build_course(client, admin)
    asset = await add_file(client, storage, admin, built["lesson"])
    key = await _upload_key(admin_db, asset["upload_id"])
    assert storage.holds(key)

    response = await client.delete(
        f"{API}/admin/lesson-assets/{asset['id']}", headers=admin.headers
    )
    assert response.status_code == 204
    assert not storage.holds(key)
    assert await _upload_status(admin_db, asset["upload_id"]) == "deleted"
    assert "asset.deleted" in await _audit(admin_db, admin.id)


async def test_deleting_a_lesson_module_or_course_removes_every_file_in_it(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    for target in ("lesson", "module", "course"):
        built = await build_course(client, admin, lessons=2)
        assets = [
            await add_file(client, storage, admin, built["lessons"][0]),
            await add_file(
                client,
                storage,
                admin,
                built["lessons"][0],
                PDF_BYTES,
                kind="pdf",
                content_type="application/pdf",
                filename="notes.pdf",
            ),
        ]
        keys = [await _upload_key(admin_db, a["upload_id"]) for a in assets]
        assert all(storage.holds(k) for k in keys)

        path = {
            "lesson": f"/admin/lessons/{built['lessons'][0]}",
            "module": f"/admin/modules/{built['module']}",
            "course": f"/admin/courses/{built['course']}",
        }[target]
        response = await client.delete(f"{API}{path}", headers=admin.headers)
        assert response.status_code == 204, response.text

        assert not any(storage.holds(k) for k in keys), target
        for a in assets:
            assert await _upload_status(admin_db, a["upload_id"]) == "deleted"
        assert (
            await admin_db.fetchval(
                "select count(*) from app.lesson_assets where id = any ($1::uuid[])",
                [UUID(a["id"]) for a in assets],
            )
            == 0
        )
        assert f"{target}.deleted" in await _audit(admin_db, admin.id)


async def test_file_placed_by_hand_before_uploads_existed_is_also_removed(
    client: httpx.AsyncClient, world: World, storage: FakeStorage
) -> None:
    admin = await world.user("admin")
    old = await world.lesson("communication")  # asset row with a storage key, no upload row
    key: str = await world.db.fetchval(
        "select storage_key from app.lesson_assets where id = $1", old["asset"]
    )
    storage.objects[key] = PDF_BYTES

    response = await client.delete(f"{API}/admin/lessons/{old['lesson']}", headers=admin.headers)
    assert response.status_code == 204
    assert key not in storage.objects


async def test_a_failed_attach_leaves_no_file_behind(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    built = await build_course(client, admin, lessons=2)
    lesson = built["lessons"][0]
    upload_id, done = await upload_file(
        client,
        storage,
        admin,
        PDF_BYTES,
        purpose="lesson_asset",
        filename="n.pdf",
        content_type="application/pdf",
        asset_kind="pdf",
        lesson_id=lesson,
    )
    assert done.status_code == 200
    key = await _upload_key(admin_db, upload_id)
    assert storage.holds(key)

    # The lesson disappears while the admin is still on the form (another admin deleted it).
    assert (
        await client.delete(f"{API}/admin/lessons/{lesson}", headers=admin.headers)
    ).status_code == 204
    assert storage.holds(key)  # not attached to anything yet, so the delete did not touch it

    failed = await client.post(
        f"{API}/admin/lessons/{lesson}/assets/upload",
        json={"upload_id": upload_id, "title": "Notes"},
        headers=admin.headers,
    )
    assert failed.status_code == 404
    assert failed.json()["error"]["code"] == "not_found"
    assert key not in failed.text

    assert not storage.holds(key)
    assert await _upload_status(admin_db, upload_id) == "deleted"
    assert (
        await admin_db.fetchval(
            "select count(*) from app.lesson_assets where storage_key = $1", key
        )
        == 0
    )
    assert "asset.attach_failed" in await _audit(admin_db, admin.id)


async def test_content_can_be_managed_while_storage_is_not_configured(
    app: Any,
    client: httpx.AsyncClient,
    world: World,
    storage: FakeStorage,
    admin_db: asyncpg.Pool[Any],
) -> None:
    admin = await world.user("admin")
    built = await build_course(client, admin)
    asset = await add_file(client, storage, admin, built["lesson"])
    key = await _upload_key(admin_db, asset["upload_id"])

    app.state.storage = None
    try:
        response = await client.delete(
            f"{API}/admin/lessons/{built['lesson']}", headers=admin.headers
        )
    finally:
        app.state.storage = storage
    assert response.status_code == 204
    # The file is remembered as waiting to be deleted, and the next cleanup removes it.
    assert await _upload_status(admin_db, asset["upload_id"]) == "discarded"
    await client.post(f"{API}/admin/uploads/cleanup", headers=admin.headers)
    assert not storage.holds(key)
