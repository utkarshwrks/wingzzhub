"""Company guides and the question bank as students use them, and as they attack them."""

from __future__ import annotations

import uuid
from typing import Any

import asyncpg
import httpx
import pytest
from fastapi import FastAPI

from app.core.question_bank import QUESTION_LABEL
from tests.conftest import Actor, World
from tests.helpers_counselling import student_on_device
from tests.helpers_question_bank import (
    ANSWER_KEYS,
    API,
    BANK,
    COMPANIES,
    REVIEW_KEYS,
    approve,
    bank,  # noqa: F401 - fixture
    bank_routes,
    import_small,
    review,
    set_feature,
    small_ids,
    student_questions,
    tag,
)

pytestmark = pytest.mark.usefixtures("bank")


async def approved_bank(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> tuple[str, dict[str, Any], Actor]:
    """A small bank with everything approved. Returns (tag, ids, the admin)."""
    admin = await world.user("admin")
    marker = tag()
    await import_small(client, admin, marker)
    ids = await small_ids(admin_db, marker)
    await approve(client, admin, "companies", [ids["company"]])
    await approve(client, admin, "rounds", ids["rounds"])
    await approve(client, admin, "questions", ids["questions"])
    return marker, ids, admin


def student_urls(ids: dict[str, Any], slug: str) -> list[tuple[str, str, dict[str, Any] | None]]:
    question = ids["questions"][0]
    return [
        ("GET", COMPANIES, None),
        ("GET", f"{COMPANIES}/{slug}", None),
        ("GET", f"{BANK}/filters", None),
        ("GET", f"{BANK}/summary", None),
        ("GET", f"{BANK}/questions", None),
        ("POST", f"{BANK}/questions/{question}/reveal", None),
        ("PUT", f"{BANK}/questions/{question}/progress", {"known": True}),
    ]


async def test_student_reads_an_approved_company_guide(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    marker, _ids, _ = await approved_bank(client, world, admin_db)
    student = await student_on_device(world, fee=0)

    listed = await client.get(COMPANIES, headers=student.headers)
    assert listed.status_code == 200, listed.text
    assert listed.json() == {
        "items": [
            {
                "slug": f"acme-{marker}",
                "name": f"Acme {marker}",
                "about": "A services company.",
                "round_count": 2,
                "question_count": 3,
            }
        ]
    }

    detail = await client.get(f"{COMPANIES}/acme-{marker}", headers=student.headers)
    assert detail.status_code == 200, detail.text
    company = detail.json()
    assert set(company) == {
        "slug",
        "name",
        "about",
        "hiring_process",
        "tips",
        "source_url",
        "checked_on",
        "rounds",
        "question_count",
    }
    assert company["tips"] == ["Practise speed.", "Revise the basics."]
    assert (company["source_url"], company["checked_on"]) == (
        "https://careers.example.com/acme",
        "2026-12-20",
    )
    assert [r["name"] for r in company["rounds"]] == ["Online test", "HR interview"]
    first = company["rounds"][0]
    assert set(first) == {
        "id",
        "position",
        "name",
        "description",
        "format",
        "duration_minutes",
        "sections",
        "source_url",
        "checked_on",
    }
    assert first["sections"] == [{"name": "Numerical ability", "questions": 20, "minutes": 40}]
    assert (first["duration_minutes"], company["rounds"][1]["duration_minutes"]) == (90, None)
    # A round with no source of its own carries its company's.
    assert first["source_url"] == "https://careers.example.com/acme"
    # Nothing says the source is official, and nothing about the review leaks.
    for text in (listed.text, detail.text):
        assert "official" not in text
        for key in REVIEW_KEYS:
            assert key not in text, key

    for missing in ("no-such-company", f"acme-{marker}x"):
        response = await client.get(f"{COMPANIES}/{missing}", headers=student.headers)
        assert response.status_code == 404
    for bad in ("Acme%20Corp", "UPPER", "a--b", "x" * 61):
        assert (await client.get(f"{COMPANIES}/{bad}", headers=student.headers)).status_code == 422


async def test_question_list_never_carries_answers_or_review_fields(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    marker, ids, _ = await approved_bank(client, world, admin_db)
    student = await student_on_device(world, fee=0)

    response = await client.get(f"{BANK}/questions", headers=student.headers)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["label"] == QUESTION_LABEL
    assert body["next_after"] is None
    assert [q["id"] for q in body["items"]] == sorted(ids["questions"])
    by_id = {q["id"]: q for q in body["items"]}
    percent = by_id[ids["questions"][0]]
    assert percent == {
        "id": ids["questions"][0],
        "company_slug": f"acme-{marker}",
        "company_name": f"Acme {marker}",
        "round_id": ids["rounds"][0],
        "round_name": "Online test",
        "topic": "Percentages",
        "kind": "aptitude",
        "difficulty": "easy",
        "year_reported": 2025,
        "source_url": "https://forum.example.com/acme/1",
        "source_name": "Example forum (candidate account)",
        "prompt": f"What is 10% of 200? ({marker})",
        "options": ["10", "20", "30"],
        "has_answer": True,
        "verified": True,
        "known": False,
        "bookmarked": False,
        "revealed": False,
    }
    hr = by_id[ids["questions"][2]]
    # An open question; the line break of its prompt is kept.
    assert hr["options"] is None and hr["has_answer"] is True
    assert hr["prompt"] == f"Tell me about yourself.\nKeep it short. ({marker})"
    general = by_id[ids["questions"][3]]
    assert (general["company_slug"], general["company_name"], general["round_id"]) == (
        None,
        None,
        None,
    )

    # The raw text of every list-like response: no answer, no working, no review.
    filters = await client.get(f"{BANK}/filters", headers=student.headers)
    summary = await client.get(f"{BANK}/summary", headers=student.headers)
    for raw in (response.text, filters.text, summary.text):
        for key in (*ANSWER_KEYS, *REVIEW_KEYS):
            assert key not in raw, key
        assert f"secret-working-{marker}" not in raw
        assert f"secret-answer-{marker}" not in raw
        assert "official" not in raw.replace(QUESTION_LABEL, "")
    assert filters.json()["label"] == summary.json()["label"] == QUESTION_LABEL


async def test_filters_narrow_the_list(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    marker, ids, _ = await approved_bank(client, world, admin_db)
    student = await student_on_device(world, fee=0)
    percent, work, hr, general = ids["questions"]
    slug = f"acme-{marker}"

    async def listed(**params: Any) -> set[str]:
        return {q["id"] for q in await student_questions(client, student, **params)}

    assert await listed(company=slug) == {percent, work, hr}
    assert await listed(general_only="true") == {general}
    assert await listed(round_id=ids["rounds"][0]) == {percent, work}
    assert await listed(round_id=ids["rounds"][1]) == {hr}
    assert await listed(topic="percentages") == {percent}
    assert await listed(topic="  Time and work ") == {work}
    assert await listed(kind="hr") == {hr}
    assert await listed(difficulty="hard") == {general}
    assert await listed(kind="aptitude", difficulty="easy", company=slug) == {percent}
    assert await listed(company="no-such-company") == set()
    assert await listed(round_id=str(uuid.uuid4())) == set()
    assert await listed(topic="No such topic") == set()
    assert await listed(bookmarked_only="true") == set()

    filters = (await client.get(f"{BANK}/filters", headers=student.headers)).json()
    assert (filters["total"], filters["general_count"]) == (4, 1)
    assert filters["companies"] == [
        {
            "slug": slug,
            "name": f"Acme {marker}",
            "question_count": 3,
            "rounds": [
                {"id": ids["rounds"][0], "name": "Online test", "question_count": 2},
                {"id": ids["rounds"][1], "name": "HR interview", "question_count": 1},
            ],
        }
    ]
    assert filters["topics"] == [
        {"topic": "Introduction", "question_count": 1},
        {"topic": "Percentages", "question_count": 1},
        {"topic": "Ratio", "question_count": 1},
        {"topic": "Time and work", "question_count": 1},
    ]
    assert filters["kinds"] == [
        {"kind": "aptitude", "question_count": 3},
        {"kind": "hr", "question_count": 1},
    ]
    assert filters["difficulties"] == [
        {"difficulty": "easy", "question_count": 2},
        {"difficulty": "medium", "question_count": 1},
        {"difficulty": "hard", "question_count": 1},
    ]


async def test_unapproved_rows_leave_every_list_count_and_filter(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    marker, ids, admin = await approved_bank(client, world, admin_db)
    student = await student_on_device(world, fee=0)
    percent, work, hr, general = ids["questions"]
    slug = f"acme-{marker}"

    async def snapshot() -> dict[str, Any]:
        companies = (await client.get(COMPANIES, headers=student.headers)).json()["items"]
        detail = await client.get(f"{COMPANIES}/{slug}", headers=student.headers)
        filters = (await client.get(f"{BANK}/filters", headers=student.headers)).json()
        summary = (await client.get(f"{BANK}/summary", headers=student.headers)).json()
        return {
            "companies": [(c["slug"], c["round_count"], c["question_count"]) for c in companies],
            "detail": detail.status_code,
            "rounds": [r["name"] for r in detail.json().get("rounds", [])],
            "questions": {q["id"] for q in await student_questions(client, student)},
            "topics": [t["topic"] for t in filters["topics"]],
            "filter_companies": [(c["slug"], c["question_count"]) for c in filters["companies"]],
            "filter_rounds": [r["name"] for c in filters["companies"] for r in c["rounds"]],
            "total": (filters["total"], summary["total"]),
            "summary_companies": [c["slug"] for c in summary["companies"]],
        }

    # One question rejected, one sent back to draft.
    await review(client, admin, "questions", [percent], "rejected")
    await review(client, admin, "questions", [hr], "draft")
    assert await snapshot() == {
        "companies": [(slug, 2, 1)],
        "detail": 200,
        "rounds": ["Online test", "HR interview"],
        "questions": {work, general},
        "topics": ["Ratio", "Time and work"],
        "filter_companies": [(slug, 1)],
        "filter_rounds": ["Online test"],
        "total": (2, 2),
        "summary_companies": [slug],
    }
    for hidden in (percent, hr):
        for response in (
            await client.post(f"{BANK}/questions/{hidden}/reveal", headers=student.headers),
            await client.put(
                f"{BANK}/questions/{hidden}/progress",
                json={"bookmarked": True},
                headers=student.headers,
            ),
        ):
            assert response.status_code == 404
            assert response.json()["error"] == {
                **response.json()["error"],
                "code": "not_found",
                "message": "Not found.",
            }
    # ... exactly what an id that never existed gets.
    never = await client.post(f"{BANK}/questions/{uuid.uuid4()}/reveal", headers=student.headers)
    assert (never.status_code, never.json()["error"]["message"]) == (404, "Not found.")
    assert (
        await admin_db.fetchval(
            "select count(*) from app.question_progress where user_id = $1", student.id
        )
        == 0
    )

    # A round sent back to draft: its questions stay, without naming the round,
    # and asking by the round's id looks like asking by an id that never existed.
    await review(client, admin, "rounds", [ids["rounds"][0]], "draft")
    view = await snapshot()
    assert (view["rounds"], view["filter_rounds"]) == (["HR interview"], [])
    assert view["companies"] == [(slug, 1, 1)]
    listed = await student_questions(client, student, company=slug)
    assert [(q["id"], q["round_id"], q["round_name"]) for q in listed] == [(work, None, None)]
    assert await student_questions(client, student, round_id=ids["rounds"][0]) == []

    # The company rejected: it is gone everywhere, and its questions with it.
    await review(client, admin, "companies", [ids["company"]], "rejected")
    assert await snapshot() == {
        "companies": [],
        "detail": 404,
        "rounds": [],
        "questions": {general},
        "topics": ["Ratio"],
        "filter_companies": [],
        "filter_rounds": [],
        "total": (1, 1),
        "summary_companies": [],
    }
    assert await student_questions(client, student, company=slug) == []
    assert (
        await client.post(f"{BANK}/questions/{work}/reveal", headers=student.headers)
    ).status_code == 404


async def test_reveal_shows_the_answer_and_is_recorded(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    marker, ids, _ = await approved_bank(client, world, admin_db)
    student = await student_on_device(world, fee=0)
    percent, _, hr, _ = ids["questions"]

    revealed = await client.post(f"{BANK}/questions/{percent}/reveal", headers=student.headers)

    assert revealed.status_code == 200, revealed.text
    assert revealed.json() == {
        "question_id": percent,
        "label": QUESTION_LABEL,
        "correct_index": 1,
        "model_answer": "20",
        "working": f"10/100 x 200 = 20. secret-working-{marker}",
        "verified": True,
    }
    for key in REVIEW_KEYS:
        assert key not in revealed.text
    open_answer = await client.post(f"{BANK}/questions/{hr}/reveal", headers=student.headers)
    assert open_answer.json()["correct_index"] is None
    assert open_answer.json()["model_answer"].endswith(f"secret-answer-{marker}")
    await client.post(f"{BANK}/questions/{percent}/reveal", headers=student.headers)

    rows = await admin_db.fetch(
        "select question_id::text, revealed_count, known, bookmarked "
        "from app.question_progress where user_id = $1 order by revealed_count",
        student.id,
    )
    assert [tuple(r.values()) for r in rows] == [(hr, 1, False, False), (percent, 2, False, False)]
    listed = {q["id"]: q["revealed"] for q in await student_questions(client, student)}
    assert [listed[i] for i in ids["questions"]] == [True, False, True, False]
    assert (
        await client.get(f"{BANK}/questions/{percent}/reveal", headers=student.headers)
    ).status_code == 405
    assert (
        await client.post(f"{BANK}/questions/not-a-uuid/reveal", headers=student.headers)
    ).status_code == 422


async def test_progress_marks_are_the_callers_own(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    _, ids, admin = await approved_bank(client, world, admin_db)
    alice = await student_on_device(world, fee=0)
    bob = await student_on_device(world, fee=0)
    percent, work, _, general = ids["questions"]

    async def mark(actor: Actor, question: str, **body: Any) -> httpx.Response:
        return await client.put(
            f"{BANK}/questions/{question}/progress", json=body, headers=actor.headers
        )

    first = await mark(alice, percent, known=True)
    assert first.status_code == 200, first.text
    assert first.json() == {
        "question_id": percent,
        "known": True,
        "bookmarked": False,
        "revealed": False,
    }
    # A mark that is left out is not changed.
    second = await mark(alice, percent, bookmarked=True)
    assert (second.json()["known"], second.json()["bookmarked"]) == (True, True)
    assert (await mark(alice, percent, known=False)).json()["bookmarked"] is True
    await mark(alice, general, bookmarked=True)
    await client.post(f"{BANK}/questions/{work}/reveal", headers=alice.headers)

    for body in (
        {},
        {"known": None},
        {"known": "yes please"},
        {"revealed": True},
        {"known": True, "user_id": str(bob.id)},
        {"known": True, "revealed_count": 0},
    ):
        assert (await mark(alice, percent, **body)).status_code == 422, body

    async def summary(actor: Actor) -> tuple[int, int, int]:
        body = (await client.get(f"{BANK}/summary", headers=actor.headers)).json()
        return body["revealed"], body["known"], body["bookmarked"]

    assert await summary(alice) == (1, 0, 2)
    assert {q["id"] for q in await student_questions(client, alice, bookmarked_only="true")} == {
        percent,
        general,
    }
    # Bob sees none of Alice's marks, by any route; nor does an admin as their own.
    assert await summary(bob) == (0, 0, 0)
    assert await summary(admin) == (0, 0, 0)
    assert await student_questions(client, bob, bookmarked_only="true") == []
    for question in await student_questions(client, bob):
        assert (question["known"], question["bookmarked"], question["revealed"]) == (
            False,
            False,
            False,
        )
    # There is no way to name another student: extra parameters are ignored.
    spoofed = await client.get(
        f"{BANK}/summary", params={"user_id": str(alice.id)}, headers=bob.headers
    )
    assert spoofed.json()["bookmarked"] == 0
    assert await admin_db.fetchval("select count(*) from app.question_progress") == 3

    # Marks on a question that is hidden later are not counted.
    await review(client, admin, "questions", [percent], "rejected")
    assert await summary(alice) == (1, 0, 1)


async def test_only_accounts_with_the_feature_get_in(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    marker, ids, _ = await approved_bank(client, world, admin_db)
    slug = f"acme-{marker}"
    general_user = await world.user("user")
    expired = await student_on_device(world, access_days=-1, fee=0)
    blocked = await student_on_device(world, fee=0)
    await admin_db.execute("update app.profiles set status = 'blocked' where id = $1", blocked.id)
    new_password = await world.user("student", must_change_password=True)

    async def codes(actor: Actor | None) -> set[tuple[int, str]]:
        found = set()
        for method, url, body in student_urls(ids, slug):
            response = await client.request(
                method, url, json=body, headers=actor.headers if actor else None
            )
            found.add((response.status_code, response.json()["error"]["code"]))
        return found

    assert await codes(None) == {(401, "unauthorized")}
    assert await codes(general_user) == {(403, "feature_not_available")}
    assert await codes(expired) == {(403, "feature_not_available")}
    assert await codes(blocked) == {(403, "account_blocked")}
    assert await codes(new_password) == {(403, "password_change_required")}
    assert await admin_db.fetchval("select count(*) from app.question_progress") == 0

    # The admin switches the features off again ("Coming soon").
    student = await student_on_device(world, fee=0)
    await set_feature(admin_db, "question_bank", "coming_soon")
    for method, url, body in student_urls(ids, slug):
        response = await client.request(method, url, json=body, headers=student.headers)
        if url.startswith(COMPANIES):
            assert response.status_code == 200, url
        else:
            assert (response.status_code, response.json()["error"]["code"]) == (
                403,
                "feature_not_available",
            ), url
    # Without the question bank, the company guide does not count questions.
    listed = (await client.get(COMPANIES, headers=student.headers)).json()["items"]
    assert [(c["slug"], c["question_count"]) for c in listed] == [(slug, None)]
    detail = (await client.get(f"{COMPANIES}/{slug}", headers=student.headers)).json()
    assert detail["question_count"] is None

    await set_feature(admin_db, "companies", "coming_soon")
    assert await codes(student) == {(403, "feature_not_available")}


async def test_question_bank_alone_still_names_companies_and_rounds(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    marker, ids, admin = await approved_bank(client, world, admin_db)
    slug = f"acme-{marker}"
    student = await student_on_device(world, fee=0)
    await set_feature(admin_db, "companies", "coming_soon")

    assert (await client.get(COMPANIES, headers=student.headers)).status_code == 403
    assert (await client.get(f"{COMPANIES}/{slug}", headers=student.headers)).status_code == 403
    listed = await student_questions(client, student, company=slug)
    assert {q["id"] for q in listed} == set(ids["questions"][:3])
    assert {q["company_name"] for q in listed} == {f"Acme {marker}"}
    filters = (await client.get(f"{BANK}/filters", headers=student.headers)).json()
    assert [(c["slug"], c["name"], c["question_count"]) for c in filters["companies"]] == [
        (slug, f"Acme {marker}", 3)
    ]
    assert {r["name"]: r["question_count"] for r in filters["companies"][0]["rounds"]} == {
        "Online test": 2,
        "HR interview": 1,
    }
    summary = (await client.get(f"{BANK}/summary", headers=student.headers)).json()
    assert (summary["total"], [c["slug"] for c in summary["companies"]]) == (4, [slug])

    # Still nothing about what is not approved.
    await review(client, admin, "rounds", [ids["rounds"][0]], "rejected")
    filters = (await client.get(f"{BANK}/filters", headers=student.headers)).json()
    assert [r["name"] for r in filters["companies"][0]["rounds"]] == ["HR interview"]
    await review(client, admin, "companies", [ids["company"]], "draft")
    filters = (await client.get(f"{BANK}/filters", headers=student.headers)).json()
    assert (filters["companies"], filters["total"]) == ([], 1)
    assert await student_questions(client, student, company=slug) == []


async def test_staff_get_the_students_view_on_student_routes(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    marker, ids, admin = await approved_bank(client, world, admin_db)
    trainer = await world.user("trainer")
    percent, work, hr, general = ids["questions"]
    await review(client, admin, "questions", [percent], "draft")
    await review(client, admin, "rounds", [ids["rounds"][1]], "rejected")
    other = tag()
    await import_small(client, admin, other)  # a second company, all drafts

    for actor in (trainer, admin):
        companies = (await client.get(COMPANIES, headers=actor.headers)).json()["items"]
        assert [(c["slug"], c["round_count"], c["question_count"]) for c in companies] == [
            (f"acme-{marker}", 1, 2)
        ]
        assert (
            await client.get(f"{COMPANIES}/acme-{other}", headers=actor.headers)
        ).status_code == 404
        detail = (await client.get(f"{COMPANIES}/acme-{marker}", headers=actor.headers)).json()
        assert [r["name"] for r in detail["rounds"]] == ["Online test"]
        assert {q["id"] for q in await student_questions(client, actor)} == {work, hr, general}
        filters = (await client.get(f"{BANK}/filters", headers=actor.headers)).json()
        assert filters["total"] == 3
        assert [c["slug"] for c in filters["companies"]] == [f"acme-{marker}"]
        assert [r["name"] for r in filters["companies"][0]["rounds"]] == ["Online test"]
        assert "Percentages" not in [t["topic"] for t in filters["topics"]]
        assert (await client.get(f"{BANK}/summary", headers=actor.headers)).json()["total"] == 3


async def test_students_cannot_call_any_staff_or_admin_question_bank_route(
    app: FastAPI, client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    _marker, ids, _ = await approved_bank(client, world, admin_db)
    routes = [r for r in bank_routes(app) if "/staff/" in r.path or "/admin/" in r.path]
    assert len(routes) >= 18
    before = await admin_db.fetch(
        "select id, status::text, updated_at from app.questions order by id"
    )

    for role in ("user", "student"):
        actor = (
            await student_on_device(world, fee=0) if role == "student" else await world.user("user")
        )
        for route in routes:
            for method in route.methods:
                # Real ids, so a route that forgot its check would really do something.
                path = route.path
                for name, value in (
                    ("{question_id}", ids["questions"][0]),
                    ("{company_id}", ids["company"]),
                    ("{round_id}", ids["rounds"][0]),
                ):
                    path = path.replace(name, value)
                response = await client.request(
                    method,
                    path,
                    json={"ids": [ids["questions"][0]], "status": "rejected"},
                    headers=actor.headers,
                )
                assert response.status_code == 403, f"{role} {method} {route.path}"
                assert response.json()["error"]["code"] == "forbidden"
                for key in (*ANSWER_KEYS, *REVIEW_KEYS):
                    assert key not in response.text
    after = await admin_db.fetch(
        "select id, status::text, updated_at from app.questions order by id"
    )
    assert [tuple(r.values()) for r in before] == [tuple(r.values()) for r in after]
    assert await admin_db.fetchval("select count(*) from app.companies") == 1


async def test_every_question_bank_route_requires_a_token(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    for route in bank_routes(app):
        for method in route.methods:
            response = await client.request(method, route.example_path(), json={})
            assert response.status_code == 401, f"{method} {route.path}"
    assert f"{API}/question-bank/questions" in {r.path for r in bank_routes(app)}


async def test_injection_attempts_in_filters_are_inert(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    _, _ids, _ = await approved_bank(client, world, admin_db)
    student = await student_on_device(world, fee=0)
    for topic in ("' or 1=1 --", "%", "_", "Percentages'; drop table app.questions; --"):
        response = await client.get(
            f"{BANK}/questions", params={"topic": topic}, headers=student.headers
        )
        assert response.status_code == 200, topic
        assert response.json()["items"] == []
    assert len(await student_questions(client, student)) == 4


async def test_the_guides_and_the_bank_are_only_for_the_students_current_device(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    marker, ids, admin = await approved_bank(client, world, admin_db)
    slug = f"acme-{marker}"
    student = await student_on_device(world, fee=0)
    never_registered = await world.student(fee=0)
    trainer = await world.user("trainer")

    async def answers(headers: dict[str, str]) -> set[tuple[int, str | None]]:
        found: set[tuple[int, str | None]] = set()
        for method, url, body in student_urls(ids, slug):
            response = await client.request(method, url, json=body, headers=headers)
            error = response.json().get("error") if response.status_code >= 400 else None
            found.add((response.status_code, error["code"] if error else None))
            if response.status_code >= 400:
                assert "Acme" not in response.text and "model_answer" not in response.text
        return found

    refused = {(403, "device_not_current")}
    assert await answers({**student.headers, "X-Device-Id": uuid.uuid4().hex}) == refused
    assert await answers({"Authorization": student.headers["Authorization"]}) == refused
    assert await answers(never_registered.headers) == refused
    assert await admin_db.fetchval("select count(*) from app.question_progress") == 0

    # The registered device, and staff from anywhere, get in.
    assert {status for status, _ in await answers(student.headers)} == {200}
    for staff in (trainer, admin):
        headers = {"Authorization": staff.headers["Authorization"]}
        assert {status for status, _ in await answers(headers)} == {200}
