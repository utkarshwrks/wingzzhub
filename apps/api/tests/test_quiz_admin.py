"""Admin and trainer quiz routes: permissions, bulk paste, results, CSV, rescore."""

from __future__ import annotations

import csv
import io
import uuid
from datetime import UTC, datetime, timedelta, timezone
from typing import Any

import asyncpg
import httpx
from fastapi import FastAPI

from tests.conftest import Actor, World, api_routes
from tests.helpers_quiz import (
    API,
    CORRECT,
    SECRET_EXPLANATION,
    attempt_count,
    make_quiz,
    ready_student,
    start,
    take,
)

PASTE = """Q: Pick the correct sentence.
A) She go.
B) She goes.
C) She going.
D) She gone.
Answer: B

Q: Which word is a noun?
A) Run
B) Table
Answer: b
Explanation: A table is a thing.
"""

BAD_PASTE = """Q: Good one?
A) Yes
B) No
Answer: A

Q: Answer out of range?
A) Yes
B) No
Answer: D

Q: Another good one?
A) Yes
B) No
Answer: B
"""


def quiz_body(course_id: Any, **overrides: Any) -> dict[str, Any]:
    now = datetime.now(UTC)
    body: dict[str, Any] = {
        "course_id": str(course_id),
        "level": "basic",
        "title": "Tenses, week 3",
        "starts_at": (now + timedelta(hours=1)).isoformat(),
        "ends_at": (now + timedelta(hours=3)).isoformat(),
        "duration_minutes": 20,
    }
    body.update(overrides)
    return body


async def audit_actions(db: asyncpg.Pool[Any], actor: Actor, quiz_id: Any) -> list[str]:
    rows = await db.fetch(
        "select action from app.audit_log where actor_id = $1 and entity_id = $2::uuid "
        "order by at, id",
        actor.id,
        str(quiz_id),
    )
    return [r["action"] for r in rows]


# --- Permissions --------------------------------------------------------------


async def test_students_and_general_users_cannot_call_any_staff_or_admin_quiz_route(
    app: FastAPI, client: httpx.AsyncClient, world: World
) -> None:
    routes = [
        r
        for r in api_routes(app)
        if r.path.startswith((f"{API}/staff/quizzes", f"{API}/admin/quizzes"))
    ]
    assert len(routes) >= 14

    student = await ready_student(world, client)
    general = await world.user("user")
    blocked_admin = await world.user("admin", status="blocked")
    for actor in (student, general, blocked_admin):
        for route in routes:
            for method in route.methods:
                response = await client.request(
                    method, route.example_path(), json={}, headers=actor.headers
                )
                assert response.status_code == 403, f"{method} {route.path}"
                assert "correct_index" not in response.text


