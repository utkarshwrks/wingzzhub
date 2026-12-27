"""The MBA corner: three staff lists, PDFs through the upload register, and a
feature that is open only to the course an admin picks."""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from typing import Any
from uuid import UUID

import asyncpg
import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI

from tests.conftest import PDF_BYTES, PNG_BYTES, Actor, AsApi, FakeStorage, World, upload_file
from tests.helpers_content import (
    API,
    marker,
    ready_student,
    restore_features,  # noqa: F401  (fixture)
    set_feature,
)
from tests.helpers_people import audit_actions, on_other_device

MBA = f"{API}/mba"
STAFF = f"{API}/staff/mba"
CASES, TOPICS, DECKS = (
    f"{STAFF}/case-studies",
    f"{STAFF}/presentation-topics",
    f"{STAFF}/presentations",
)
MBA_COURSE, OTHER_COURSE = "spoken-english", "campus-placement"
PDF = {"purpose": "mba_document", "filename": "case.pdf", "content_type": "application/pdf"}
TABLES = ("mba_case_studies", "mba_presentation_topics", "mba_presentations")


@pytest_asyncio.fixture(autouse=True)
async def _clean(
    admin_db: asyncpg.Pool[Any],
    restore_features: None,  # noqa: F811
) -> AsyncIterator[None]:
    for table in TABLES:
        await admin_db.execute(f"delete from app.{table}")
    yield
    for table in TABLES:
        await admin_db.execute(f"delete from app.{table}")
    await admin_db.execute("update app.courses set corner = 'none'")


async def open_corner(client: httpx.AsyncClient, world: World, admin: Actor) -> None:
    """What an admin does in /admin/features: MBA corner -> specific courses."""
    course = await world.course_id(MBA_COURSE)
    response = await client.put(
        f"{API}/admin/features/mba_corner",
        json={"mode": "courses", "course_ids": [str(course)]},
        headers=admin.headers,
    )
    assert response.status_code == 200, response.text


def case(**changes: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "title": f"Case {marker()}",
        "topic": "Strategy",
        "summary": "A retailer must choose between two cities.",
        "body": "The company has money for one new store this year.",
        "questions": ["Which city would you pick, and why?", "What would change your mind?"],
        "is_published": True,
    }
    body.update(changes)
    return body


def topic(**changes: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "title": f"Topic {marker()}",
        "category": "Marketing",
        "brief": "Pitch a new product to a doubtful board.",
        "points": ["The problem", "The customer", "The ask"],
        "suggested_minutes": 7,
        "is_published": True,
    }
    body.update(changes)
    return body


def deck(**changes: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "title": f"Deck {marker()}",
        "what_works": "One idea a slide, and a story that builds.",
        "tips": ["Open with the conclusion", "Use large numbers sparingly"],
        "slides_url": "https://example.com/decks/one",
        "is_published": True,
    }
    body.update(changes)
    return body


async def make(
    client: httpx.AsyncClient, actor: Actor, path: str, body: dict[str, Any]
) -> dict[str, Any]:
    response = await client.post(path, json=body, headers=actor.headers)
    assert response.status_code == 201, response.text
    made: dict[str, Any] = response.json()
    return made


async def attach_pdf(
    client: httpx.AsyncClient, storage: FakeStorage, actor: Actor, path: str, item_id: str
) -> str:
    upload_id, done = await upload_file(client, storage, actor, PDF_BYTES, **PDF)
    assert done.status_code == 200, done.text
    attached = await client.put(
        f"{path}/{item_id}/document", json={"upload_id": upload_id}, headers=actor.headers
    )
    assert attached.status_code == 200, attached.text
    assert attached.json()["has_pdf"] is True and attached.json()["pdf_name"] == "case.pdf"
    return upload_id


async def upload_state(db: asyncpg.Pool[Any], upload_id: str) -> tuple[str, str | None]:
    row = await db.fetchrow(
        "select status::text, failure_reason from app.uploads where id = $1", UUID(upload_id)
    )
    assert row is not None
    return row["status"], row["failure_reason"]


# --- Staff ---------------------------------------------------------------------


