"""Importing the research: the admin route, the command line, and the six real files."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import asyncpg
import httpx
import pytest

from scripts import import_question_bank as cli
from tests.conftest import Database, World
from tests.helpers_counselling import student_on_device
from tests.helpers_people import audit_actions
from tests.helpers_question_bank import (
    ADMIN,
    BANK,
    COMPANIES,
    STAFF,
    bank,  # noqa: F401 - fixture
    content_files,
    content_paths,
    do_import,
    import_real,
    import_small,
    review,
    small_bank,
    small_ids,
    staff_all,
    student_questions,
    tag,
)

pytestmark = pytest.mark.usefixtures("bank")

ZERO = {"inserted": 0, "updated": 0, "unchanged": 0, "protected": 0, "skipped": 0}


async def table_counts(admin_db: asyncpg.Pool[Any]) -> tuple[int, int, int]:
    row = await admin_db.fetchrow(
        "select (select count(*) from app.companies) as c, "
        "(select count(*) from app.company_rounds) as r, (select count(*) from app.questions) as q"
    )
    assert row is not None
    return row["c"], row["r"], row["q"]


async def test_the_six_real_files_import_as_drafts_with_nothing_skipped(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")

    # A dry run reports exactly what would happen and writes nothing.
    dry = await do_import(client, admin, content_files(), dry_run=True)
    assert dry.status_code == 200, dry.text
    report = dry.json()
    assert report["dry_run"] is True and report["clean"] is True
    assert report["companies"] == {**ZERO, "inserted": 6}
    assert report["rounds"] == {**ZERO, "inserted": 20}
    assert report["questions"] == {**ZERO, "inserted": 199, "round_not_found": 0}
    assert report["refused"] == [] and report["problems"] == []
    assert await table_counts(admin_db) == (0, 0, 0)
    assert "question_bank.imported" not in await audit_actions(world, admin)

    done = await import_real(client, admin)
    assert done["dry_run"] is False and done["clean"] is True
    assert {k: done[k] for k in ("companies", "rounds", "questions")} == {
        k: report[k] for k in ("companies", "rounds", "questions")
    }
    assert {f["name"]: (f["companies"], f["rounds"], f["questions"]) for f in done["files"]} == {
        "accenture.json": (1, 4, 34),
        "capgemini.json": (1, 4, 24),
        "cognizant.json": (1, 3, 31),
        "infosys.json": (1, 3, 35),
        "tcs.json": (1, 3, 39),
        "wipro.json": (1, 3, 36),
    }
    assert await table_counts(admin_db) == (6, 20, 199)

    # Every row is a draft, traced to an https source, created by the admin.
    for table in ("companies", "company_rounds", "questions"):
        rows = await admin_db.fetch(
            f"select distinct status::text, created_by, reviewed_by, edited_at, "
            f"source_url ~ '^https://' as https from app.{table}"
        )
        assert [tuple(r.values()) for r in rows] == [("draft", admin.id, None, None, True)], table
    assert await admin_db.fetchval("select count(*) from app.questions where round_id is null") == 0
    in_files = sum(q["verified"] for f in content_files() for q in f["content"]["questions"])
    assert await admin_db.fetchval("select count(*) from app.questions where verified") == in_files

    # The audit entry holds counts, never content.
    entry = await admin_db.fetchrow(
        "select details from app.audit_log where actor_id = $1 "
        "and action = 'question_bank.imported'",
        admin.id,
    )
    assert entry is not None
    details = json.loads(entry["details"])
    assert details["questions"]["inserted"] == 199 and details["files"] == 6
    assert "TCS" not in entry["details"] and "prompt" not in entry["details"]

    # The same files again: nothing changes.
    again = await import_real(client, admin)
    assert again["companies"] == {**ZERO, "unchanged": 6}
    assert again["rounds"] == {**ZERO, "unchanged": 20}
    assert again["questions"] == {**ZERO, "unchanged": 199, "round_not_found": 0}
    assert await table_counts(admin_db) == (6, 20, 199)


async def test_after_the_real_import_students_see_nothing_until_a_trainer_approves(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    trainer = await world.user("trainer")
    student = await student_on_device(world, fee=0)
    await import_real(client, admin)

    async def student_view() -> dict[str, Any]:
        companies = await client.get(COMPANIES, headers=student.headers)
        filters = await client.get(f"{BANK}/filters", headers=student.headers)
        summary = await client.get(f"{BANK}/summary", headers=student.headers)
        assert companies.status_code == filters.status_code == summary.status_code == 200
        return {
            "companies": companies.json()["items"],
            "questions": await student_questions(client, student),
            "filters": filters.json(),
            "summary": summary.json(),
        }

    def assert_empty(view: dict[str, Any]) -> None:
        assert view["companies"] == []
        assert view["questions"] == []
        filters = view["filters"]
        assert (filters["total"], filters["general_count"]) == (0, 0)
        assert filters["companies"] == filters["topics"] == []
        assert filters["kinds"] == filters["difficulties"] == []
        summary = view["summary"]
        assert (summary["total"], summary["companies"]) == (0, [])
        assert (summary["revealed"], summary["known"], summary["bookmarked"]) == (0, 0, 0)

    # 199 drafts in the bank, and the student sees zero of everything.
    assert_empty(await student_view())
    for slug in ("tcs", "infosys", "wipro", "accenture", "cognizant", "capgemini"):
        assert (await client.get(f"{COMPANIES}/{slug}", headers=student.headers)).status_code == 404
        assert await student_questions(client, student, company=slug) == []

    tcs = await admin_db.fetchval("select id from app.companies where slug = 'tcs'")
    tcs_questions = await staff_all(client, trainer, "questions", company_id=str(tcs))
    assert len(tcs_questions) == 39
    chosen = [q for q in tcs_questions if q["kind"] == "aptitude"][:5]
    chosen_ids = {q["id"] for q in chosen}

    # Approving questions of a company that is still a draft shows nothing.
    approved = await review(client, trainer, "questions", sorted(chosen_ids))
    assert approved.status_code == 200, approved.text
    assert approved.json() == {"status": "approved", "updated": 5, "hidden_by_company": 5}
    assert_empty(await student_view())
    for question_id in chosen_ids:
        reveal = await client.post(
            f"{BANK}/questions/{question_id}/reveal", headers=student.headers
        )
        assert reveal.status_code == 404

    # The company and two of its rounds are approved: exactly those appear.
    rounds = await staff_all(client, trainer, "rounds", company_id=str(tcs))
    assert (await review(client, trainer, "companies", [tcs])).json()["updated"] == 1
    assert (await review(client, trainer, "rounds", [r["id"] for r in rounds[:2]])).json() == {
        "status": "approved",
        "updated": 2,
        "hidden_by_company": 0,
    }

    view = await student_view()
    assert [(c["slug"], c["round_count"], c["question_count"]) for c in view["companies"]] == [
        ("tcs", 2, 5)
    ]
    assert {q["id"] for q in view["questions"]} == chosen_ids
    assert {q["company_slug"] for q in view["questions"]} == {"tcs"}
    filters = view["filters"]
    assert (filters["total"], filters["general_count"]) == (5, 0)
    assert [(c["slug"], c["question_count"]) for c in filters["companies"]] == [("tcs", 5)]
    assert {t["topic"] for t in filters["topics"]} == {q["topic"] for q in chosen}
    assert sum(t["question_count"] for t in filters["topics"]) == 5
    assert filters["kinds"] == [{"kind": "aptitude", "question_count": 5}]
    assert {d["difficulty"] for d in filters["difficulties"]} == {q["difficulty"] for q in chosen}
    # A topic that exists only on drafts is not offered.
    draft_topics = {q["topic"] for q in tcs_questions if q["id"] not in chosen_ids}
    assert draft_topics - {q["topic"] for q in chosen}
    assert not (draft_topics - {q["topic"] for q in chosen}) & {
        t["topic"] for t in filters["topics"]
    }
    summary = view["summary"]
    assert summary["total"] == 5
    assert summary["companies"] == [
        {"slug": "tcs", "name": "Tata Consultancy Services (TCS)", "question_count": 5}
    ]

    detail = await client.get(f"{COMPANIES}/tcs", headers=student.headers)
    assert detail.status_code == 200, detail.text
    assert [r["id"] for r in detail.json()["rounds"]] == [r["id"] for r in rounds[:2]]
    assert detail.json()["question_count"] == 5
    assert len(detail.json()["tips"]) == 6
    # The other five companies are still drafts.
    assert (await client.get(f"{COMPANIES}/wipro", headers=student.headers)).status_code == 404

    # A draft of the approved company is still a 404, like an id that never existed.
    draft_id = next(q["id"] for q in tcs_questions if q["id"] not in chosen_ids)
    for response in (
        await client.post(f"{BANK}/questions/{draft_id}/reveal", headers=student.headers),
        await client.put(
            f"{BANK}/questions/{draft_id}/progress", json={"known": True}, headers=student.headers
        ),
    ):
        assert response.status_code == 404
        assert response.json()["error"]["message"] == "Not found."


async def test_every_approved_question_appears_exactly_once_while_paging(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    student = await student_on_device(world, fee=0)
    await import_real(client, admin)
    companies = await admin_db.fetch("select id from app.companies where slug <> 'wipro'")
    await review(client, admin, "companies", [c["id"] for c in companies])
    questions = await staff_all(client, admin, "questions")
    assert len(questions) == 199
    wanted = [q["id"] for q in questions if q["kind"] != "hr"]
    for start in range(0, len(wanted), 200):
        assert (await review(client, admin, "questions", wanted[start : start + 200])).json()[
            "updated"
        ] == len(wanted[start : start + 200])
    # Approved questions of the one company that is not approved stay out.
    expected = {q["id"] for q in questions if q["kind"] != "hr" and q["company_slug"] != "wipro"}
    assert 100 < len(expected) < len(wanted)

    for limit in (1, 7, 50):
        if limit == 1:
            listed = await student_questions(client, student, limit=1, company="tcs")
            want = {
                q["id"] for q in questions if q["id"] in expected and q["company_slug"] == "tcs"
            }
        else:
            listed = await student_questions(client, student, limit=limit)
            want = expected
        ids = [q["id"] for q in listed]
        assert len(ids) == len(set(ids)), "a question was listed twice"
        assert set(ids) == want
        assert ids == sorted(ids)

    # A page that ends exactly at the last question says so: no empty page follows.
    capgemini = await student_questions(client, student, company="capgemini")
    exact = await client.get(
        f"{BANK}/questions",
        params={"company": "capgemini", "limit": len(capgemini)},
        headers=student.headers,
    )
    assert len(exact.json()["items"]) == len(capgemini) and exact.json()["next_after"] is None
    for bad in (
        {"limit": 0},
        {"limit": 51},
        {"after": "x"},
        {"kind": "official"},
        {"company": "A B"},
    ):
        assert (
            await client.get(f"{BANK}/questions", params=bad, headers=student.headers)
        ).status_code == 422, bad


async def test_import_is_admin_only_and_checks_what_it_is_given(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    files = [{"name": "acme.json", "content": small_bank(tag())}]
    for role in ("user", "student", "trainer"):
        actor = await world.user(role)
        for dry_run in (True, False):
            response = await do_import(client, actor, files, dry_run=dry_run)
            assert response.status_code == 403, role
    assert await table_counts(admin_db) == (0, 0, 0)

    for body in (
        {},
        {"files": []},
        {"files": files, "dry_run": "maybe"},
        {"files": files, "status": "approved"},
        {"files": [{"name": "a.json"}]},
        {"files": [{"name": "a.json", "content": []}]},
        {"files": [{"name": "", "content": {}}]},
        {"files": [{"name": "a.json", "content": {"questions": [{"prompt": "a\x00b"}]}}]},
    ):
        response = await client.post(f"{ADMIN}/import", json=body, headers=admin.headers)
        assert response.status_code == 422, body
    too_big = {"files": [{"name": "a.json", "content": {"pad": "x" * 1_100_000}}]}
    assert (
        await client.post(f"{ADMIN}/import", json=too_big, headers=admin.headers)
    ).status_code == 413
    assert await table_counts(admin_db) == (0, 0, 0)


async def test_rows_without_a_traceable_source_are_refused_and_the_rest_loads(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    marker = tag()
    document = small_bank(marker)
    document["questions"][0]["source_url"] = "http://forum.example.com/not-https"
    document["questions"][1]["source_url"] = None
    document["questions"][2]["status"] = "approved"
    document["questions"].append(
        {**document["questions"][3], "company_slug": "no-such-company", "prompt": "Orphan?"}
    )

    response = await do_import(client, admin, [{"name": "acme.json", "content": document}])

    assert response.status_code == 200, response.text
    report = response.json()
    assert report["clean"] is False
    assert [(r["file"], r["type"], r["index"]) for r in report["refused"]] == [
        ("acme.json", "question", 1),
        ("acme.json", "question", 2),
        ("acme.json", "question", 3),
    ]
    assert report["refused"][0]["reason"].startswith("source_url must be a link that starts with")
    assert report["refused"][1]["reason"].startswith("source_url is required")
    assert report["refused"][2]["reason"] == "unknown field: status"
    # The database's own check catches what only it can know.
    assert report["questions"] == {**ZERO, "inserted": 1, "skipped": 1, "round_not_found": 0}
    assert [p["reason"] for p in report["problems"]] == ["unknown company no-such-company"]
    rows = await admin_db.fetch("select prompt, status::text from app.questions")
    assert [tuple(r.values()) for r in rows] == [
        (f"Divide 400 in the ratio 1:3. ({marker})", "draft")
    ]


async def test_reimport_never_overwrites_an_edit_or_resurrects_a_rejection(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    trainer = await world.user("trainer")
    student = await student_on_device(world, fee=0)
    marker = tag()
    await import_small(client, admin, marker)
    ids = await small_ids(admin_db, marker)
    percent, work, hr, general = ids["questions"]

    edited = await client.patch(
        f"{STAFF}/questions/{percent}",
        json={"model_answer": "Forty, as worked below."},
        headers=trainer.headers,
    )
    assert edited.status_code == 200, edited.text
    assert (edited.json()["edited"], edited.json()["status"]) == (True, "draft")
    assert edited.json()["edited_by_name"] == "Test Person"
    rejected = await review(client, trainer, "questions", [work], "rejected", note="Cannot verify")
    assert rejected.status_code == 200
    await review(client, trainer, "companies", [ids["company"]])
    await review(client, trainer, "questions", [hr])

    # The file changes every row, and one rejected question comes back reworded in spacing.
    document = small_bank(marker)
    document["company"]["about"] = "Rewritten by the importer."
    for question in document["questions"]:
        question["answer"] = "Rewritten by the importer."
    document["questions"][1]["prompt"] = "  " + document["questions"][1]["prompt"].upper()
    again = await do_import(client, admin, [{"name": "acme.json", "content": document}])

    assert again.status_code == 200, again.text
    report = again.json()
    assert report["companies"] == {**ZERO, "protected": 1}
    # percent (edited), work (rejected), hr (approved) are protected; the untouched draft follows.
    assert report["questions"] == {**ZERO, "protected": 3, "updated": 1, "round_not_found": 0}
    rows = {
        str(r["id"]): (r["status"], r["model_answer"])
        for r in await admin_db.fetch("select id, status::text, model_answer from app.questions")
    }
    assert rows[percent] == ("draft", "Forty, as worked below.")
    assert rows[work] == ("rejected", "40")
    assert rows[hr][0] == "approved" and "Rewritten" not in rows[hr][1]
    assert rows[general] == ("draft", "Rewritten by the importer.")
    assert len(rows) == 4
    assert await admin_db.fetchval("select about from app.companies") == "A services company."
    # The rejected question is still invisible.
    assert {q["id"] for q in await student_questions(client, student)} == {hr}


# --- The command line -------------------------------------------------------------


async def test_command_line_checks_the_real_files_before_any_database(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    assert cli.find_files([]) == content_paths()
    assert cli.find_files(["content/question-bank/tcs.json"]) == [
        p for p in content_paths() if p.name == "tcs.json"
    ]
    checked, found = cli.read_files(content_paths())
    assert checked.problems == []
    assert sorted(found) == [
        ("accenture.json", 1, 4, 34),
        ("capgemini.json", 1, 4, 24),
        ("cognizant.json", 1, 3, 31),
        ("infosys.json", 1, 3, 35),
        ("tcs.json", 1, 3, 39),
        ("wipro.json", 1, 3, 36),
    ]

    bad = small_bank(tag())
    bad["questions"][0]["source_url"] = "http://example.com/not-https"
    bad_file = tmp_path / "bad.json"
    bad_file.write_text(json.dumps(bad))
    broken = tmp_path / "broken.json"
    broken.write_text("{not json")

    # A refused row stops the run before the environment or a database is touched.
    def must_not_run(*_: Any, **__: Any) -> None:
        raise AssertionError("the script went on after a refused row")

    monkeypatch.setattr(cli, "load_env_file", must_not_run)
    monkeypatch.setattr(cli.asyncpg, "connect", must_not_run)
    code = await cli.main(["--admin-email", "a@example.com", str(bad_file), str(broken)])

    assert code == 1
    out = capsys.readouterr()
    assert "refused  broken.json: file: the file is not valid JSON" in out.out
    assert "refused  bad.json: question #1: source_url must be a link" in out.out
    assert "Nothing was imported" in out.err
    # Counts and reasons only: no question text.
    assert "What is" not in out.out + out.err

    with pytest.raises(SystemExit):
        cli.parse_args(["--dry-run"])  # --admin-email is required


async def test_command_line_import_is_attributed_repeatable_and_dry_run_writes_nothing(
    world: World, database: Database, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    student = await student_on_device(world, fee=0)
    checked, _ = cli.read_files(content_paths())
    conn = await asyncpg.connect(database.admin_dsn)
    try:
        for email in (student.email, "nobody@example.com", ""):
            with pytest.raises(cli.ImportRefusedError):
                await cli.find_admin(conn, email)
        blocked = await world.user("admin", status="blocked")
        with pytest.raises(cli.ImportRefusedError):
            await cli.find_admin(conn, blocked.email)
        admin_id = await cli.find_admin(conn, admin.email.upper())
        assert admin_id == admin.id
        # Someone who is not an admin cannot be the importer, whatever the script is told.
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await cli.run_import(conn, checked.payload(), student.id, dry_run=True)

        dry = await cli.run_import(conn, checked.payload(), admin_id, dry_run=True)
        assert dry["questions"]["inserted"] == 199 and cli.skipped_rows(dry) == 0
        assert await table_counts(admin_db) == (0, 0, 0)
        assert "question_bank.imported" not in await audit_actions(world, admin)

        done = await cli.run_import(conn, checked.payload(), admin_id, dry_run=False)
        assert (done["companies"]["inserted"], done["rounds"]["inserted"]) == (6, 20)
        assert done["questions"] == {**ZERO, "inserted": 199, "round_not_found": 0}
        assert done["problems"] == [] and cli.skipped_rows(done) == 0
        assert await table_counts(admin_db) == (6, 20, 199)
        rows = await admin_db.fetch("select distinct status::text, created_by from app.questions")
        assert [tuple(r.values()) for r in rows] == [("draft", admin.id)]
        assert (await audit_actions(world, admin)).count("question_bank.imported") == 1
        # The caller was set for that transaction only.
        assert await conn.fetchval("select current_setting('app.user_id', true)") in (None, "")

        again = await cli.run_import(conn, checked.payload(), admin_id, dry_run=False)
        assert again["questions"] == {**ZERO, "unchanged": 199, "round_not_found": 0}
        assert await table_counts(admin_db) == (6, 20, 199)
    finally:
        await conn.close()


async def test_command_line_refuses_the_live_project_like_the_migration_script(
    database: Database,
    admin_db: asyncpg.Pool[Any],
    world: World,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    admin = await world.user("admin")
    # The script reads its settings from the environment; the local test
    # database stands in, and the .env file is never opened.
    monkeypatch.setattr(cli, "load_env_file", lambda: None)
    monkeypatch.setenv("MIGRATION_DATABASE_URL", database.admin_dsn)
    live_ref = urlsplit(database.admin_dsn).username or "postgres"
    monkeypatch.setenv("PRODUCTION_SUPABASE_REF", live_ref)

    def must_not_connect(*_: Any, **__: Any) -> None:
        raise AssertionError("connected to the live project without --production")

    with monkeypatch.context() as patched:
        patched.setattr(cli.asyncpg, "connect", must_not_connect)
        for extra in ([], ["--dry-run"]):
            with pytest.raises(SystemExit, match="Refusing to run"):
                await cli.main(["--admin-email", admin.email, *extra])
    assert await table_counts(admin_db) == (0, 0, 0)

    # Not the live project: a dry run goes through and writes nothing ...
    monkeypatch.delenv("PRODUCTION_SUPABASE_REF")
    assert await cli.main(["--admin-email", admin.email, "--dry-run"]) == 0
    assert await table_counts(admin_db) == (0, 0, 0)
    # ... an unknown admin is refused ...
    assert await cli.main(["--admin-email", "nobody@example.com"]) == 2
    assert await table_counts(admin_db) == (0, 0, 0)
    # ... and the real run prints counts only.
    capsys.readouterr()
    assert await cli.main(["--admin-email", admin.email]) == 0
    out = capsys.readouterr().out
    assert await table_counts(admin_db) == (6, 20, 199)
    assert (
        "questions: inserted 199" in out and "tcs.json: 1 companies, 3 rounds, 39 questions" in out
    )
    assert admin.email not in out and "Tata" not in out and "?" not in out
    monkeypatch.delenv("MIGRATION_DATABASE_URL")
    assert await cli.main(["--admin-email", admin.email]) == 2