async def test_student_cannot_read_keys_results_or_the_csv_of_a_real_quiz(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await ready_student(world, client)
    quiz = await make_quiz(world)
    await take(client, student, quiz, [CORRECT])

    for path in (
        f"/staff/quizzes/{quiz.id}",
        f"/staff/quizzes/{quiz.id}/questions",
        f"/staff/quizzes/{quiz.id}/results",
        f"/admin/quizzes/{quiz.id}/results/export",
    ):
        response = await client.get(f"{API}{path}", headers=student.headers)
        assert response.status_code == 403, path
        assert response.json()["error"]["code"] == "forbidden"
        assert "correct_index" not in response.text
        assert SECRET_EXPLANATION not in response.text
        assert student.email not in response.text

    for method, path in (
        ("POST", f"/staff/quizzes/{quiz.id}/rescore"),
        ("DELETE", f"/admin/quizzes/{quiz.id}"),
        ("PATCH", f"/admin/quizzes/{quiz.id}"),
        ("POST", f"/staff/quizzes/{quiz.id}/questions/bulk"),
    ):
        response = await client.request(
            method,
            f"{API}{path}",
            json={"is_published": False, "text": PASTE, "replace": True},
            headers=student.headers,
        )
        assert response.status_code == 403, path
    assert (
        await world.db.fetchval(
            "select count(*) from app.quiz_questions where quiz_id = $1", quiz.id
        )
        == 3
    )


async def test_trainer_manages_questions_and_reads_results_but_not_the_quiz_itself(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    trainer = await world.user("trainer")
    quiz = await make_quiz(world, published=False, questions=1)
    course_id = await world.course_id("spoken-english")

    # Allowed: read, add, edit, paste, results, rescore.
    assert (
        await client.get(f"{API}/staff/quizzes/{quiz.id}", headers=trainer.headers)
    ).status_code == 200
    added = await client.post(
        f"{API}/staff/quizzes/{quiz.id}/questions",
        json={"prompt": "New?", "options": ["a", "b"], "correct_index": 0},
        headers=trainer.headers,
    )
    assert added.status_code == 201, added.text
    pasted = await client.post(
        f"{API}/staff/quizzes/{quiz.id}/questions/bulk",
        json={"text": PASTE},
        headers=trainer.headers,
    )
    assert pasted.status_code == 200, pasted.text
    assert (
        await client.get(f"{API}/staff/quizzes/{quiz.id}/results", headers=trainer.headers)
    ).status_code == 200
    assert (
        await client.post(f"{API}/staff/quizzes/{quiz.id}/rescore", headers=trainer.headers)
    ).status_code == 200
    assert "quiz.question_added" in await audit_actions(admin_db, trainer, quiz.id)

    # Not allowed: create, edit, publish, delete, export, reset attempts.
    refused = [
        await client.post(
            f"{API}/admin/quizzes", json=quiz_body(course_id), headers=trainer.headers
        ),
        await client.patch(
            f"{API}/admin/quizzes/{quiz.id}", json={"is_published": True}, headers=trainer.headers
        ),
        await client.delete(f"{API}/admin/quizzes/{quiz.id}", headers=trainer.headers),
        await client.get(f"{API}/admin/quizzes/{quiz.id}/results/export", headers=trainer.headers),
        await client.delete(
            f"{API}/admin/quizzes/{quiz.id}/attempts/{uuid.uuid4()}", headers=trainer.headers
        ),
        await client.delete(
            f"{API}/admin/quizzes/{quiz.id}/preview-attempts", headers=trainer.headers
        ),
    ]
    assert [r.status_code for r in refused] == [403] * 6
    assert (
        await admin_db.fetchval("select is_published from app.quizzes where id = $1", quiz.id)
        is False
    )


# --- Create, edit, publish, delete -------------------------------------------


async def test_admin_creates_fills_and_publishes_a_quiz(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    course_id = await world.course_id("communication")

    created = await client.post(
        f"{API}/admin/quizzes", json=quiz_body(course_id, level=None), headers=admin.headers
    )
    assert created.status_code == 201, created.text
    quiz = created.json()
    quiz_id = quiz["id"]
    assert quiz["state"] == "draft" and quiz["is_published"] is False
    assert quiz["level"] is None
    assert quiz["course_title"] == "Communication"
    assert (quiz["question_count"], quiz["attempt_count"], quiz["submitted_count"]) == (0, 0, 0)

    # An empty quiz cannot be published.
    empty = await client.patch(
        f"{API}/admin/quizzes/{quiz_id}", json={"is_published": True}, headers=admin.headers
    )
    assert empty.status_code == 409
    assert empty.json()["error"]["code"] == "quiz_has_no_questions"

    question = await client.post(
        f"{API}/staff/quizzes/{quiz_id}/questions",
        json={
            "prompt": "Pick one.",
            "options": ["a", "b", "c"],
            "correct_index": 2,
            "explanation": "Because c.",
        },
        headers=admin.headers,
    )
    assert question.status_code == 201, question.text
    assert question.json()["position"] == 1
    assert question.json()["correct_index"] == 2

    published = await client.patch(
        f"{API}/admin/quizzes/{quiz_id}",
        json={"is_published": True, "level": "advanced", "title": "Renamed"},
        headers=admin.headers,
    )
    assert published.status_code == 200, published.text
    body = published.json()
    assert (body["state"], body["level"], body["title"]) == ("scheduled", "advanced", "Renamed")
    assert body["question_count"] == 1

    listed = await client.get(
        f"{API}/staff/quizzes",
        params={"course_id": str(course_id), "state": "scheduled", "q": "renam", "limit": 100},
        headers=admin.headers,
    )
    assert listed.status_code == 200
    assert quiz_id in [q["id"] for q in listed.json()["items"]]
    assert listed.json()["page"]["total"] >= 1

    assert await audit_actions(admin_db, admin, quiz_id) == [
        "quiz.created",
        "quiz.question_added",
        "quiz.published",
    ]


async def test_quiz_dates_and_fields_are_validated(client: httpx.AsyncClient, world: World) -> None:
    admin = await world.user("admin")
    course_id = await world.course_id("spoken-english")
    now = datetime.now(UTC)

    bad_bodies = [
        quiz_body(
            course_id, ends_at=(now + timedelta(minutes=30)).isoformat()
        ),  # closes before it opens
        quiz_body(course_id, ends_at=quiz_body(course_id)["starts_at"]),
        quiz_body(course_id, starts_at="2027-01-01T10:00:00"),  # no time zone
        quiz_body(course_id, duration_minutes=0),
        quiz_body(course_id, duration_minutes=181),
        quiz_body(course_id, title=""),
        quiz_body(course_id, level="expert"),
        quiz_body(course_id, is_published=True),  # a new quiz is always a draft
        quiz_body(course_id, created_by=str(admin.id)),
    ]
    for body in bad_bodies:
        response = await client.post(f"{API}/admin/quizzes", json=body, headers=admin.headers)
        assert response.status_code == 422, body

    unknown = await client.post(
        f"{API}/admin/quizzes", json=quiz_body(uuid.uuid4()), headers=admin.headers
    )
    assert unknown.status_code == 400
    assert unknown.json()["error"]["code"] == "unknown_course"

    quiz = await make_quiz(world)  # opened 5 minutes ago, closes in 55
    for body in (
        {"ends_at": (now - timedelta(hours=1)).isoformat()},  # before the stored opening time
        {"starts_at": (now + timedelta(days=2)).isoformat()},  # after the stored closing time
        {"title": None},
        {"is_published": None},
        {},
        {"score": 1},
    ):
        response = await client.patch(
            f"{API}/admin/quizzes/{quiz.id}", json=body, headers=admin.headers
        )
        assert response.status_code == 422, body

    missing = await client.patch(
        f"{API}/admin/quizzes/{uuid.uuid4()}", json={"title": "x"}, headers=admin.headers
    )
    assert missing.status_code == 404


async def test_deleting_a_quiz_with_student_attempts_needs_confirmation(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    student = await ready_student(world, client)
    quiz = await make_quiz(world)
    await take(client, student, quiz, [CORRECT])

    refused = await client.delete(f"{API}/admin/quizzes/{quiz.id}", headers=admin.headers)
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "quiz_has_attempts"
    assert await attempt_count(world, quiz) == 1

    forced = await client.delete(
        f"{API}/admin/quizzes/{quiz.id}", params={"force": "true"}, headers=admin.headers
    )
    assert forced.status_code == 204
    assert await admin_db.fetchval("select count(*) from app.quizzes where id = $1", quiz.id) == 0
    assert await attempt_count(world, quiz) == 0
    assert (await audit_actions(admin_db, admin, quiz.id))[-1] == "quiz.deleted"

    # A quiz nobody attempted goes without confirmation.
    untouched = await make_quiz(world)
    assert (
        await client.delete(f"{API}/admin/quizzes/{untouched.id}", headers=admin.headers)
    ).status_code == 204


# --- Questions ----------------------------------------------------------------


async def test_edit_reorder_and_delete_questions(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    quiz = await make_quiz(world, published=False)
    base = f"{API}/staff/quizzes/{quiz.id}/questions"

    listed = (await client.get(base, headers=admin.headers)).json()
    assert [q["position"] for q in listed] == [1, 2, 3]
    assert all(q["correct_index"] == CORRECT for q in listed)

    # Fewer options and a new key in one edit; then more options and a key past the old end.
    shrunk = await client.put(
        f"{base}/{quiz.questions[0]}",
        json={"prompt": "Edited", "options": ["x", "y"], "correct_index": 0},
        headers=admin.headers,
    )
    assert shrunk.status_code == 200, shrunk.text
    assert (shrunk.json()["options"], shrunk.json()["correct_index"]) == (["x", "y"], 0)
    assert shrunk.json()["explanation"] is None
    grown = await client.put(
        f"{base}/{quiz.questions[0]}",
        json={"prompt": "Edited", "options": ["a", "b", "c", "d", "e"], "correct_index": 4},
        headers=admin.headers,
    )
    assert grown.status_code == 200, grown.text
    assert grown.json()["correct_index"] == 4

    for bad in (
        {"prompt": "x", "options": ["only"], "correct_index": 0},
        {"prompt": "x", "options": ["a", "b"], "correct_index": 2},
        {"prompt": "x", "options": ["a", ""], "correct_index": 0},
        {"prompt": "x", "options": list("abcdefg"), "correct_index": 0},
        {"prompt": "", "options": ["a", "b"], "correct_index": 0},
        {"prompt": "x", "options": ["a", "b"], "correct_index": 0, "position": 9},
    ):
        response = await client.put(f"{base}/{quiz.questions[1]}", json=bad, headers=admin.headers)
        assert response.status_code == 422, bad

    # A question of another quiz cannot be edited through this one.
    other = await make_quiz(world)
    foreign = await client.put(
        f"{base}/{other.questions[0]}",
        json={"prompt": "x", "options": ["a", "b"], "correct_index": 0},
        headers=admin.headers,
    )
    assert foreign.status_code == 404

    new_order = [str(quiz.questions[2]), str(quiz.questions[0]), str(quiz.questions[1])]
    reordered = await client.post(
        f"{base}/reorder", json={"question_ids": new_order}, headers=admin.headers
    )
    assert reordered.status_code == 200, reordered.text
    assert [q["id"] for q in reordered.json()] == new_order
    assert [q["position"] for q in reordered.json()] == [1, 2, 3]

    for bad_order in (
        new_order[:2],
        [*new_order, str(other.questions[0])],
        [new_order[0], new_order[0], new_order[1]],
    ):
        response = await client.post(
            f"{base}/reorder", json={"question_ids": bad_order}, headers=admin.headers
        )
        assert response.status_code == 422

    deleted = await client.delete(f"{base}/{quiz.questions[0]}", headers=admin.headers)
    assert deleted.status_code == 204
    after = (await client.get(base, headers=admin.headers)).json()
    assert [q["id"] for q in after] == [str(quiz.questions[2]), str(quiz.questions[1])]
    assert [q["position"] for q in after] == [1, 2]

    assert set(await audit_actions(admin_db, admin, quiz.id)) == {
        "quiz.question_updated",
        "quiz.questions_reordered",
        "quiz.question_deleted",
    }


async def test_questions_of_an_attempted_quiz_cannot_be_deleted_or_replaced(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    student = await ready_student(world, client)
    quiz = await make_quiz(world)
    await start(client, student, quiz)
    base = f"{API}/staff/quizzes/{quiz.id}/questions"

    deleted = await client.delete(f"{base}/{quiz.questions[0]}", headers=admin.headers)
    assert deleted.status_code == 409
    assert deleted.json()["error"]["code"] == "quiz_has_attempts"

    replaced = await client.post(
        f"{base}/bulk", json={"text": PASTE, "replace": True}, headers=admin.headers
    )
    assert replaced.status_code == 409
    assert replaced.json()["error"]["code"] == "quiz_has_attempts"
    assert len((await client.get(base, headers=admin.headers)).json()) == 3


# --- Bulk paste ---------------------------------------------------------------


async def test_bulk_paste_preview_saves_nothing_and_save_is_all_or_nothing(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    quiz = await make_quiz(world, published=False, questions=1)
    url = f"{API}/staff/quizzes/{quiz.id}/questions/bulk"

    async def stored() -> int:
        count: int = await admin_db.fetchval(
            "select count(*) from app.quiz_questions where quiz_id = $1", quiz.id
        )
        return count

    # Preview of a good paste.
    preview = await client.post(url, json={"text": PASTE, "dry_run": True}, headers=admin.headers)
    assert preview.status_code == 200, preview.text
    body = preview.json()
    assert (body["dry_run"], body["valid"], body["saved"]) == (True, True, 0)
    assert [q["correct_index"] for q in body["questions"]] == [1, 1]
    assert body["questions"][1]["explanation"] == "A table is a thing."
    assert body["errors"] == []
    assert await stored() == 1

    # Preview of a paste with one bad block: the good ones and the problem.
    bad_preview = await client.post(
        url, json={"text": BAD_PASTE, "dry_run": True}, headers=admin.headers
    )
    assert bad_preview.status_code == 200
    body = bad_preview.json()
    assert body["valid"] is False and body["saved"] == 0
    assert [q["number"] for q in body["questions"]] == [1, 3]
    assert body["errors"] == [
        {"question": 2, "line": 9, "message": "answer 'D' is not one of the options (A to B)"}
    ]
    assert await stored() == 1

    # Saving the bad paste writes nothing, not even the two good questions.
    refused = await client.post(url, json={"text": BAD_PASTE}, headers=admin.headers)
    assert refused.status_code == 422
    error = refused.json()["error"]
    assert error["code"] == "quiz_paste_invalid"
    assert error["details"] == [
        {
            "field": "questions.2",
            "message": "Line 9: answer 'D' is not one of the options (A to B)",
        }
    ]
    assert await stored() == 1

    # Saving the good paste appends after the existing question.
    saved = await client.post(url, json={"text": PASTE}, headers=admin.headers)
    assert saved.status_code == 200, saved.text
    assert saved.json()["saved"] == 2
    questions = (
        await client.get(f"{API}/staff/quizzes/{quiz.id}/questions", headers=admin.headers)
    ).json()
    assert [q["position"] for q in questions] == [1, 2, 3]
    assert questions[1]["prompt"] == "Pick the correct sentence."
    assert questions[2]["explanation"] == "A table is a thing."

    # Replace: the old questions go, the pasted ones stay.
    replaced = await client.post(url, json={"text": PASTE, "replace": True}, headers=admin.headers)
    assert replaced.status_code == 200
    assert await stored() == 2

    for bad in ({"text": ""}, {"text": "   "}, {}, {"text": PASTE, "save": True}):
        assert (await client.post(url, json=bad, headers=admin.headers)).status_code == 422
    assert (
        await client.post(url, json={"text": "hello"}, headers=admin.headers)
    ).status_code == 422
    assert await stored() == 2

    missing = await client.post(
        f"{API}/staff/quizzes/{uuid.uuid4()}/questions/bulk",
        json={"text": PASTE},
        headers=admin.headers,
    )
    assert missing.status_code == 404
    assert (await audit_actions(admin_db, admin, quiz.id)) == [
        "quiz.questions_pasted",
        "quiz.questions_pasted",
    ]


# --- Results, CSV, rescore ----------------------------------------------------


async def test_results_are_ranked_and_the_csv_cannot_run_formulas(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    quiz = await make_quiz(world, title="Tenses: Week 3 / final!")
    top = await ready_student(world, client, full_name='Asha, the "Best"')
    evil = await ready_student(world, client, full_name='=HYPERLINK("http://evil.test","x")')
    running = await ready_student(world, client, full_name="@SUM(A1:A9)")
    await admin_db.execute("update app.profiles set phone = '+919876543210' where id = $1", top.id)
    await take(client, top, quiz, [CORRECT, CORRECT, CORRECT])
    await take(client, evil, quiz, [CORRECT, 0, 0])
    await start(client, running, quiz)
    await start(client, admin, quiz)  # a staff preview: never part of the results

    results = await client.get(f"{API}/staff/quizzes/{quiz.id}/results", headers=admin.headers)
    assert results.status_code == 200, results.text
    body = results.json()
    assert body["page"]["total"] == 3
    assert [(r["rank"], r["score"]) for r in body["items"]] == [(1, 3), (2, 1), (None, None)]
    assert body["items"][0]["email"] == top.email
    assert admin.email not in results.text

    page = await client.get(
        f"{API}/staff/quizzes/{quiz.id}/results",
        params={"limit": 1, "offset": 1},
        headers=admin.headers,
    )
    assert [r["user_id"] for r in page.json()["items"]] == [str(evil.id)]
    assert page.json()["page"] == {"total": 3, "limit": 1, "offset": 1}

    detail = (await client.get(f"{API}/staff/quizzes/{quiz.id}", headers=admin.headers)).json()
    assert (detail["attempt_count"], detail["submitted_count"], detail["preview_count"]) == (
        3,
        2,
        1,
    )

    export = await client.get(
        f"{API}/admin/quizzes/{quiz.id}/results/export", headers=admin.headers
    )
    assert export.status_code == 200, export.text
    assert export.headers["content-type"] == "text/csv; charset=utf-8"
    assert (
        export.headers["content-disposition"]
        == 'attachment; filename="quiz-results-tenses-week-3-final.csv"'
    )
    text = export.content.decode("utf-8-sig")
    rows = list(csv.reader(io.StringIO(text)))
    assert rows[0][:6] == ["Rank", "Name", "Email", "Phone", "Score", "Total"]
    # Times are Indian time, and the heading says so.
    assert rows[0][7:9] == ["Started (IST)", "Submitted (IST)"]
    ist = timezone(timedelta(hours=5, minutes=30))
    started = datetime.strptime(rows[1][7], "%Y-%m-%d %H:%M:%S").replace(tzinfo=ist)
    assert abs(datetime.now(UTC) - started) < timedelta(minutes=10)
    assert rows[3][8] == ""  # still running: not submitted
    assert len(rows) == 4
    assert rows[1][:6] == ["1", 'Asha, the "Best"', top.email, "'+919876543210", "3", "3"]
    assert rows[2][1] == '\'=HYPERLINK("http://evil.test","x")'
    assert rows[3][1] == "'@SUM(A1:A9)"
    # No cell anywhere starts with a character a spreadsheet treats as a formula.
    for row in rows:
        for cell in row:
            assert not cell.startswith(("=", "+", "-", "@", "\t", "\r")), cell

    assert "quiz.results_exported" in await audit_actions(admin_db, admin, quiz.id)

    missing = await client.get(
        f"{API}/admin/quizzes/{uuid.uuid4()}/results/export", headers=admin.headers
    )
    assert missing.status_code == 404


async def test_rescore_changes_scores_after_a_key_is_corrected(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    student = await ready_student(world, client)
    quiz = await make_quiz(world)
    result = await take(client, student, quiz, [0, CORRECT, CORRECT])
    assert result["score"] == 2

    # The key of question 1 was wrong: option 0 is the right answer.
    fixed = await client.put(
        f"{API}/staff/quizzes/{quiz.id}/questions/{quiz.questions[0]}",
        json={
            "prompt": "Question 1: pick the correct sentence.",
            "options": ["She go.", "She goes.", "She going.", "She gone."],
            "correct_index": 0,
        },
        headers=admin.headers,
    )
    assert fixed.status_code == 200, fixed.text

    async def score() -> int:
        value: int = await admin_db.fetchval(
            "select score from app.quiz_attempts where id = $1::uuid", result["attempt_id"]
        )
        return value

    assert await score() == 2  # editing a key does not touch results by itself

    rescored = await client.post(f"{API}/staff/quizzes/{quiz.id}/rescore", headers=admin.headers)
    assert rescored.status_code == 200
    assert rescored.json() == {"rescored": 1}
    assert await score() == 3

    results = await client.get(f"{API}/staff/quizzes/{quiz.id}/results", headers=admin.headers)
    assert results.json()["items"][0]["score"] == 3
    assert (await audit_actions(admin_db, admin, quiz.id))[-1] == "quiz.rescored"

    missing = await client.post(
        f"{API}/staff/quizzes/{uuid.uuid4()}/rescore", headers=admin.headers
    )
    assert missing.status_code == 404


async def test_admin_resets_an_attempt_and_clears_previews(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    trainer = await world.user("trainer")
    student = await ready_student(world, client)
    quiz = await make_quiz(world)
    result = await take(client, student, quiz, [CORRECT])
    await start(client, trainer, quiz)

    # Through another quiz's URL the attempt is not found.
    other = await make_quiz(world)
    wrong = await client.delete(
        f"{API}/admin/quizzes/{other.id}/attempts/{result['attempt_id']}", headers=admin.headers
    )
    assert wrong.status_code == 404

    reset = await client.delete(
        f"{API}/admin/quizzes/{quiz.id}/attempts/{result['attempt_id']}", headers=admin.headers
    )
    assert reset.status_code == 204
    assert await attempt_count(world, quiz, student) == 0
    again = await start(client, student, quiz)
    assert again.json()["is_new"] is True

    cleared = await client.delete(
        f"{API}/admin/quizzes/{quiz.id}/preview-attempts", headers=admin.headers
    )
    assert cleared.status_code == 200
    assert cleared.json() == {"removed": 1}
    assert await attempt_count(world, quiz, trainer) == 0
    assert await attempt_count(world, quiz, student) == 1
    assert await audit_actions(admin_db, admin, quiz.id) == [
        "quiz.attempt_reset",
        "quiz.previews_cleared",
    ]


async def test_staff_can_preview_a_draft_and_review_any_attempt_with_the_key(
    client: httpx.AsyncClient, world: World
) -> None:
    trainer = await world.user("trainer")
    student = await ready_student(world, client)
    draft = await make_quiz(world, published=False)
    quiz = await make_quiz(world)
    result = await take(client, student, quiz, [CORRECT])

    preview = await start(client, trainer, draft)
    assert preview.status_code == 200
    assert len(preview.json()["questions"]) == 3
    assert "correct_index" not in preview.text  # the taking screen never carries keys

    review = await client.get(
        f"{API}/quizzes/attempts/{result['attempt_id']}/review", headers=trainer.headers
    )
    assert review.status_code == 200
    assert review.json()["key_available"] is True
    assert [i["correct_index"] for i in review.json()["items"]] == [CORRECT] * 3
