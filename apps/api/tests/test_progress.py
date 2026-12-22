"""Lesson progress, playback position and completion percentage."""

from __future__ import annotations

import uuid
from typing import Any

import asyncpg
import httpx

from tests.conftest import (
    PDF_BYTES,
    Actor,
    FakeStorage,
    World,
    add_file,
    build_course,
    make_token,
)

API = "/api/v1"


async def _enrolled(client: httpx.AsyncClient, world: World, slug: str, **enroll: Any) -> Actor:
    student = await world.student(slug, **enroll)
    await world.register_device(client, student)
    return student


async def _complete(
    client: httpx.AsyncClient, actor: Actor, lesson_id: str, completed: bool = True
) -> httpx.Response:
    return await client.post(
        f"{API}/lessons/{lesson_id}/progress", json={"completed": completed}, headers=actor.headers
    )


async def test_playback_position_is_saved_and_returned(
    client: httpx.AsyncClient, world: World, storage: FakeStorage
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
        filename="n.pdf",
    )
    link = await client.post(
        f"{API}/admin/lessons/{built['lesson']}/assets/link",
        json={"title": "Sheet", "url": "https://example.com/s"},
        headers=admin.headers,
    )
    student = await _enrolled(client, world, built["slug"])
    friend = await _enrolled(client, world, built["slug"])
    url = f"{API}/lesson-assets/{video['id']}/position"

    async def positions(actor: Actor) -> dict[str, int | None]:
        lesson = await client.get(f"{API}/lessons/{built['lesson']}", headers=actor.headers)
        assert lesson.status_code == 200
        return {a["kind"]: a["position_seconds"] for a in lesson.json()["assets"]}

    assert await positions(student) == {"video": None, "pdf": None, "link": None}

    saved = await client.put(url, json={"position_seconds": 754}, headers=student.headers)
    assert saved.status_code == 200, saved.text
    assert saved.json() == {"asset_id": video["id"], "position_seconds": 754}
    assert await positions(student) == {"video": 754, "pdf": None, "link": None}

    # It survives a new sign-in on the student's other device, and moves both ways.
    again = Actor(
        id=student.id,
        session_id=await world.session(student.id),
        email=student.email,
        token="",
        device_id=uuid.uuid4().hex,
    )
    again.token = make_token(again.id, again.session_id)
    await world.register_device(client, again)
    assert (await positions(again))["video"] == 754
    await client.put(url, json={"position_seconds": 30}, headers=again.headers)
    assert (await positions(again))["video"] == 30

    # It is mine alone.
    assert (await positions(friend))["video"] is None
    await client.put(url, json={"position_seconds": 5}, headers=friend.headers)
    assert (await positions(again))["video"] == 30

    # Saving a position marks the lesson started, not completed.
    outline = await client.get(f"{API}/courses/{built['course']}", headers=again.headers)
    first = outline.json()["modules"][0]["lessons"][0]
    assert (first["started"], first["completed"]) == (True, False)

    # Only video and audio have a position; values must make sense.
    for asset_id, body in (
        (pdf["id"], {"position_seconds": 3}),
        (link.json()["id"], {"position_seconds": 3}),
        (video["id"], {"position_seconds": -1}),
        (video["id"], {"position_seconds": "soon"}),
        (video["id"], {}),
        (video["id"], {"position_seconds": 3, "user_id": str(friend.id)}),
    ):
        bad = await client.put(
            f"{API}/lesson-assets/{asset_id}/position", json=body, headers=again.headers
        )
        assert bad.status_code == 422, body
    missing = await client.put(
        f"{API}/lesson-assets/{uuid.uuid4()}/position",
        json={"position_seconds": 3},
        headers=again.headers,
    )
    assert missing.status_code == 404