async def test_staff_manage_the_three_lists_and_only_admins_delete(
    client: httpx.AsyncClient, world: World
) -> None:
    admin, trainer = await world.user("admin"), await world.user("trainer")
    for path, body, patch, entity in (
        (CASES, case(), {"body": None, "is_published": False}, "mba_case_study"),
        (TOPICS, topic(), {"suggested_minutes": None}, "mba_presentation_topic"),
        (DECKS, deck(), {"slides_url": None}, "mba_presentation"),
    ):
        made = await make(client, trainer, path, {**body, "is_published": False})
        assert made["is_published"] is False
        item = f"{path}/{made['id']}"

        edited = await client.patch(item, json={"title": "Renamed"}, headers=trainer.headers)
        assert edited.status_code == 200 and edited.json()["title"] == "Renamed"
        cleared = await client.patch(item, json=patch, headers=trainer.headers)
        assert cleared.status_code == 200, cleared.text
        for field, value in patch.items():
            assert cleared.json()[field] == value

        listed = await client.get(path, headers=trainer.headers)
        assert [i["id"] for i in listed.json()["items"]] == [made["id"]]
        assert (await client.delete(item, headers=trainer.headers)).status_code == 403
        assert (await client.delete(item, headers=admin.headers)).status_code == 204
        assert (await client.delete(item, headers=admin.headers)).status_code == 404
        assert (
            await client.patch(item, json={"title": "x"}, headers=admin.headers)
        ).status_code == 404
        assert {f"{entity}.created", f"{entity}.updated"} <= set(
            await audit_actions(world, trainer)
        )
        assert f"{entity}.deleted" in await audit_actions(world, admin)


@pytest.mark.parametrize(
    ("path", "base", "changes"),
    [
        (CASES, case, {"summary": "x" * 501}),
        (CASES, case, {"body": "x" * 20001}),
        (CASES, case, {"questions": [f"Question {i}?" for i in range(11)]}),
        (CASES, case, {"questions": ["x" * 301]}),
        (CASES, case, {"topic": ""}),
        (CASES, case, {"pdf_name": "x.pdf"}),
        (CASES, case, {"storage_key": "mba/x"}),
        (TOPICS, topic, {"brief": "x" * 1001}),
        (TOPICS, topic, {"points": [f"Point {i}" for i in range(9)]}),
        (TOPICS, topic, {"suggested_minutes": 0}),
        (TOPICS, topic, {"suggested_minutes": 121}),
        (DECKS, deck, {"what_works": "x" * 1501}),
        (DECKS, deck, {"tips": [f"Tip {i}" for i in range(9)]}),
        (DECKS, deck, {"slides_url": "http://example.com/deck"}),
        (DECKS, deck, {"slides_url": "javascript:alert(1)"}),
        (DECKS, deck, {"slides_url": "https://user@example.com/deck"}),
    ],
)
async def test_what_the_lists_will_not_take(
    client: httpx.AsyncClient, world: World, path: str, base: Any, changes: dict[str, Any]
) -> None:
    admin = await world.user("admin")
    response = await client.post(path, json=base(**changes), headers=admin.headers)
    assert response.status_code == 422, response.text


async def test_a_published_case_study_always_has_something_to_read(
    client: httpx.AsyncClient, world: World, storage: FakeStorage
) -> None:
    admin = await world.user("admin")
    refused = await client.post(CASES, json=case(body=None), headers=admin.headers)
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "mba_case_study_not_ready"

    made = await make(client, admin, CASES, case(body=None, is_published=False))
    item = f"{CASES}/{made['id']}"
    early = await client.patch(item, json={"is_published": True}, headers=admin.headers)
    assert early.status_code == 409

    await attach_pdf(client, storage, admin, CASES, made["id"])
    assert (
        await client.patch(item, json={"is_published": True}, headers=admin.headers)
    ).status_code == 200
    # Published with only a PDF: the PDF cannot be taken away.
    kept = await client.delete(f"{item}/document", headers=admin.headers)
    assert kept.status_code == 422
    assert (await client.get(CASES, headers=admin.headers)).json()["items"][0]["has_pdf"] is True
    with_body = await client.patch(item, json={"body": "Now with text."}, headers=admin.headers)
    assert with_body.status_code == 200
    removed = await client.delete(f"{item}/document", headers=admin.headers)
    assert removed.status_code == 200 and removed.json()["has_pdf"] is False
    emptied = await client.patch(item, json={"body": None}, headers=admin.headers)
    assert emptied.status_code == 409


