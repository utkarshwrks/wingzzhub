"""Regression tests for the independent security review of Phase 2.

One section per finding (M1, M2, L1 to L8, then the smaller items). Each test
fails on the code as it was reviewed. The two row-level security findings
(L5) are in test_rls.py, next to the other policy tests.
"""

from __future__ import annotations

import asyncio
import io
import json
import time
import uuid
import zipfile
from typing import Any
from uuid import UUID

import asyncpg
import httpx
import pytest
from fastapi import FastAPI

from app.core.config import Settings
from app.core.errors import install_error_handlers
from app.core.media_tokens import MediaTokenError, MediaTokenSigner
from app.integrations.storage import R2Storage, StaleUploadSweeper
from app.modules import admin_quizzes
from app.modules.admin_quizzes import MAX_PASTE_CHARS, MAX_PASTE_LINE, parse_quiz_paste
from app.modules.reviews import linkedin_url
from app.modules.uploads import sniff_content_types, zip_entry_names
from tests.conftest import (
    PDF_BYTES,
    Actor,
    AsApi,
    FakeAuthAdmin,
    FakeStorage,
    PartRefusedError,
    World,
    send_parts,
    start_upload,
    upload_file,
)
from tests.helpers_people import audit_actions, idem, review_student
from tests.helpers_quiz import CORRECT, close_quiz, make_quiz, ready_student, save, start, submit

API = "/api/v1"
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
OLE_MAGIC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
LEGACY_OFFICE = ("application/msword", "application/vnd.ms-powerpoint", "application/vnd.ms-excel")


def _zip(*names: str, filler: str = "") -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        for name in names:
            archive.writestr(name, f"<x>{name}{filler}</x>")
    return out.getvalue()


def _r2() -> R2Storage:
    """The real signer with made-up credentials. Presigning never touches the network."""
    settings = Settings(  # type: ignore[call-arg]
        _env_file=None,
        database_url="postgresql://user:pw@localhost/none",
        supabase_url="http://supabase.test",
        supabase_secret_key="k",
        media_signing_key="m" * 48,
        r2_account_id="account",
        r2_access_key_id="AKIAEXAMPLEEXAMPLE",
        r2_secret_access_key="not-a-real-secret",
        r2_bucket="bucket",
    )
    return R2Storage(settings)


# --- M1: the bulk-paste parser cannot be made to spin -----------------------------