async def test_completion_percent_counts_published_lessons_only(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    built = await build_course(client, admin, lessons=4)
    one, two, three, draft = built["lessons"]
    await client.patch(
        f"{API}/admin/lessons/{draft}", json={"is_published": False}, headers=admin.headers
    )
    await client.patch(
        f"{API}/admin/lessons/{three}", json={"level": "advanced"}, headers=admin.headers
    )
    student = await _enrolled(client, world, built["slug"])
    friend = await _enrolled(client, world, built["slug"])

    async def percent(actor: Actor) -> tuple[int, int, int]:
        outline = await client.get(f"{API}/courses/{built['course']}", headers=actor.headers)
        assert outline.status_code == 200, outline.text
        p = outline.json()["progress"]
        cards = await client.get(f"{API}/courses", headers=actor.headers)
        card = next(c for c in cards.json() if c["id"] == built["course"])
        assert (card["total_lessons"], card["completed_lessons"], card["progress_percent"]) == (
            p["total_lessons"],
            p["completed_lessons"],
            p["percent"],
        )
        return p["total_lessons"], p["completed_lessons"], p["percent"]

    assert await percent(student) == (3, 0, 0)

    started = await _complete(client, student, one, completed=False)
    assert started.status_code == 200, started.text
    assert started.json()["status"] == "started"
    assert started.json()["course"] == {"total_lessons": 3, "completed_lessons": 0, "percent": 0}
    assert await percent(student) == (3, 0, 0)

    done = await _complete(client, student, one)
    assert done.json()["status"] == "completed"
    assert done.json()["course"] == {"total_lessons": 3, "completed_lessons": 1, "percent": 33}
    assert done.json()["course_id"] == built["course"]
    assert await percent(student) == (3, 1, 33)

    # Completing twice counts once; "started" afterwards does not undo it.
    assert (await _complete(client, student, one)).json()["course"]["percent"] == 33
    assert (await _complete(client, student, one, completed=False)).json()["status"] == "completed"
    assert await percent(student) == (3, 1, 33)

    assert (await _complete(client, student, two)).json()["course"]["percent"] == 66
    assert (await _complete(client, student, three)).json()["course"]["percent"] == 100
    assert await percent(student) == (3, 3, 100)

    # Per level, per module, with the completed flags.
    outline = (await client.get(f"{API}/courses/{built['course']}", headers=student.headers)).json()
    module = outline["modules"][0]
    assert module["levels"] == [
        {"level": "basic", "total_lessons": 2, "completed_lessons": 2},
        {"level": "advanced", "total_lessons": 1, "completed_lessons": 1},
    ]
    assert [(lesson["id"], lesson["completed"]) for lesson in module["lessons"]] == [
        (one, True),
        (two, True),
        (three, True),
    ]
    only_advanced = await client.get(
        f"{API}/courses/{built['course']}", params={"level": "advanced"}, headers=student.headers
    )
    assert [lesson["id"] for lesson in only_advanced.json()["modules"][0]["lessons"]] == [three]
    assert (
        only_advanced.json()["progress"]["percent"] == 100
    )  # the filter does not change the total
    bad_level = await client.get(
        f"{API}/courses/{built['course']}", params={"level": "expert"}, headers=student.headers
    )
    assert bad_level.status_code == 422

    # Progress is per student.
    assert await percent(friend) == (3, 0, 0)
    lesson = await client.get(f"{API}/lessons/{one}", headers=friend.headers)
    assert (lesson.json()["started"], lesson.json()["completed"]) == (False, False)
    mine = await client.get(f"{API}/lessons/{one}", headers=student.headers)
    assert (mine.json()["started"], mine.json()["completed"]) == (True, True)

    # A newly published lesson lowers the percentage; unpublishing a completed one too.
    await client.patch(
        f"{API}/admin/lessons/{draft}", json={"is_published": True}, headers=admin.headers
    )
    assert await percent(student) == (4, 3, 75)


async def test_progress_cannot_be_written_for_a_lesson_the_caller_cannot_view(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    built = await build_course(client, admin, lessons=2)
    lesson, draft = built["lessons"]
    await client.patch(
        f"{API}/admin/lessons/{draft}", json={"is_published": False}, headers=admin.headers
    )
    video = await add_file(client, storage, admin, lesson)
    draft_video = await add_file(client, storage, admin, draft)

    general = await world.user("user")
    other_course = await _enrolled(client, world, "spoken-english")
    expired = await _enrolled(client, world, built["slug"], access_days=-1)
    paused = await _enrolled(client, world, built["slug"], status="paused")
    no_device = await world.student(built["slug"])
    blocked = await _enrolled(client, world, built["slug"])
    await admin_db.execute("update app.profiles set status = 'blocked' where id = $1", blocked.id)
    outsiders = [general, other_course, expired, paused, no_device, blocked]

    for actor in outsiders:
        progress = await _complete(client, actor, lesson)
        assert progress.status_code in (403, 404)
        position = await client.put(
            f"{API}/lesson-assets/{video['id']}/position",
            json={"position_seconds": 9},
            headers=actor.headers,
        )
        assert position.status_code in (403, 404)

    # An enrolled student, but the lesson is a draft.
    student = await _enrolled(client, world, built["slug"])
    assert (await _complete(client, student, draft)).status_code == 404
    hidden = await client.put(
        f"{API}/lesson-assets/{draft_video['id']}/position",
        json={"position_seconds": 9},
        headers=student.headers,
    )
    assert hidden.status_code == 404
    assert (await _complete(client, student, str(uuid.uuid4()))).status_code == 404

    everyone = [a.id for a in [*outsiders, student]]
    assert (
        await admin_db.fetchval(
            "select count(*) from app.lesson_progress where user_id = any ($1::uuid[])", everyone
        )
        == 0
    )
    assert (
        await admin_db.fetchval(
            "select count(*) from app.asset_progress where user_id = any ($1::uuid[])", everyone
        )
        == 0
    )

    # Nobody can write progress for someone else: there is no field to say whose it is.
    spoofed = await client.post(
        f"{API}/lessons/{lesson}/progress",
        json={"completed": True, "user_id": str(other_course.id)},
        headers=student.headers,
    )
    assert spoofed.status_code == 422


async def test_progress_stops_being_writable_when_access_ends(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    built = await build_course(client, admin)
    video = await add_file(client, storage, admin, built["lesson"])
    student = await _enrolled(client, world, built["slug"])
    assert (await _complete(client, student, built["lesson"], completed=False)).status_code == 200

    await admin_db.execute(
        "update app.enrollments set status = 'paused' where user_id = $1", student.id
    )
    assert (await _complete(client, student, built["lesson"])).status_code == 403
    position = await client.put(
        f"{API}/lesson-assets/{video['id']}/position",
        json={"position_seconds": 9},
        headers=student.headers,
    )
    assert position.status_code in (403, 404)
    status = await admin_db.fetchval(
        "select status::text from app.lesson_progress where user_id = $1", student.id
    )
    assert status == "started"