async def test_reordering_each_list(client: httpx.AsyncClient, world: World) -> None:
    trainer = await world.user("trainer")
    for path, base in ((CASES, case), (TOPICS, topic), (DECKS, deck)):
        ids = [(await make(client, trainer, path, base()))["id"] for _ in range(3)]
        order = [ids[2], ids[0], ids[1]]
        done = await client.put(f"{path}/order", json={"ids": order}, headers=trainer.headers)
        assert done.status_code == 200 and done.json() == {"count": 3}
        listed = (await client.get(path, headers=trainer.headers)).json()["items"]
        assert [i["id"] for i in listed] == order
        for bad in ([ids[0], ids[0]], [ids[0], str(uuid.uuid4())], []):
            refused = await client.put(f"{path}/order", json={"ids": bad}, headers=trainer.headers)
            assert refused.status_code == 422
    # An id from another list is a stranger.
    case_id = (await client.get(CASES, headers=trainer.headers)).json()["items"][0]["id"]
    mixed = await client.put(f"{TOPICS}/order", json={"ids": [case_id]}, headers=trainer.headers)
    assert mixed.status_code == 422


# --- PDFs ----------------------------------------------------------------------


async def test_a_pdf_is_attached_replaced_removed_and_never_orphaned(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer, admin = await world.user("trainer"), await world.user("admin")
    made = await make(client, trainer, DECKS, deck())
    first = await attach_pdf(client, storage, trainer, DECKS, made["id"])
    assert await upload_state(admin_db, first) == ("attached", None)
    key = await admin_db.fetchval("select storage_key from app.uploads where id = $1", UUID(first))
    assert key.startswith("mba/")
    listed = await client.get(DECKS, headers=trainer.headers)
    assert key not in listed.text and "storage_key" not in listed.text

    second = await attach_pdf(client, storage, trainer, DECKS, made["id"])
    assert await upload_state(admin_db, first) == ("discarded", "replaced")
    # An upload is used once.
    again = await client.put(
        f"{DECKS}/{made['id']}/document", json={"upload_id": second}, headers=trainer.headers
    )
    assert again.status_code == 409 and again.json()["error"]["code"] == "upload_state"

    assert (await client.delete(f"{DECKS}/{made['id']}", headers=admin.headers)).status_code == 204
    assert await upload_state(admin_db, second) == ("discarded", "row_deleted")
    actions = set(await audit_actions(world, trainer))
    assert "mba_presentation.document_attached" in actions


async def test_what_cannot_be_attached(
    client: httpx.AsyncClient, world: World, storage: FakeStorage
) -> None:
    admin, trainer = await world.user("admin"), await world.user("trainer")
    made = await make(client, admin, CASES, case())
    document = f"{CASES}/{made['id']}/document"

    # Not a PDF by name, and not a PDF by content.
    by_name = await client.post(
        f"{API}/uploads",
        json={**PDF, "content_type": "image/png", "size_bytes": len(PNG_BYTES)},
        headers=admin.headers,
    )
    assert by_name.status_code == 422
    assert by_name.json()["error"]["code"] == "file_type_not_allowed"
    fake_id, fake = await upload_file(client, storage, admin, PNG_BYTES, **PDF)
    assert fake.status_code == 422, fake.text
    refused = await client.put(document, json={"upload_id": fake_id}, headers=admin.headers)
    assert refused.status_code == 409

    # Unfinished, someone else's, a lesson file, and one that does not exist.
    lesson = str((await world.lesson("spoken-english", with_file=False))["lesson"])
    lesson_upload, _ = await upload_file(
        client, storage, admin, PDF_BYTES, purpose="lesson_asset", filename="n.pdf",
        content_type="application/pdf", asset_kind="pdf", lesson_id=lesson,
    )  # fmt: skip
    theirs, _ = await upload_file(client, storage, trainer, PDF_BYTES, **PDF)
    other_trainer = await world.user("trainer")
    for actor, upload_id, expected in (
        (admin, lesson_upload, 404),
        (other_trainer, theirs, 404),
        (admin, str(uuid.uuid4()), 404),
    ):
        response = await client.put(document, json={"upload_id": upload_id}, headers=actor.headers)
        assert response.status_code == expected, response.text
    # A presentation topic has no file.
    topic_row = await make(client, admin, TOPICS, topic())
    nowhere = await client.put(
        f"{TOPICS}/{topic_row['id']}/document", json={"upload_id": theirs}, headers=admin.headers
    )
    assert nowhere.status_code == 422
    missing = await client.put(
        f"{CASES}/{uuid.uuid4()}/document", json={"upload_id": theirs}, headers=trainer.headers
    )
    assert missing.status_code == 404
    assert (await client.get(CASES, headers=admin.headers)).json()["items"][0]["has_pdf"] is False


async def test_students_cannot_start_an_mba_upload_and_the_file_columns_are_closed(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, as_api: AsApi
) -> None:
    admin, trainer = await world.user("admin"), await world.user("trainer")
    await open_corner(client, world, admin)
    student = await ready_student(client, world, MBA_COURSE)
    refused = await client.post(
        f"{API}/uploads", json={**PDF, "size_bytes": len(PDF_BYTES)}, headers=student.headers
    )
    assert refused.status_code == 403
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(
            student,
            "select * from app.begin_upload('mba_document', 'a.pdf', 'application/pdf', 10)",
        )

    made = await make(client, admin, CASES, case())
    item_id = UUID(made["id"])
    # Even staff cannot point a row at an object of their choosing.
    for actor in (trainer, admin):
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await as_api.run(
                actor,
                "update app.mba_case_studies set storage_key = 'lessons/someone-elses' "
                "where id = $1",
                item_id,
            )
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await as_api.run(
                actor,
                "insert into app.mba_presentations (title, what_works, storage_key) "
                "values ('x', 'y', 'resumes/abc')",
            )
    upload_id, _ = await upload_file(client, storage, trainer, PDF_BYTES, **PDF)
    for query, args in (
        ("select app.attach_mba_upload($1, 'case_study', $2)", (UUID(upload_id), item_id)),
        ("select app.remove_mba_document('case_study', $1)", (item_id,)),
        ("select app.reorder_mba('case_study', $1)", ([item_id],)),
    ):
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await as_api.run(student, query, *args)


# --- Students ------------------------------------------------------------------


async def test_the_corner_shows_published_rows_in_staff_order_with_the_mba_courses(
    client: httpx.AsyncClient, world: World, storage: FakeStorage
) -> None:
    admin = await world.user("admin")
    await open_corner(client, world, admin)
    course = await world.course_id(MBA_COURSE)
    marked = await client.patch(
        f"{API}/admin/courses/{course}", json={"corner": "mba"}, headers=admin.headers
    )
    assert marked.status_code == 200
    first, second = (
        await make(client, admin, CASES, case()),
        await make(client, admin, CASES, case()),
    )
    await make(client, admin, CASES, case(is_published=False))
    await client.put(
        f"{CASES}/order", json={"ids": [second["id"], first["id"]]}, headers=admin.headers
    )
    await attach_pdf(client, storage, admin, CASES, first["id"])
    one_topic = await make(client, admin, TOPICS, topic())
    await make(client, admin, TOPICS, topic(is_published=False))
    one_deck = await make(client, admin, DECKS, deck())
    student = await ready_student(client, world, MBA_COURSE)

    response = await client.get(MBA, headers=student.headers)
    assert response.status_code == 200, response.text
    body = response.json()
    assert [c["id"] for c in body["case_studies"]] == [second["id"], first["id"]]
    assert body["case_studies_total"] == 2
    assert body["case_studies"][1]["has_pdf"] is True
    assert set(body["case_studies"][0]) == {
        "id", "title", "topic", "summary", "question_count", "has_body", "has_pdf",
    }  # fmt: skip
    assert [t["id"] for t in body["presentation_topics"]] == [one_topic["id"]]
    assert body["presentation_topics"][0]["points"] == ["The problem", "The customer", "The ask"]
    assert [d["id"] for d in body["presentations"]] == [one_deck["id"]]
    assert body["presentations"][0]["slides_url"] == "https://example.com/decks/one"
    assert [c["id"] for c in body["courses"]] == [str(course)]
    assert body["courses"][0]["has_access"] is True
    assert "storage_key" not in response.text and "mba/" not in response.text
    assert 'desc="4 round trips"' in response.headers["Server-Timing"]

    detail = await client.get(f"{MBA}/case-studies/{first['id']}", headers=student.headers)
    assert detail.status_code == 200
    assert detail.json()["questions"] == case()["questions"]
    assert detail.json()["pdf_name"] == "case.pdf"

    pages = {
        "case-studies": 2,
        "presentation-topics": 1,
        "presentations": 1,
    }
    for section, total in pages.items():
        page = await client.get(f"{MBA}/{section}", params={"limit": 1}, headers=student.headers)
        assert page.status_code == 200, page.text
        assert len(page.json()["items"]) == 1 and page.json()["page"]["total"] == total
        too_many = await client.get(
            f"{MBA}/{section}", params={"limit": 101}, headers=student.headers
        )
        assert too_many.status_code == 422
    by_topic = await client.get(
        f"{MBA}/case-studies", params={"topic": "Nothing"}, headers=student.headers
    )
    assert by_topic.json()["items"] == [] and by_topic.json()["topics"] == ["Strategy"]


async def test_a_pdf_opens_through_a_link_bound_to_the_person_and_the_session(
    app: FastAPI, client: httpx.AsyncClient, world: World, storage: FakeStorage
) -> None:
    admin = await world.user("admin")
    await open_corner(client, world, admin)
    made = await make(client, admin, CASES, case())
    await attach_pdf(client, storage, admin, CASES, made["id"])
    bare = await make(client, admin, DECKS, deck())
    student = await ready_student(client, world, MBA_COURSE)
    classmate = await ready_student(client, world, MBA_COURSE)

    link = await client.post(
        f"{MBA}/case-studies/{made['id']}/document-link", headers=student.headers
    )
    assert link.status_code == 200, link.text
    url = link.json()["url"]
    assert url.startswith("/api/v1/mba/media?token=") and "mba/" not in url.split("token=")[1]
    opened = await client.get(url, headers=student.headers)
    assert opened.status_code == 307
    assert opened.headers["location"].startswith("https://storage.test/mba/")
    assert opened.headers["cache-control"] == "no-store"

    assert (await client.get(url)).status_code == 401
    assert (await client.get(url, headers=classmate.headers)).status_code == 403
    # A lesson link does not open here, and this link does not open a lesson.
    as_lesson = await client.get(url.replace("/mba/media", "/media"), headers=student.headers)
    assert as_lesson.status_code == 403
    assert (
        await client.get(f"{MBA}/media", params={"token": "x" * 40}, headers=student.headers)
    ).status_code == 403

    no_file = await client.post(
        f"{MBA}/presentations/{bare['id']}/document-link", headers=student.headers
    )
    assert no_file.status_code == 404
    wrong_list = await client.post(
        f"{MBA}/presentations/{made['id']}/document-link", headers=student.headers
    )
    assert wrong_list.status_code == 404
    assert (
        await client.post(
            f"{MBA}/presentation-topics/{made['id']}/document-link", headers=student.headers
        )
    ).status_code == 422

    # Hidden after the link was issued: the link stops working.
    await client.patch(f"{CASES}/{made['id']}", json={"is_published": False}, headers=admin.headers)
    assert (await client.get(url, headers=student.headers)).status_code == 404
    assert (
        await client.post(f"{MBA}/case-studies/{made['id']}/document-link", headers=student.headers)
    ).status_code == 404
    await client.patch(f"{CASES}/{made['id']}", json={"is_published": True}, headers=admin.headers)

    app.state.storage = None
    try:
        down = await client.get(url, headers=student.headers)
        text_still_works = await client.get(MBA, headers=student.headers)
    finally:
        app.state.storage = storage
    assert down.status_code == 503 and down.json()["error"]["code"] == "storage_not_configured"
    assert text_still_works.status_code == 200


# --- Who is kept out -------------------------------------------------------------


async def test_the_corner_is_coming_soon_until_an_admin_picks_the_course(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    mode = await admin_db.fetchval(
        "select mode::text from app.feature_access where feature_key = 'mba_corner'"
    )
    assert mode == "coming_soon"
    admin = await world.user("admin")
    await make(client, admin, CASES, case())
    student = await ready_student(client, world, MBA_COURSE)
    closed = await client.get(MBA, headers=student.headers)
    assert closed.status_code == 403
    assert closed.json()["error"]["code"] == "feature_not_available"
    features = (await client.get(f"{API}/me", headers=student.headers)).json()["features"]
    mine = next(f for f in features if f["key"] == "mba_corner")
    assert (mine["mode"], mine["allowed"]) == ("coming_soon", False)

    await open_corner(client, world, admin)
    assert (await client.get(MBA, headers=student.headers)).status_code == 200
    features = (await client.get(f"{API}/me", headers=student.headers)).json()["features"]
    assert next(f for f in features if f["key"] == "mba_corner")["allowed"] is True


async def test_only_the_mba_course_gets_in(
    client: httpx.AsyncClient,
    world: World,
    storage: FakeStorage,
    as_api: AsApi,
    admin_db: asyncpg.Pool[Any],
) -> None:
    admin = await world.user("admin")
    await open_corner(client, world, admin)
    made = await make(client, admin, CASES, case())
    await attach_pdf(client, storage, admin, CASES, made["id"])
    paths = (
        ("GET", MBA),
        ("GET", f"{MBA}/case-studies"),
        ("GET", f"{MBA}/case-studies/{made['id']}"),
        ("GET", f"{MBA}/presentation-topics"),
        ("GET", f"{MBA}/presentations"),
        ("POST", f"{MBA}/case-studies/{made['id']}/document-link"),
        ("GET", f"{MBA}/media?token={'x' * 40}"),
    )
    for method, path in paths:
        assert (await client.request(method, path)).status_code == 401

    other_course = await ready_student(client, world, OTHER_COURSE)
    general_user = await world.user("user")
    await world.register_device(client, general_user)
    expired = await world.student(MBA_COURSE, access_days=-2)
    await world.register_device(client, expired)
    for actor in (other_course, general_user, expired):
        for method, path in paths:
            response = await client.request(method, path, headers=actor.headers)
            assert response.status_code == 403, (method, path)
            assert response.json()["error"]["code"] == "feature_not_available"
        for table in TABLES:
            assert await as_api.run(actor, f"select 1 from app.{table}") == []

    student = await ready_student(client, world, MBA_COURSE)
    assert len(await as_api.run(student, "select 1 from app.mba_case_studies")) == 1
    elsewhere = await client.get(MBA, headers=on_other_device(student).headers)
    assert elsewhere.json()["error"]["code"] == "device_not_current"
    for query in (
        "update app.mba_case_studies set title = 'x' returning id",
        "delete from app.mba_case_studies returning id",
    ):
        assert await as_api.run(student, query) == []
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(
            student,
            "insert into app.mba_presentation_topics (title, category, brief) values ('a','b','c')",
        )

    await admin_db.execute("update app.profiles set status = 'blocked' where id = $1", student.id)
    blocked = await client.get(MBA, headers=student.headers)
    assert blocked.json()["error"]["code"] == "account_blocked"

    await set_feature(admin_db, "mba_corner", "coming_soon")
    late = await ready_student(client, world, MBA_COURSE)
    assert (await client.get(MBA, headers=late.headers)).status_code == 403
    assert await as_api.run(late, "select 1 from app.mba_case_studies") == []


async def test_students_cannot_reach_the_staff_routes(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    await open_corner(client, world, admin)
    made = await make(client, admin, CASES, case())
    student = await ready_student(client, world, MBA_COURSE)
    calls = (
        ("GET", CASES, None),
        ("POST", CASES, case()),
        ("PATCH", f"{CASES}/{made['id']}", {"title": "x"}),
        ("PUT", f"{CASES}/order", {"ids": [made["id"]]}),
        ("DELETE", f"{CASES}/{made['id']}", None),
        ("PUT", f"{CASES}/{made['id']}/document", {"upload_id": str(uuid.uuid4())}),
        ("DELETE", f"{CASES}/{made['id']}/document", None),
        ("GET", TOPICS, None),
        ("POST", TOPICS, topic()),
        ("GET", DECKS, None),
        ("POST", DECKS, deck()),
    )
    for method, url, body in calls:
        assert (await client.request(method, url, json=body)).status_code == 401
        response = await client.request(method, url, json=body, headers=student.headers)
        assert response.status_code == 403, (method, url)
