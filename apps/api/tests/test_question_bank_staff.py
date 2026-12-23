"""Trainers and admins: the review queue, editing, approving and deleting."""

from __future__ import annotations

import json
import uuid
from typing import Any

import asyncpg
import httpx
import pytest
from fastapi import FastAPI

from app.core.question_bank import QUESTION_LABEL
from tests.conftest import Actor, World
from tests.helpers_counselling import student_on_device
from tests.helpers_people import audit_actions
from tests.helpers_question_bank import (
    ADMIN,
    BANK,
    COMPANIES,
    STAFF,
    approve,
    bank,  # noqa: F401 - fixture
    bank_routes,
    do_import,
    import_small,
    review,
    small_bank,
    small_ids,
    staff_all,
    student_questions,
    tag,
)

pytestmark = pytest.mark.usefixtures("bank")

HIDDEN_DRAFT = "Hidden: waiting for review"
HIDDEN_REJECTED = "Hidden: rejected"
HIDDEN_COMPANY = "Hidden: company not approved yet"


async def setup(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> tuple[str, dict[str, Any], Actor, Actor]:
    """A small bank of drafts. Returns (tag, ids, admin, trainer)."""
    admin = await world.user("admin", full_name="Asha Admin")
    trainer = await world.user("trainer", full_name="Tara Trainer")
    marker = tag()
    await import_small(client, admin, marker)
    return marker, await small_ids(admin_db, marker), admin, trainer


def new_question(**fields: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "topic": "Averages",
        "kind": "aptitude",
        "source_url": "https://forum.example.com/post/42",
        "prompt": f"The average of 4, 6 and 8 is? ({uuid.uuid4().hex[:6]})",
        "options": ["5", "6", "7"],
        "correct_index": 1,
        "model_answer": "6",
        "working": "18 / 3 = 6.",
        "verified": True,
    }
    body.update(fields)
    return body


async def test_review_queue_shows_everything_with_why_it_is_hidden(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    marker, ids, admin, trainer = await setup(client, world, admin_db)
    percent, work, hr, general = ids["questions"]

    page = await client.get(f"{STAFF}/questions", headers=trainer.headers)
    assert page.status_code == 200, page.text
    body = page.json()
    assert body["label"] == QUESTION_LABEL
    assert body["page"] == {"total": 4, "limit": 25, "offset": 0}
    by_id = {q["id"]: q for q in body["items"]}
    assert set(by_id) == set(ids["questions"])
    assert by_id[percent] == {
        "id": percent,
        "company_id": ids["company"],
        "company_slug": f"acme-{marker}",
        "company_name": f"Acme {marker}",
        "company_status": "draft",
        "round_id": ids["rounds"][0],
        "round_name": "Online test",
        "round_status": "draft",
        "topic": "Percentages",
        "kind": "aptitude",
        "difficulty": "easy",
        "year_reported": 2025,
        "source_url": "https://forum.example.com/acme/1",
        "source_name": "Example forum (candidate account)",
        "prompt": f"What is 10% of 200? ({marker})",
        "options": ["10", "20", "30"],
        "correct_index": 1,
        "model_answer": "20",
        "working": f"10/100 x 200 = 20. secret-working-{marker}",
        "verified": True,
        "status": "draft",
        "visible_to_students": False,
        "hidden_reason": HIDDEN_DRAFT,
        "reviewed_by_name": None,
        "reviewed_at": None,
        "review_note": None,
        "edited": False,
        "edited_by_name": None,
        "edited_at": None,
        "created_at": by_id[percent]["created_at"],
        "updated_at": by_id[percent]["updated_at"],
    }
    assert "official" not in page.text.replace(QUESTION_LABEL, "")

    # Approved, but the company is not: the row says so.
    result = await approve(client, trainer, "questions", [percent, general])
    assert result == {"status": "approved", "updated": 2, "hidden_by_company": 1}
    await review(client, admin, "questions", [work], "rejected", note="  Cannot verify  ")
    rows = {q["id"]: q for q in await staff_all(client, trainer, "questions")}
    assert (rows[percent]["visible_to_students"], rows[percent]["hidden_reason"]) == (
        False,
        HIDDEN_COMPANY,
    )
    assert (rows[general]["visible_to_students"], rows[general]["hidden_reason"]) == (True, None)
    assert rows[work]["hidden_reason"] == HIDDEN_REJECTED
    assert rows[hr]["hidden_reason"] == HIDDEN_DRAFT
    # The database stamped who and when; the note is trimmed.
    assert rows[percent]["reviewed_by_name"] == "Tara Trainer"
    assert rows[percent]["reviewed_at"] is not None
    assert (rows[work]["reviewed_by_name"], rows[work]["review_note"]) == (
        "Asha Admin",
        "Cannot verify",
    )

    counts = await client.get(f"{STAFF}/counts", headers=trainer.headers)
    assert counts.json() == {
        "companies": {"draft": 1, "approved": 0, "rejected": 0},
        "rounds": {"draft": 2, "approved": 0, "rejected": 0},
        "questions": {"draft": 1, "approved": 2, "rejected": 1},
        "questions_hidden_by_company": 1,
    }
    await approve(client, trainer, "companies", [ids["company"]])
    one = await client.get(f"{STAFF}/questions/{percent}", headers=trainer.headers)
    assert (one.json()["visible_to_students"], one.json()["hidden_reason"]) == (True, None)
    assert (await client.get(f"{STAFF}/counts", headers=admin.headers)).json()[
        "questions_hidden_by_company"
    ] == 0

    async def listed(**params: Any) -> set[str]:
        return {q["id"] for q in await staff_all(client, trainer, "questions", **params)}

    assert await listed(status="draft") == {hr}
    assert await listed(status="approved") == {percent, general}
    assert await listed(status="rejected") == {work}
    assert await listed(company_id=ids["company"]) == {percent, work, hr}
    assert await listed(general_only="true") == {general}
    assert await listed(kind="hr") == {hr}
    assert await listed(difficulty="hard") == {general}
    assert await listed(verified="false") == {hr}
    assert await listed(q="ratio") == {general}
    assert await listed(q="tell me") == {hr}
    assert await listed(q="%") == {percent, work}
    assert await listed(q="_") == set()
    assert await listed(company_id=str(uuid.uuid4())) == set()
    paged = await client.get(
        f"{STAFF}/questions", params={"limit": 3, "offset": 3}, headers=trainer.headers
    )
    assert (len(paged.json()["items"]), paged.json()["page"]["total"]) == (1, 4)
    for bad in ({"status": "published"}, {"limit": 101}, {"company_id": "x"}, {"kind": "official"}):
        assert (
            await client.get(f"{STAFF}/questions", params=bad, headers=trainer.headers)
        ).status_code == 422, bad
    assert (
        await client.get(f"{STAFF}/questions/{uuid.uuid4()}", headers=trainer.headers)
    ).status_code == 404


async def test_trainer_edits_a_question_but_cannot_touch_its_status(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    _marker, ids, admin, trainer = await setup(client, world, admin_db)
    percent, _, hr, general = ids["questions"]
    path = f"{STAFF}/questions/{percent}"

    edited = await client.patch(
        path,
        json={
            "prompt": "  What is 10% of 200?\n  Show the working.  ",
            "options": ["10", "20", "30", "40"],
            "correct_index": 1,
            "working": "10/100 x 200 = 20.",
            "difficulty": "medium",
            "year_reported": None,
            "source_name": "Example forum",
            "round_id": ids["rounds"][1],
        },
        headers=trainer.headers,
    )
    assert edited.status_code == 200, edited.text
    row = edited.json()
    # The line break inside the prompt is kept; only the ends are trimmed.
    assert row["prompt"] == "What is 10% of 200?\n  Show the working."
    assert (row["options"], row["difficulty"], row["year_reported"]) == (
        ["10", "20", "30", "40"],
        "medium",
        None,
    )
    assert (row["round_name"], row["model_answer"]) == ("HR interview", "20")
    assert (row["status"], row["edited"], row["edited_by_name"]) == ("draft", True, "Tara Trainer")
    assert row["edited_at"] is not None and row["reviewed_at"] is None

    # No route but the review routes can change a status: the field is refused.
    stored_before = await admin_db.fetchrow("select * from app.questions where id = $1", percent)
    for body in (
        {"status": "approved"},
        {"topic": "Percentages", "status": "approved"},
        {"reviewed_by": str(trainer.id)},
        {"reviewed_at": "2026-12-23T00:00:00Z"},
        {"review_note": "Looks fine"},
        {"edited_at": None},
        {"content_hash": "0" * 64},
        {"created_by": str(trainer.id)},
        {"company_id": None},
        {"official": True},
        {"visible_to_students": True},
        {},
        {"prompt": None},
        {"prompt": "   "},
        {"prompt": "x" * 6001},
        {"topic": None},
        {"kind": "official"},
        {"verified": None},
        {"source_url": None},
        {"source_url": "http://forum.example.com/post"},
        {"source_url": "javascript:alert(1)"},
        {"source_url": "https://user:pw@example.com/"},
        {"source_url": "https://exa mple.com"},
        {"options": ["only one"]},
        {"options": ["a", ""]},
        {"options": [str(n) for n in range(9)]},
        {"options": ["a", "b"], "correct_index": 2},
        {"correct_index": 4},
        {"correct_index": -1},
        {"options": None, "correct_index": 0},
        {"year_reported": 1800},
        {"round_id": str(uuid.uuid4())},
        {"model_answer": "x" * 10001},
        {"prompt": "nul \x00 here"},
    ):
        response = await client.patch(path, json=body, headers=trainer.headers)
        assert response.status_code == 422, body
    stored_after = await admin_db.fetchrow("select * from app.questions where id = $1", percent)
    assert stored_before == stored_after

    # Turning a multiple-choice question into an open one drops its correct option.
    opened = await client.patch(path, json={"options": None}, headers=trainer.headers)
    assert (opened.json()["options"], opened.json()["correct_index"]) == (None, None)
    # A general question takes no round; an open one takes no correct option.
    for body in ({"round_id": ids["rounds"][0]}, {"correct_index": 0}):
        target = general if "round_id" in body else hr
        response = await client.patch(
            f"{STAFF}/questions/{target}", json=body, headers=trainer.headers
        )
        assert response.status_code == 422, body
    assert (
        await client.patch(
            f"{STAFF}/questions/{uuid.uuid4()}", json={"topic": "X"}, headers=trainer.headers
        )
    ).status_code == 404

    # Editing an approved question keeps it approved, and students get the new text.
    await approve(client, admin, "companies", [ids["company"]])
    await approve(client, admin, "questions", [hr])
    fixed = await client.patch(
        f"{STAFF}/questions/{hr}", json={"topic": "Self introduction"}, headers=trainer.headers
    )
    assert (fixed.json()["status"], fixed.json()["visible_to_students"]) == ("approved", True)
    student = await student_on_device(world, fee=0)
    assert [q["topic"] for q in await student_questions(client, student)] == ["Self introduction"]

    # The audit log names the fields, never their content.
    entries = await admin_db.fetch(
        "select action, entity_id::text, details from app.audit_log where actor_id = $1 "
        "order by at, id",
        trainer.id,
    )
    assert [e["action"] for e in entries] == ["question_bank.question_updated"] * 3
    assert entries[0]["entity_id"] == percent
    assert json.loads(entries[0]["details"]) == {
        "fields": [
            "correct_index",
            "difficulty",
            "options",
            "prompt",
            "round_id",
            "source_name",
            "working",
            "year_reported",
        ]
    }
    assert "Show the working" not in "".join(e["details"] for e in entries)


async def test_a_question_added_by_hand_is_a_draft_with_a_source(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    _, ids, admin, trainer = await setup(client, world, admin_db)
    student = await student_on_device(world, fee=0)
    await approve(client, admin, "companies", [ids["company"]])

    async def create(actor: Actor = trainer, **fields: Any) -> httpx.Response:
        return await client.post(
            f"{STAFF}/questions", json=new_question(**fields), headers=actor.headers
        )

    created = await create(company_id=ids["company"], round_id=ids["rounds"][0])
    assert created.status_code == 201, created.text
    row = created.json()
    assert (row["status"], row["visible_to_students"], row["hidden_reason"]) == (
        "draft",
        False,
        HIDDEN_DRAFT,
    )
    assert (row["company_id"], row["round_name"], row["difficulty"]) == (
        ids["company"],
        "Online test",
        "medium",
    )
    assert (row["edited"], row["reviewed_by_name"]) == (False, None)
    stored = await admin_db.fetchrow(
        "select status::text, created_by, reviewed_by, content_hash from app.questions "
        "where id = $1",
        uuid.UUID(row["id"]),
    )
    assert stored is not None
    assert (stored["status"], stored["created_by"], stored["reviewed_by"]) == (
        "draft",
        trainer.id,
        None,
    )
    assert len(stored["content_hash"]) == 64
    # A draft, even in an approved company and even when made by an admin: invisible.
    general = await create(admin, kind="hr", options=None, correct_index=None)
    assert general.status_code == 201 and general.json()["status"] == "draft"
    assert await student_questions(client, student) == []
    assert (
        await client.post(f"{BANK}/questions/{row['id']}/reveal", headers=student.headers)
    ).status_code == 404
    await approve(client, trainer, "questions", [row["id"], general.json()["id"]])
    assert {q["id"] for q in await student_questions(client, student)} == {
        row["id"],
        general.json()["id"],
    }

    total = await admin_db.fetchval("select count(*) from app.questions")
    for fields in (
        {"status": "approved"},
        {"reviewed_by": str(trainer.id)},
        {"official": True},
        {"source_url": None},
        {"source_url": ""},
        {"source_url": "http://forum.example.com/post/42"},
        {"source_url": "javascript:alert(1)"},
        {"source_url": "data:text/html,<script>alert(1)</script>"},
        {"source_url": "//example.com/x"},
        {"source_url": "forum.example.com/post"},
        {"source_url": "https://user:pw@example.com/"},
        {"source_url": "https://localhost/post"},
        {"prompt": ""},
        {"kind": "official"},
        {"options": ["a"]},
        {"correct_index": 3},
        {"options": None},
        {"round_id": ids["rounds"][0]},
        {"company_id": str(uuid.uuid4())},
        {"company_id": ids["company"], "round_id": str(uuid.uuid4())},
        {"year_reported": 3000},
    ):
        response = await create(**fields)
        assert response.status_code == 422, fields
    missing = new_question()
    del missing["source_url"]
    assert (
        await client.post(f"{STAFF}/questions", json=missing, headers=trainer.headers)
    ).status_code == 422
    # The same question for the same company twice (spacing and capitals aside).
    prompt = "What is the capital of India?"
    assert (await create(prompt=prompt, company_id=ids["company"])).status_code == 201
    repeat = await create(prompt="  what IS the   capital of india? ", company_id=ids["company"])
    assert (repeat.status_code, repeat.json()["error"]["code"]) == (409, "question_exists")
    assert (await create(prompt=prompt)).status_code == 201  # a general question is another one
    assert await admin_db.fetchval("select count(*) from app.questions") == total + 2
    assert (await audit_actions(world, trainer)).count("question_bank.question_created") == 3


async def test_review_is_all_or_nothing(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    _, ids, admin, trainer = await setup(client, world, admin_db)

    async def statuses() -> list[str]:
        rows = await admin_db.fetch(
            "select status::text from app.questions union all "
            "select status::text from app.companies union all "
            "select status::text from app.company_rounds"
        )
        return [r["status"] for r in rows]

    for what, good in (
        ("questions", ids["questions"]),
        ("companies", [ids["company"]]),
        ("rounds", ids["rounds"]),
    ):
        # One id that does not exist: nothing changes, for any of them.
        response = await review(client, trainer, what, [*good, uuid.uuid4()])
        assert response.status_code == 404, what
        assert response.json()["error"]["code"] == "not_found"
        for ids_, status, extra in (
            ([], "approved", {}),
            ([good[0], good[0]], "approved", {}),
            ([uuid.uuid4() for _ in range(201)], "approved", {}),
            (good, "published", {}),
            (good, None, {}),
            (good, "approved", {"note": "x" * 1001}),
            (good, "approved", {"reviewed_by": str(admin.id)}),
            (["not-a-uuid"], "approved", {}),
        ):
            bad = await review(client, trainer, what, ids_, status, **extra)  # type: ignore[arg-type]
            assert bad.status_code == 422, (what, status, extra)
    # An id of another kind of row is "not found" too.
    assert (await review(client, trainer, "companies", ids["questions"][:1])).status_code == 404
    assert set(await statuses()) == {"draft"}
    assert await audit_actions(world, trainer) == []

    done = await review(client, trainer, "questions", ids["questions"], note="Checked the sources")
    assert done.json() == {"status": "approved", "updated": 4, "hidden_by_company": 3}
    assert (await review(client, trainer, "rounds", ids["rounds"])).json() == {
        "status": "approved",
        "updated": 2,
        "hidden_by_company": 2,
    }
    assert (await review(client, admin, "companies", [ids["company"]])).json() == {
        "status": "approved",
        "updated": 1,
        "hidden_by_company": 0,
    }
    assert set(await statuses()) == {"approved"}
    back = await review(client, trainer, "questions", ids["questions"][:2], "draft")
    assert back.json() == {"status": "draft", "updated": 2, "hidden_by_company": 0}

    entry = await admin_db.fetchrow(
        "select action, entity_type, entity_id, details from app.audit_log "
        "where actor_id = $1 order by at, id limit 1",
        trainer.id,
    )
    assert entry is not None
    assert (entry["action"], entry["entity_type"], entry["entity_id"]) == (
        "question_bank.questions_reviewed",
        "question",
        None,
    )
    details = json.loads(entry["details"])
    assert (details["status"], details["count"], details["has_note"]) == ("approved", 4, True)
    assert sorted(details["ids"]) == sorted(ids["questions"])
    assert "Checked the sources" not in entry["details"]


async def test_company_and_round_are_edited_and_reviewed(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    marker, ids, admin, trainer = await setup(client, world, admin_db)
    student = await student_on_device(world, fee=0)
    company_path = f"{STAFF}/companies/{ids['company']}"

    listed = await client.get(f"{STAFF}/companies", headers=trainer.headers)
    assert listed.status_code == 200, listed.text
    assert listed.json()["page"] == {"total": 1, "limit": 25, "offset": 0}
    company = listed.json()["items"][0]
    assert (company["slug"], company["status"], company["hidden_reason"]) == (
        f"acme-{marker}",
        "draft",
        HIDDEN_DRAFT,
    )
    assert company["rounds"] == {"draft": 2, "approved": 0, "rejected": 0}
    assert company["questions"] == {"draft": 3, "approved": 0, "rejected": 0}
    assert company["tips"] == ["Practise speed.", "Revise the basics."]
    assert "source_is_official" not in listed.text and "official" not in listed.text

    detail = await client.get(company_path, headers=trainer.headers)
    assert [r["name"] for r in detail.json()["round_list"]] == ["Online test", "HR interview"]
    first = detail.json()["round_list"][0]
    assert (first["question_count"], first["company_status"], first["hidden_reason"]) == (
        2,
        "draft",
        HIDDEN_DRAFT,
    )

    edited = await client.patch(
        company_path,
        json={
            "about": "An IT services company.",
            "tips": ["  Read the  job description. ", "Sleep well."],
            "checked_on": "2026-12-22",
            "source_url": "https://careers.example.com/acme/freshers",
        },
        headers=trainer.headers,
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["tips"] == ["Read the job description.", "Sleep well."]
    assert (edited.json()["about"], edited.json()["checked_on"]) == (
        "An IT services company.",
        "2026-12-22",
    )
    assert (edited.json()["status"], edited.json()["edited"]) == ("draft", True)
    assert edited.json()["hiring_process"] == "An online test, then an interview."
    for body in (
        {},
        {"status": "approved"},
        {"slug": "other"},
        {"name": ""},
        {"name": None},
        {"source_url": "http://careers.example.com"},
        {"checked_on": "yesterday"},
        {"tips": ["x" * 1001]},
        {"tips": "one string"},
        {"about": "x" * 5001},
    ):
        assert (
            await client.patch(company_path, json=body, headers=trainer.headers)
        ).status_code == 422, body
    assert (
        await client.patch(
            f"{STAFF}/companies/{uuid.uuid4()}", json={"name": "X"}, headers=trainer.headers
        )
    ).status_code == 404

    round_path = f"{STAFF}/rounds/{ids['rounds'][1]}"
    changed = await client.patch(
        round_path,
        json={
            "description": "One panel, about 20 minutes.",
            "duration_minutes": 20,
            "sections": [{"name": "Resume"}, {"name": "HR", "questions": 5, "minutes": 10}],
        },
        headers=trainer.headers,
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["sections"] == [
        {"name": "Resume", "questions": None, "minutes": None},
        {"name": "HR", "questions": 5, "minutes": 10},
    ]
    assert (changed.json()["duration_minutes"], changed.json()["edited"]) == (20, True)
    cleared = await client.patch(
        round_path, json={"duration_minutes": None}, headers=trainer.headers
    )
    assert cleared.json()["duration_minutes"] is None
    assert cleared.json()["description"] == "One panel, about 20 minutes."
    taken = await client.patch(round_path, json={"name": "online TEST"}, headers=trainer.headers)
    assert (taken.status_code, taken.json()["error"]["code"]) == (409, "round_name_taken")
    for body in (
        {},
        {"status": "approved"},
        {"company_id": str(uuid.uuid4())},
        {"position": 0},
        {"name": None},
        {"duration_minutes": 0},
        {"sections": [{"name": "A", "marks": 1}]},
        {"sections": [{"questions": 1}]},
        {"sections": [{"name": "A", "minutes": -1}]},
        {"source_url": "ftp://example.com/x"},
    ):
        assert (
            await client.patch(round_path, json=body, headers=trainer.headers)
        ).status_code == 422, body
    rounds = await staff_all(client, trainer, "rounds", company_id=ids["company"])
    assert [r["name"] for r in rounds] == ["Online test", "HR interview"]
    assert await staff_all(client, trainer, "rounds", status="approved") == []
    assert (await client.get(round_path, headers=trainer.headers)).json()["id"] == ids["rounds"][1]

    # Edited rows are left alone by the next import.
    again = await do_import(client, admin, [{"name": "acme.json", "content": small_bank(marker)}])
    assert again.json()["companies"]["protected"] == 1
    # (The untouched round has no source of its own, so it follows its company's edited one.)
    assert (again.json()["rounds"]["protected"], again.json()["rounds"]["inserted"]) == (1, 0)
    assert (await client.get(company_path, headers=trainer.headers)).json()[
        "about"
    ] == "An IT services company."

    # Approved by a trainer: students get the edited guide.
    await approve(client, trainer, "companies", [ids["company"]])
    await approve(client, trainer, "rounds", [ids["rounds"][1]])
    guide = (await client.get(f"{COMPANIES}/acme-{marker}", headers=student.headers)).json()
    assert guide["tips"] == ["Read the job description.", "Sleep well."]
    assert [r["description"] for r in guide["rounds"]] == ["One panel, about 20 minutes."]
    assert await audit_actions(world, trainer) == [
        "question_bank.company_updated",
        "question_bank.round_updated",
        "question_bank.round_updated",
        "question_bank.companies_reviewed",
        "question_bank.rounds_reviewed",
    ]
    details = await admin_db.fetch(
        "select details from app.audit_log where actor_id = $1", trainer.id
    )
    assert "job description" not in "".join(d["details"] for d in details)


async def test_only_admins_delete_and_a_company_with_questions_needs_force(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    _, ids, admin, trainer = await setup(client, world, admin_db)
    student = await student_on_device(world, fee=0)
    percent, work, hr, general = ids["questions"]
    await approve(client, admin, "companies", [ids["company"]])
    await approve(client, admin, "questions", ids["questions"])
    await client.put(
        f"{BANK}/questions/{percent}/progress", json={"bookmarked": True}, headers=student.headers
    )
    paths = {
        "question": f"{ADMIN}/questions/{general}",
        "round": f"{ADMIN}/rounds/{ids['rounds'][0]}",
        "company": f"{ADMIN}/companies/{ids['company']}",
    }

    for path in (*paths.values(), paths["company"] + "?force=true"):
        refused = await client.delete(path, headers=trainer.headers)
        assert (refused.status_code, refused.json()["error"]["code"]) == (403, "forbidden")
    assert (
        await do_import(client, trainer, [{"name": "a.json", "content": small_bank(tag())}])
    ).status_code == 403
    assert await admin_db.fetchval("select count(*) from app.questions") == 4
    assert await audit_actions(world, trainer) == []

    # A question: gone.
    assert (await client.delete(paths["question"], headers=admin.headers)).status_code == 204
    assert (await client.delete(paths["question"], headers=admin.headers)).status_code == 404
    # A round: its questions stay, without a round.
    assert (await client.delete(paths["round"], headers=admin.headers)).status_code == 204
    assert (await client.delete(paths["round"], headers=admin.headers)).status_code == 404
    rows = await admin_db.fetch("select id::text, round_id::text from app.questions order by id")
    assert {r["id"]: r["round_id"] for r in rows} == {
        percent: None,
        work: None,
        hr: ids["rounds"][1],
    }
    # A company that still has questions: refused until the admin confirms.
    refused = await client.delete(paths["company"], headers=admin.headers)
    assert (refused.status_code, refused.json()["error"]["code"]) == (409, "company_has_questions")
    assert await admin_db.fetchval("select count(*) from app.questions") == 3
    assert (
        await client.delete(paths["company"], params={"force": "true"}, headers=admin.headers)
    ).status_code == 204
    for table in ("companies", "company_rounds", "questions", "question_progress"):
        assert await admin_db.fetchval(f"select count(*) from app.{table}") == 0, table
    assert (await client.delete(paths["company"], headers=admin.headers)).status_code == 404
    assert await student_questions(client, student) == []

    entries = await admin_db.fetch(
        "select action, details from app.audit_log where actor_id = $1 "
        "and action like 'question_bank.%deleted' order by at, id",
        admin.id,
    )
    assert [e["action"] for e in entries] == [
        "question_bank.question_deleted",
        "question_bank.round_deleted",
        "question_bank.company_deleted",
    ]
    assert json.loads(entries[1]["details"]) == {"questions_left_without_round": 2}
    assert json.loads(entries[2]["details"]) == {"rounds": 1, "questions": 3, "force": True}

    # A company with no questions needs no confirmation.
    other = tag()
    document = small_bank(other)
    document["questions"] = []
    await do_import(client, admin, [{"name": "empty.json", "content": document}])
    empty = await admin_db.fetchval("select id from app.companies")
    assert (
        await client.delete(f"{ADMIN}/companies/{empty}", headers=admin.headers)
    ).status_code == 204


async def test_trainers_review_and_edit_but_reach_no_admin_route(
    app: FastAPI, client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    _, ids, _, trainer = await setup(client, world, admin_db)
    routes = bank_routes(app)
    admin_routes = [r for r in routes if "/admin/" in r.path]
    staff_routes = [r for r in routes if "/staff/" in r.path]
    assert {
        (next(iter(r.methods)), r.path.rsplit("/question-bank", 1)[1]) for r in admin_routes
    } == {
        ("POST", "/import"),
        ("DELETE", "/questions/{question_id}"),
        ("DELETE", "/companies/{company_id}"),
        ("DELETE", "/rounds/{round_id}"),
    }
    assert len(staff_routes) == 14

    def real(path: str) -> str:
        for name, value in (
            ("{question_id}", ids["questions"][0]),
            ("{company_id}", ids["company"]),
            ("{round_id}", ids["rounds"][0]),
        ):
            path = path.replace(name, value)
        return path

    for route in admin_routes:
        for method in route.methods:
            response = await client.request(
                method, real(route.path), json={"files": []}, headers=trainer.headers
            )
            assert response.status_code == 403, f"{method} {route.path}"
    for route in staff_routes:
        if route.methods == {"GET"}:
            response = await client.get(real(route.path), headers=trainer.headers)
            assert response.status_code == 200, route.path
    assert await admin_db.fetchval("select count(*) from app.questions") == 4
    # No route of the bank lets anyone write a status except the three review routes.
    writes = {r.path for r in routes if r.methods & {"POST", "PUT", "PATCH"}}
    assert {p for p in writes if p.endswith("/review")} == {
        f"{STAFF}/questions/review",
        f"{STAFF}/companies/review",
        f"{STAFF}/rounds/review",
    }