def _hostile_pastes() -> list[str]:
    """200 KB bodies built to make a careless pattern try every split of a run of spaces."""
    width = MAX_PASTE_LINE - 2
    starts = ("Q", "Question", "Q1", "A", "(a", "Answer", "Ans", "Correct", "Explanation", "B")
    lines = [start + " " * (width - len(start)) + "x" for start in starts]
    bodies = []
    for line in lines:
        assert len(line) <= MAX_PASTE_LINE
        bodies.append("\n".join([line] * (MAX_PASTE_CHARS // (len(line) + 1))))
    # After an 'Answer:' line, where the answer's value is matched too.
    answer = "Answer: B" + " " * (width - 9) + "x"
    bodies.append("\n".join(["Q: one", "A) a", "B) b", answer] * (MAX_PASTE_CHARS // 3100)))
    return bodies


def test_paste_patterns_run_in_linear_time() -> None:
    for body in _hostile_pastes():
        assert len(body) <= MAX_PASTE_CHARS
        started = time.perf_counter()
        parse_quiz_paste(body)
        elapsed = time.perf_counter() - started
        assert elapsed < 1.0, f"{elapsed:.2f}s for a body starting {body[:12]!r}"


def test_paste_line_that_is_too_long_is_reported_not_matched(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    hostile = "Q" + " " * (MAX_PASTE_CHARS - 2) + "x"

    class Forbidden:
        def match(self, line: str) -> None:
            raise AssertionError("an over-long line reached a pattern")

    # The valid question below it is still parsed, with the real pattern.
    questions, errors = parse_quiz_paste(f"{hostile}\n\nQ: Fine?\nA) yes\nB) no\nAnswer: A")
    assert [q.prompt for q in questions] == ["Fine?"]
    assert [(e.question, e.line) for e in errors] == [(None, 1)]
    assert f"longer than {MAX_PASTE_LINE} characters" in errors[0].message

    monkeypatch.setattr(admin_quizzes, "_Q_RE", Forbidden())
    started = time.perf_counter()
    questions, errors = parse_quiz_paste(hostile)
    assert time.perf_counter() - started < 0.5
    assert questions == []
    assert len(errors) == 1


def test_paste_still_accepts_every_question_prefix() -> None:
    for prefix in ("Q:", "Q.", "Q)", "q1.", "Q 2)", "Q12 :", "Question 3:", "question:", "Q  7  ."):
        questions, errors = parse_quiz_paste(f"{prefix} Pick one.\nA) x\nB) y\nAnswer: B")
        assert errors == [], prefix
        assert [(q.prompt, q.correct_index) for q in questions] == [("Pick one.", 1)], prefix


async def test_hostile_paste_is_answered_at_once(client: httpx.AsyncClient, world: World) -> None:
    """The reviewer's request: 40 KB that used to hold the whole API for seconds."""
    trainer = await world.user("trainer")
    quiz = await world.quiz("spoken-english")
    for text in ("Q" + " " * 40_000 + "x", _hostile_pastes()[0]):
        started = time.perf_counter()
        response = await client.post(
            f"{API}/staff/quizzes/{quiz['quiz']}/questions/bulk",
            json={"text": text, "dry_run": True},
            headers=trainer.headers,
        )
        assert time.perf_counter() - started < 1.0
        assert response.status_code == 200
        assert response.json()["valid"] is False
        assert response.json()["questions"] == []


async def test_parsing_a_paste_does_not_hold_up_other_requests(
    client: httpx.AsyncClient, world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Parsing runs in a worker thread. Stood in for by a parser that takes
    half a second of the kind of work that cannot be interrupted."""
    trainer = await world.user("trainer")
    quiz = await world.quiz("spoken-english")
    real = admin_quizzes.parse_quiz_paste

    def slow(text: str) -> Any:
        time.sleep(0.5)
        return real(text)

    monkeypatch.setattr(admin_quizzes, "parse_quiz_paste", slow)

    async def paste() -> int:
        response = await client.post(
            f"{API}/staff/quizzes/{quiz['quiz']}/questions/bulk",
            json={"text": "Q: Fine?\nA) yes\nB) no\nAnswer: A", "dry_run": True},
            headers=trainer.headers,
        )
        return response.status_code

    async def health() -> tuple[int, float]:
        # Timed from before the pause: if the parser held the event loop, even
        # this short pause could not end until the parser did.
        started = time.perf_counter()
        await asyncio.sleep(0.1)  # the paste is being parsed by now
        response = await client.get(f"{API}/health")
        return response.status_code, time.perf_counter() - started

    paste_status, (health_status, health_time) = await asyncio.gather(paste(), health())
    assert (paste_status, health_status) == (200, 200)
    assert health_time < 0.4


# --- M2: a part URL takes exactly its part, and stale uploads sweep themselves ------


def test_part_url_signs_the_content_length() -> None:
    url = _r2().presign_upload_part("resumes/abc", "MULTIPART", 1, 600, 1234)
    signed_headers = next(p for p in url.split("&") if p.startswith("X-Amz-SignedHeaders="))
    # "content-length;host": storage recomputes the signature with the length
    # of the body it is sent, so any other length is refused.
    assert "content-length" in signed_headers.lower()
    other = _r2().presign_upload_part("resumes/abc", "MULTIPART", 1, 600, 1235)
    assert url.split("X-Amz-Signature=")[1] != other.split("X-Amz-Signature=")[1]


async def test_part_url_refuses_a_body_of_another_size(
    client: httpx.AsyncClient, world: World, storage: FakeStorage
) -> None:
    student = await review_student(world)
    fields = {"purpose": "resume", "filename": "cv.pdf", "content_type": "application/pdf"}
    started = await start_upload(client, student, PDF_BYTES, **fields)
    urls = await client.post(
        f"{API}/uploads/{started.json()['upload_id']}/parts",
        json={"part_numbers": [1]},
        headers=student.headers,
    )
    part = urls.json()["parts"][0]
    assert part["size_bytes"] == len(PDF_BYTES)
    assert f"size={len(PDF_BYTES)}" in part["url"]  # the fake's stand-in for the signature

    for wrong in (PDF_BYTES + b"x", PDF_BYTES[:-1], PDF_BYTES + bytes(64 * 1024 * 1024)):
        with pytest.raises(PartRefusedError):
            storage.put_part(part["url"], wrong)
    storage.put_part(part["url"], PDF_BYTES)
    done = await client.post(
        f"{API}/uploads/{started.json()['upload_id']}/complete", headers=student.headers
    )
    assert done.status_code == 200, done.text


async def _abandoned_upload(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, student: Actor
) -> tuple[UUID, str]:
    """A resume upload started two days ago and never finished."""
    fields = {"purpose": "resume", "filename": "cv.pdf", "content_type": "application/pdf"}
    started = await start_upload(client, student, PDF_BYTES, **fields)
    await send_parts(client, storage, student, started.json(), PDF_BYTES)
    upload_id = UUID(started.json()["upload_id"])
    await world.db.execute(
        "update app.uploads set created_at = now() - interval '2 days' where id = $1", upload_id
    )
    key: str = await world.db.fetchval(
        "select storage_key from app.uploads where id = $1", upload_id
    )
    assert storage.holds(key)
    return upload_id, key


async def _upload_status(world: World, upload_id: UUID) -> str:
    status: str = await world.db.fetchval(
        "select status::text from app.uploads where id = $1", upload_id
    )
    return status


async def test_abandoned_uploads_are_swept_by_ordinary_admin_requests(
    app: FastAPI, client: httpx.AsyncClient, world: World, storage: FakeStorage
) -> None:
    admin = await world.user("admin")
    sweeper: StaleUploadSweeper = app.state.upload_sweeper

    # Nobody presses "clean up". An admin opening the dashboard is enough.
    first, first_key = await _abandoned_upload(client, world, storage, await review_student(world))
    sweeper.reset()
    assert (await client.get(f"{API}/admin/overview", headers=admin.headers)).status_code == 200
    assert await _upload_status(world, first) == "deleted"
    assert not storage.holds(first_key)

    # Cheap: at most once per interval, so the next dashboard load does no sweep.
    second, second_key = await _abandoned_upload(
        client, world, storage, await review_student(world)
    )
    assert (await client.get(f"{API}/admin/overview", headers=admin.headers)).status_code == 200
    assert await _upload_status(world, second) == "initiated"
    assert storage.holds(second_key)

    # An admin starting an upload is the other trigger.
    sweeper.reset()
    lesson = await world.lesson("spoken-english", with_file=False)
    started = await start_upload(
        client,
        admin,
        PDF_BYTES,
        purpose="lesson_asset",
        filename="notes.pdf",
        content_type="application/pdf",
        asset_kind="pdf",
        lesson_id=lesson["lesson"],
    )
    assert started.status_code == 201, started.text
    assert await _upload_status(world, second) == "deleted"
    assert not storage.holds(second_key)
    # The upload just started is young, and untouched.
    assert await _upload_status(world, UUID(started.json()["upload_id"])) == "initiated"


async def test_the_sweep_is_never_run_by_a_non_admin_and_never_breaks_the_request(
    app: FastAPI, client: httpx.AsyncClient, world: World, storage: FakeStorage
) -> None:
    sweeper: StaleUploadSweeper = app.state.upload_sweeper
    student = await review_student(world)
    stale, key = await _abandoned_upload(client, world, storage, await review_student(world))

    # A student's own upload does not trigger it (and does not use up the interval).
    sweeper.reset()
    fields = {"purpose": "resume", "filename": "cv.pdf", "content_type": "application/pdf"}
    assert (await start_upload(client, student, PDF_BYTES, **fields)).status_code == 201
    assert await _upload_status(world, stale) == "initiated"

    # Storage is down while the sweep runs: the dashboard still loads, the
    # object is remembered as "discarded" and goes on the next sweep.
    admin = await world.user("admin")
    storage.fail_next("abort_multipart")
    assert (await client.get(f"{API}/admin/overview", headers=admin.headers)).status_code == 200
    assert await _upload_status(world, stale) == "discarded"
    assert storage.holds(key)
    sweeper.reset()
    assert (await client.get(f"{API}/admin/overview", headers=admin.headers)).status_code == 200
    assert await _upload_status(world, stale) == "deleted"
    assert not storage.holds(key)


def test_sweeper_is_due_once_per_interval() -> None:
    now = [1000.0]
    sweeper = StaleUploadSweeper(600, clock=lambda: now[0])
    assert sweeper.due() is True
    assert sweeper.due() is False
    now[0] += 599
    assert sweeper.due() is False
    now[0] += 2
    assert sweeper.due() is True
    sweeper.mark_ran()
    assert sweeper.due() is False


# --- L1: the pending limit holds for requests that arrive together ------------------


async def test_pending_limit_holds_under_concurrent_submissions(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await review_student(world)

    responses = await asyncio.gather(
        *[
            client.post(
                f"{API}/reviews/linkedin",
                json={"url": f"https://www.linkedin.com/in/asha-{n}"},
                headers=student.headers,
            )
            for n in range(8)
        ]
    )

    assert sorted(r.status_code for r in responses) == [201, 201, 201, 409, 409, 409, 409, 409]
    refused = [r for r in responses if r.status_code == 409]
    assert {r.json()["error"]["code"] for r in refused} == {"too_many_pending"}
    assert (
        await admin_db.fetchval(
            "select count(*) from app.submissions where user_id = $1 and status = 'pending'",
            student.id,
        )
        == 3
    )


# --- L2: a resume is a real document, and is only ever downloaded -------------------


def test_zip_must_really_list_the_document_entries() -> None:
    real = _zip("[Content_Types].xml", "word/document.xml")
    assert sniff_content_types(real[:512], real, len(real)) == (DOCX,)

    # The names as plain text inside something that only starts like a zip.
    fake = b"PK\x03\x04" + b"MZ this is not a zip [Content_Types].xml word/document.xml" + bytes(50)
    assert sniff_content_types(fake[:512], fake[-65536:], len(fake)) == ()
    # The names inside another entry's content, not as entries.
    hidden = _zip("payload.exe", filler=" [Content_Types].xml word/document.xml")
    assert sniff_content_types(hidden[:512], hidden, len(hidden)) == ("application/zip",)
    # A table of contents that does not add up.
    for broken in (real[:-1], real[:-30] + bytes(30), real + b"x"):
        assert sniff_content_types(broken[:512], broken, len(broken)) == ()
    # Macros.
    for macro in ("word/vbaProject.bin", "vbaProject.bin", "word/VBAPROJECT.BIN"):
        with_macro = _zip("[Content_Types].xml", "word/document.xml", macro)
        assert sniff_content_types(with_macro[:512], with_macro, len(with_macro)) == (
            "application/zip",
        )
    # Only part of the table of contents: not enough to decide, so not accepted.
    assert zip_entry_names(real[-40:], len(real)) is None
    assert zip_entry_names(real, len(real)) == ["[Content_Types].xml", "word/document.xml"]


async def test_fake_word_documents_are_refused_and_deleted(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await review_student(world)
    fields = {"purpose": "resume", "filename": "cv.docx", "content_type": DOCX}
    fakes = [
        b"PK\x03\x04" + b"MZ\x90\x00 arbitrary payload, not a zip "
        b"[Content_Types].xml word/document.xml",
        _zip("payload.exe", filler=" [Content_Types].xml word/document.xml"),
        _zip("[Content_Types].xml", "word/document.xml", "word/vbaProject.bin"),
    ]
    for data in fakes:
        upload_id, done = await upload_file(client, storage, student, data, **fields)
        assert done.status_code == 422, done.text
        assert done.json()["error"]["code"] == "file_type_not_allowed"
        key = await admin_db.fetchval(
            "select storage_key from app.uploads where id = $1", UUID(upload_id)
        )
        assert not storage.holds(key)

    # A real one, with a table of contents far bigger than the first look at
    # the end of the file: it is read in full, not guessed at.
    big = _zip(
        "[Content_Types].xml",
        *[f"word/media/picture-{n:04d}-{'x' * 60}.png" for n in range(1200)],
        "word/document.xml",
    )
    assert len(big) < 5 * 1024 * 1024
    _, done = await upload_file(client, storage, student, big, **fields)
    assert done.status_code == 200, done.text
    assert done.json()["content_type"] == DOCX


async def test_legacy_office_files_are_not_accepted_anywhere(
    client: httpx.AsyncClient, world: World, storage: FakeStorage, admin_db: asyncpg.Pool[Any]
) -> None:
    rules = await admin_db.fetch("select rule_key, content_types from app.upload_rules")
    assert len(rules) >= 5
    for rule in rules:
        assert not set(rule["content_types"]) & set(LEGACY_OFFICE), rule["rule_key"]
    # The formats that are checked properly are still there.
    by_key = {r["rule_key"]: r["content_types"] for r in rules}
    assert by_key["resume"] == ["application/pdf", DOCX]
    assert "application/pdf" in by_key["lesson_file"]
    assert DOCX in by_key["lesson_file"]

    student = await review_student(world)
    admin = await world.user("admin")
    lesson = await world.lesson("spoken-english", with_file=False)
    ole = OLE_MAGIC + b"an .msi installer, or anything else in an OLE container" + bytes(64)

    # Announced honestly: refused before anything is sent.
    as_doc = await start_upload(
        client, student, ole, purpose="resume", filename="cv.doc", content_type="application/msword"
    )
    assert as_doc.status_code == 422
    assert as_doc.json()["error"]["code"] == "file_type_not_allowed"
    as_ppt = await start_upload(
        client,
        admin,
        ole,
        purpose="lesson_asset",
        asset_kind="file",
        lesson_id=lesson["lesson"],
        filename="slides.ppt",
        content_type="application/vnd.ms-powerpoint",
    )
    assert as_ppt.status_code == 422

    # Announced as something allowed: caught by its content, and deleted.
    upload_id, done = await upload_file(
        client,
        storage,
        student,
        ole,
        purpose="resume",
        filename="cv.pdf",
        content_type="application/pdf",
    )
    assert done.status_code == 422
    assert done.json()["error"]["code"] == "file_type_not_allowed"
    key = await admin_db.fetchval(
        "select storage_key from app.uploads where id = $1", UUID(upload_id)
    )
    assert not storage.holds(key)


def test_download_links_can_force_a_download() -> None:
    r2 = _r2()
    shown = r2.presign_get("lessons/abc", 60, "notes.pdf", "application/pdf")
    saved = r2.presign_get(
        "resumes/abc", 60, 'cv".html', "application/pdf", disposition="attachment"
    )
    assert "response-content-disposition=inline" in shown
    assert "response-content-disposition=attachment" in saved
    assert "response-content-type=application%2Fpdf" in saved
    assert "%22.html" not in saved  # the quote in the name cannot end the header value
    assert "response-content-disposition=attachment" in r2.presign_get(
        "resumes/abc", 60, disposition="attachment"
    )


# --- L3: nothing about the key before the quiz closes -------------------------------


async def test_early_finisher_cannot_learn_which_answers_were_right(
    client: httpx.AsyncClient, world: World, as_api: AsApi
) -> None:
    student = await ready_student(world, client)
    trainer = await world.user("trainer")
    quiz = await make_quiz(world)
    attempt_id = (await start(client, student, quiz)).json()["attempt_id"]
    await save(client, student, attempt_id, quiz.questions[0], CORRECT)
    await save(client, student, attempt_id, quiz.questions[1], 0)
    await submit(client, student, attempt_id)
    url = f"{API}/quizzes/attempts/{attempt_id}/review"

    body = (await client.get(url, headers=student.headers)).json()
    assert (body["score"], body["total"], body["key_available"]) == (1, 3, False)
    for item in body["items"]:
        assert item["is_correct"] is None
        assert item["correct_index"] is None
        assert item["explanation"] is None
    assert [i["selected_index"] for i in body["items"]] == [CORRECT, 0, None]
    # The same at the database, whatever the API does with it.
    rows = await as_api.run(
        student, "select is_correct, correct_index from app.quiz_review($1)", UUID(attempt_id)
    )
    assert [(r["is_correct"], r["correct_index"]) for r in rows] == [(None, None)] * 3

    # Staff see everything at any time.
    rows = await as_api.run(
        trainer, "select is_correct, correct_index from app.quiz_review($1)", UUID(attempt_id)
    )
    assert [r["is_correct"] for r in rows] == [True, False, False]
    assert {r["correct_index"] for r in rows} == {CORRECT}

    await close_quiz(world, quiz)
    body = (await client.get(url, headers=student.headers)).json()
    assert [i["is_correct"] for i in body["items"]] == [True, False, False]


# --- L4: three inputs that used to end in a 500 -------------------------------------


def test_media_token_with_a_non_ascii_signature_is_a_bad_token() -> None:
    signer = MediaTokenSigner("m" * 48)
    token = signer.encode(signer.issue(uuid.uuid4(), uuid.uuid4(), uuid.uuid4(), 60))
    body = token.split(".")[0]
    for signature in ("é" * 43, "\u0000" * 43, "ß", "\U0001d4c8\U0001d4be"):
        with pytest.raises(MediaTokenError):
            signer.decode(f"{body}.{signature}")
    with pytest.raises(MediaTokenError):
        signer.decode("é" * 30 + "." + "é" * 43)


async def test_non_ascii_media_token_is_refused_not_a_crash(
    client: httpx.AsyncClient, world: World
) -> None:
    student = await world.student()
    await world.register_device(client, student)
    trainer = await world.user("trainer")
    token = "e30." + "é" * 43

    for path, actor in ((f"{API}/media", student), (f"{API}/staff/submission-files", trainer)):
        response = await client.get(path, params={"token": token}, headers=actor.headers)
        assert response.status_code == 403, path
        assert response.json()["error"]["code"] == "media_link_invalid"


async def test_nul_character_is_refused_in_every_body_and_address(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    user = await world.user("user", full_name="Before")
    admin = await world.user("admin")
    student = await review_student(world)
    quiz = await world.quiz("spoken-english")

    bodies: list[tuple[str, str, Actor, dict[str, Any]]] = [
        ("PATCH", f"{API}/me", user, {"full_name": "a\u0000b"}),
        ("POST", f"{API}/me/session", user, {"device_label": "phone\u0000"}),
        # Nested, in a list, and as an option of a question.
        (
            "POST",
            f"{API}/staff/quizzes/{quiz['quiz']}/questions",
            admin,
            {"prompt": "Pick one", "options": ["yes", "n\u0000o"], "correct_index": 0},
        ),
        (
            "POST",
            f"{API}/staff/quizzes/{quiz['quiz']}/questions/bulk",
            admin,
            {"text": "Q: a\u0000b\nA) x\nB) y\nAnswer: A", "dry_run": False},
        ),
        (
            "POST",
            f"{API}/reviews/linkedin",
            student,
            {"url": "https://www.linkedin.com/in/a\u0000"},
        ),
        ("POST", f"{API}/admin/students/{student.id}/block", admin, {"reason": "fees\u0000"}),
    ]
    for method, path, actor, body in bodies:
        response = await client.request(method, path, json=body, headers=actor.headers)
        assert response.status_code == 422, (path, response.text)
        assert response.json()["error"]["code"] == "validation_error", path
        assert "\\u0000" not in response.text  # the value is never echoed

    # In the address: a search box, and a path.
    for path in (
        f"{API}/admin/students?q=ravi%00",
        f"{API}/admin/audit?action=auth.sign_in%00",
        f"{API}/admin/features/quiz%00",
    ):
        response = await client.get(path, headers=admin.headers)
        assert response.status_code == 422, path
        assert response.json()["error"]["code"] == "invalid_request"

    assert (
        await admin_db.fetchval("select full_name from app.profiles where id = $1", user.id)
        == "Before"
    )


def test_linkedin_link_host_is_checked_strictly() -> None:
    assert linkedin_url("https://IN.LinkedIn.com/in/asha") == "https://in.linkedin.com/in/asha"
    for bad in (
        "https://evil.example\\.linkedin.com/in/x",
        "https://evil.example\\@www.linkedin.com/in/x",
        "https://www.linkedin.com/in/x\\..\\y",
        "https://www.linkedin.com\\in\\x",
        "https://evil.example%2f.linkedin.com/in/x",
        "https://evil_example.linkedin.com/in/x",
        "https://[::1].linkedin.com/in/x",
        "https://www.linkedin.com/in/x\x7f",
        "https://www.linkedin.com/in/x\u00a0y",
        "https://ex\u0430mple.linkedin.com/in/x",  # a Cyrillic letter in the host
    ):
        with pytest.raises(ValueError, match="LinkedIn profile link"):
            linkedin_url(bad)


async def test_linkedin_link_with_a_backslash_host_is_a_validation_error(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await review_student(world)
    response = await client.post(
        f"{API}/reviews/linkedin",
        json={"url": "https://evil.example\\.linkedin.com/in/x"},
        headers=student.headers,
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"
    assert response.json()["error"]["details"][0]["field"] == "url"
    assert (
        await admin_db.fetchval(
            "select count(*) from app.submissions where user_id = $1", student.id
        )
        == 0
    )


async def test_database_refusals_become_a_plain_422() -> None:
    """The backstop: a value the database refuses is a 422 that quotes nothing."""
    application = FastAPI()
    install_error_handlers(application)

    def raising(error: type[asyncpg.PostgresError], state: str, message: str) -> Any:
        def route() -> None:
            exc = error(message)
            exc.sqlstate = state
            exc.constraint_name = "submissions_linkedin_has_url"
            raise exc

        return route

    secret = 'new row for relation "submissions" violates check constraint: SECRET-VALUE'
    application.get("/check")(raising(asyncpg.CheckViolationError, "23514", secret))
    application.get("/nul")(raising(asyncpg.CharacterNotInRepertoireError, "22021", secret))
    application.get("/range")(raising(asyncpg.NumericValueOutOfRangeError, "22003", secret))
    application.get("/other")(raising(asyncpg.UniqueViolationError, "23505", secret))

    transport = httpx.ASGITransport(app=application, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://errors.test") as http:
        for path in ("/check", "/nul", "/range"):
            response = await http.get(path)
            assert response.status_code == 422, path
            error = response.json()["error"]
            assert error["code"] == "invalid_request"
            assert error["message"] == "The request contains a value that is not valid."
            for leak in ("SECRET-VALUE", "submissions", "constraint", "relation"):
                assert leak not in response.text
        # Anything else unexpected is still a 500, and still says nothing.
        other = await http.get("/other")
        assert other.status_code == 500
        assert "SECRET-VALUE" not in other.text


# --- L6: any account can be blocked, except your own --------------------------------


async def test_admin_can_block_a_general_user_and_a_trainer(
    client: httpx.AsyncClient, world: World, auth_admin: FakeAuthAdmin
) -> None:
    admin = await world.user("admin")
    for role in ("user", "trainer", "admin"):
        target = await world.user(role)
        assert (await client.get(f"{API}/me", headers=target.headers)).status_code == 200

        blocked = await client.post(
            f"{API}/admin/students/{target.id}/block",
            json={"reason": "left the academy"},
            headers=admin.headers,
        )
        assert blocked.status_code == 200, (role, blocked.text)
        assert blocked.json()["status"] == "blocked"
        assert blocked.json()["id"] == str(target.id)
        assert auth_admin.banned[target.id] is True

        # Their very next request is refused, whatever their role was.
        refused = await client.get(f"{API}/me", headers=target.headers)
        assert refused.status_code == 403, role
        assert refused.json()["error"]["code"] == "account_blocked"

        unblocked = await client.post(
            f"{API}/admin/students/{target.id}/unblock", headers=admin.headers
        )
        assert unblocked.status_code == 200, (role, unblocked.text)
        assert unblocked.json()["status"] == "active"
        assert auth_admin.banned[target.id] is False
        assert (await client.get(f"{API}/me", headers=target.headers)).status_code == 200

    actions = await audit_actions(world, admin)
    assert actions.count("account.blocked") == 3
    assert actions.count("account.unblocked") == 3


async def test_a_removed_trainer_can_be_blocked(client: httpx.AsyncClient, world: World) -> None:
    """The case from the review: a trainer who was removed is a plain user,
    still signed in, and could not be blocked."""
    admin = await world.user("admin")
    trainer = await world.user("trainer")
    removed = await client.delete(f"{API}/admin/team/{trainer.id}", headers=admin.headers)
    assert removed.status_code in (200, 204), removed.text
    assert (await client.get(f"{API}/me", headers=trainer.headers)).json()["role"] == "user"

    blocked = await client.post(
        f"{API}/admin/students/{trainer.id}/block", json={}, headers=admin.headers
    )
    assert blocked.status_code == 200, blocked.text
    assert (await client.get(f"{API}/me", headers=trainer.headers)).status_code == 403


async def test_blocking_yourself_or_nobody_is_refused(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    for action, body in (("block", {"reason": "oops"}), ("unblock", None)):
        own = await client.post(
            f"{API}/admin/students/{admin.id}/{action}", json=body, headers=admin.headers
        )
        assert own.status_code == 409
        assert own.json()["error"]["code"] == "cannot_change_self"
        missing = await client.post(
            f"{API}/admin/students/{uuid.uuid4()}/{action}", json=body, headers=admin.headers
        )
        assert missing.status_code == 404
    assert (
        await admin_db.fetchval("select status::text from app.profiles where id = $1", admin.id)
        == "active"
    )
    # Still not something a trainer or a student can do.
    victim = await world.user("user")
    for role in ("trainer", "student", "user"):
        actor = await world.user(role)
        response = await client.post(
            f"{API}/admin/students/{victim.id}/block", json={}, headers=actor.headers
        )
        assert response.status_code == 403


# --- L7: a student's name and phone belong to the academy ---------------------------


async def test_student_cannot_change_the_name_on_the_leaderboard(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    student = await world.user("student", full_name="Real Name")
    await world.enroll(student, "spoken-english")

    for body in (
        {"full_name": "Topper Of The Year"},
        {"phone": "+91 99999 00000"},
        {"full_name": "Someone Else", "phone": "+91 99999 00000"},
    ):
        response = await client.patch(f"{API}/me", json=body, headers=student.headers)
        assert response.status_code == 403, body
        error = response.json()["error"]
        assert error["code"] == "managed_by_academy"
        assert error["message"] == "Ask WINGZ Academy to change your name or phone number."

    row = await admin_db.fetchrow(
        "select full_name, phone from app.profiles where id = $1", student.id
    )
    assert row is not None
    assert (row["full_name"], row["phone"]) == ("Real Name", None)
    assert "profile.updated" not in await audit_actions(world, student)
    # Nothing to change is not an error.
    empty = await client.patch(f"{API}/me", json={}, headers=student.headers)
    assert empty.status_code == 200
    assert empty.json()["full_name"] == "Real Name"


async def test_users_and_staff_edit_their_own_details_and_it_is_audited(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    for role in ("user", "trainer", "admin"):
        actor = await world.user(role)
        response = await client.patch(
            f"{API}/me",
            json={"full_name": "New Name", "phone": "+91 98765 43210"},
            headers=actor.headers,
        )
        assert response.status_code == 200, (role, response.text)
        assert (response.json()["full_name"], response.json()["phone"]) == (
            "New Name",
            "+91 98765 43210",
        )
        only_name = await client.patch(
            f"{API}/me", json={"full_name": "Newer Name"}, headers=actor.headers
        )
        assert only_name.status_code == 200

        entries = await admin_db.fetch(
            "select details, entity_id from app.audit_log "
            "where actor_id = $1 and action = 'profile.updated' order by at, id",
            actor.id,
        )
        # Field names only: never the name or the number.
        assert [json.loads(e["details"]) for e in entries] == [
            {"fields": ["full_name", "phone"]},
            {"fields": ["full_name"]},
        ]
        assert all(e["entity_id"] == actor.id for e in entries)
        assert "98765" not in str([e["details"] for e in entries])


# --- L8: trainers get results without a contact list ---------------------------------


async def test_trainer_results_carry_no_email_or_phone(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    trainer = await world.user("trainer")
    student = await ready_student(world, client)
    await admin_db.execute(
        "update app.profiles set phone = '+91 90000 11111' where id = $1", student.id
    )
    quiz = await make_quiz(world)
    await start(client, student, quiz)
    url = f"{API}/staff/quizzes/{quiz.id}/results"

    for_trainer = await client.get(url, headers=trainer.headers)
    assert for_trainer.status_code == 200
    row = for_trainer.json()["items"][0]
    assert row["user_id"] == str(student.id)
    assert row["full_name"]
    assert (row["email"], row["phone"]) == (None, None)
    assert student.email not in for_trainer.text
    assert "90000" not in for_trainer.text

    for_admin = (await client.get(url, headers=admin.headers)).json()["items"][0]
    assert (for_admin["email"], for_admin["phone"]) == (student.email, "+91 90000 11111")


# --- Smaller items -------------------------------------------------------------------


async def test_auth_context_answers_only_for_the_bound_caller(
    world: World, as_api: AsApi, client: httpx.AsyncClient
) -> None:
    alice = await world.student()
    bob = await world.student()
    query = "select full_name, email, phone, role from app.auth_context($1, $2)"

    assert await as_api.run(alice, query, bob.id, bob.session_id) == []
    assert await as_api.run(None, query, bob.id, bob.session_id) == []
    own = await as_api.run(alice, query, alice.id, alice.session_id)
    assert [r["email"] for r in own] == [alice.email]
    # And sign-in still works through it.
    assert (await client.get(f"{API}/me", headers=alice.headers)).json()["email"] == alice.email


def test_media_token_is_bound_to_its_purpose() -> None:
    signer = MediaTokenSigner("m" * 48)
    ids = (uuid.uuid4(), uuid.uuid4(), uuid.uuid4())
    lesson = signer.encode(signer.issue(*ids, 60, purpose="lesson"))
    submission = signer.encode(signer.issue(*ids, 60, purpose="submission"))

    assert signer.decode(lesson, purpose="lesson").purpose == "lesson"
    assert signer.decode(submission, purpose="submission").asset_id == ids[0]
    with pytest.raises(MediaTokenError, match="wrong purpose"):
        signer.decode(lesson, purpose="submission")
    with pytest.raises(MediaTokenError, match="wrong purpose"):
        signer.decode(submission, purpose="lesson")
    with pytest.raises(MediaTokenError, match="wrong purpose"):
        signer.decode(submission)  # the default door is the lesson one


async def test_only_the_liveness_check_is_exempt_from_the_ip_limit(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    app.state.ip_limiter.limit = 2
    try:
        live = [(await client.get(f"{API}/health")).status_code for _ in range(5)]
        ready = [(await client.get(f"{API}/health/ready")).status_code for _ in range(4)]
        lookalike = await client.get(f"{API}/healthz")
    finally:
        app.state.ip_limiter.limit = 100_000
    assert live == [200] * 5
    assert ready == [200, 200, 429, 429]
    assert lookalike.status_code == 429


async def test_creating_accounts_is_rate_limited(
    app: FastAPI, client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    course = str(await world.course_id("spoken-english"))

    def student_body() -> dict[str, Any]:
        return {
            "full_name": "Ravi Kumar",
            "email": f"ravi-{uuid.uuid4().hex[:10]}@example.com",
            "enrollments": [{"course_id": course, "fee_amount": "5000.00"}],
        }

    def staff_body() -> dict[str, Any]:
        return {
            "full_name": "Meera Nair",
            "email": f"meera-{uuid.uuid4().hex[:10]}@example.com",
            "role": "trainer",
        }

    app.state.sensitive_limiter.limit = 2
    try:
        first_key = idem()
        first_body = student_body()
        first = await client.post(
            f"{API}/admin/students", json=first_body, headers={**admin.headers, **first_key}
        )
        second = await client.post(
            f"{API}/admin/team", json=staff_body(), headers={**admin.headers, **idem()}
        )
        third = await client.post(
            f"{API}/admin/students", json=student_body(), headers={**admin.headers, **idem()}
        )
        fourth = await client.post(
            f"{API}/admin/team", json=staff_body(), headers={**admin.headers, **idem()}
        )
        # A retry of a request that already succeeded is answered, not counted.
        replay = await client.post(
            f"{API}/admin/students", json=first_body, headers={**admin.headers, **first_key}
        )
        # The limit is per admin.
        other_admin = await world.user("admin")
        other = await client.post(
            f"{API}/admin/team", json=staff_body(), headers={**other_admin.headers, **idem()}
        )
    finally:
        app.state.sensitive_limiter.limit = 100_000

    assert (first.status_code, second.status_code) == (201, 201)
    for limited in (third, fourth):
        assert limited.status_code == 429
        assert limited.json()["error"]["code"] == "rate_limited"
        assert int(limited.headers["retry-after"]) >= 1
    assert replay.status_code == 200
    assert other.status_code == 201


async def test_cancel_waits_for_a_complete_that_is_under_way(
    client: httpx.AsyncClient,
    world: World,
    storage: FakeStorage,
    admin_db: asyncpg.Pool[Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Complete and cancel for one upload run one after the other, never interleaved.

    Storage is made slow to assemble the file, and the cancel arrives in the
    middle. It used to delete the parts under the complete, which then failed
    with "storage unavailable".
    """
    student = await review_student(world)
    fields = {"purpose": "resume", "filename": "cv.pdf", "content_type": "application/pdf"}
    started = await start_upload(client, student, PDF_BYTES, **fields)
    upload_id = started.json()["upload_id"]
    await send_parts(client, storage, student, started.json(), PDF_BYTES)
    assemble = storage.complete_multipart
    order: list[str] = []

    async def slow_assemble(key: str, multipart_id: str, parts: Any) -> None:
        await asyncio.sleep(0.3)
        await assemble(key, multipart_id, parts)
        order.append("assembled")

    monkeypatch.setattr(storage, "complete_multipart", slow_assemble)

    async def cancel_in_the_middle() -> httpx.Response:
        await asyncio.sleep(0.1)
        response = await client.delete(f"{API}/uploads/{upload_id}", headers=student.headers)
        order.append("cancelled")
        return response

    done, cancelled = await asyncio.gather(
        client.post(f"{API}/uploads/{upload_id}/complete", headers=student.headers),
        cancel_in_the_middle(),
    )

    assert done.status_code == 200, done.text
    assert done.json()["status"] == "completed"
    assert cancelled.status_code == 200, cancelled.text
    assert order == ["assembled", "cancelled"]
    # The cancel then ran in full: the row says deleted and storage holds nothing.
    row = await admin_db.fetchrow(
        "select status::text, storage_key from app.uploads where id = $1", UUID(upload_id)
    )
    assert row is not None
    assert row["status"] == "deleted"
    assert not storage.holds(row["storage_key"])

    # The other order: a cancelled upload cannot be completed.
    late = await client.post(f"{API}/uploads/{upload_id}/complete", headers=student.headers)
    assert late.status_code == 409
    assert late.json()["error"]["code"] == "upload_state"
