"""The request log: one JSON line per request, with nothing from the address's
query string, the headers or the body."""

from __future__ import annotations

import json
import logging
import uuid
from typing import Any

import httpx
import pytest

from app.core.logging import JsonFormatter, redact_text
from tests.conftest import World

EMAIL = "rahul.private@example.com"
PASSWORD = "hunter2-Passw0rd!"

ALLOWED_FIELDS = {
    "ts", "level", "logger", "msg", "event", "request_id", "method", "route", "status",
    "duration_ms", "user_id", "role", "ip_hash",
    # Where the time went: numbers only.
    "db_ms", "db_round_trips", "db_statements", "pool_wait_ms", "auth_ms",
}  # fmt: skip


def request_lines(caplog: pytest.LogCaptureFixture) -> list[dict[str, Any]]:
    return [
        json.loads(JsonFormatter().format(r)) for r in caplog.records if r.name == "wingz.access"
    ]


async def test_each_request_writes_one_line_with_the_expected_fields(
    client: httpx.AsyncClient, world: World, caplog: pytest.LogCaptureFixture
) -> None:
    student = await world.student()
    with caplog.at_level(logging.INFO, logger="wingz.access"):
        response = await client.get("/api/v1/me", headers=student.headers)
    assert response.status_code == 200

    (line,) = request_lines(caplog)
    assert set(line) == ALLOWED_FIELDS
    assert line["level"] == "INFO" and line["event"] == "request" and line["msg"] == "request"
    assert line["method"] == "GET" and line["route"] == "/me" and line["status"] == 200
    assert line["user_id"] == str(student.id)
    assert line["request_id"] == response.headers["x-request-id"]
    assert isinstance(line["duration_ms"], float) and 0 <= line["duration_ms"] < 60_000
    # BEGIN, who is calling, the account, COMMIT: four statements, and the
    # connection's reset rides with the COMMIT.
    assert line["db_statements"] == 4 and line["db_round_trips"] >= 4
    for field in ("db_ms", "pool_wait_ms", "auth_ms"):
        assert isinstance(line[field], float) and 0 <= line[field] <= line["duration_ms"]
    assert line["ts"].endswith("+00:00") and "T" in line["ts"]
    # The caller's address is logged only as a keyed hash.
    assert len(line["ip_hash"]) == 16 and "127.0.0.1" not in json.dumps(line)


async def test_the_query_string_the_headers_and_the_body_are_never_logged(
    client: httpx.AsyncClient, world: World, caplog: pytest.LogCaptureFixture
) -> None:
    admin = await world.user("admin")
    student_id = uuid.uuid4()
    with caplog.at_level(logging.DEBUG):
        searched = await client.get(
            "/api/v1/admin/students",
            params={"q": EMAIL},
            headers={**admin.headers, "Cookie": "sb=cookie-secret-value", "User-Agent": "UA-x/9"},
        )
        changed = await client.patch(
            f"/api/v1/admin/students/{student_id}",
            json={"password": PASSWORD, "email": EMAIL},
            headers=admin.headers,
        )
        refused = await client.post(
            "/api/v1/me/session",
            json={"password": PASSWORD, "email": EMAIL},
            headers={"Authorization": "Bearer not-a-real-token-value"},
        )
    assert searched.status_code == 200
    assert refused.status_code == 401

    lines = request_lines(caplog)
    assert [(line["method"], line["status"]) for line in lines] == [
        ("GET", 200),
        ("PATCH", changed.status_code),
        ("POST", 401),
    ]
    assert lines[0]["route"] == "/admin/students"
    # A template, so the id in the address is not in the line either.
    assert "{student_id}" in lines[1]["route"] and str(student_id) not in json.dumps(lines[1])
    assert all(set(line) <= ALLOWED_FIELDS for line in lines)

    # Every log line of these requests, from every logger.
    everything = "\n".join(JsonFormatter().format(r) for r in caplog.records)
    for private in (
        EMAIL, "rahul", PASSWORD, "hunter2", admin.token, admin.email, "cookie-secret-value",
        "UA-x/9", "not-a-real-token-value", admin.device_id, "q=",
    ):  # fmt: skip
        assert private not in everything, private


async def test_errors_carry_the_request_id_in_the_header_the_body_and_the_log(
    client: httpx.AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.INFO, logger="wingz.access"):
        missing = await client.get(
            "/api/v1/nothing-here", params={"q": EMAIL}, headers={"X-Request-ID": "abc-12345"}
        )
        unsigned = await client.get("/api/v1/me")
    assert missing.status_code == 404 and unsigned.status_code == 401
    assert missing.headers["x-request-id"] == "abc-12345"
    assert missing.json()["error"]["request_id"] == "abc-12345"
    assert unsigned.json()["error"]["request_id"] == unsigned.headers["x-request-id"]

    first, second = request_lines(caplog)
    assert first["request_id"] == "abc-12345" and first["route"] == "unmatched"
    assert first["status"] == 404 and first["user_id"] is None
    assert second["request_id"] == unsigned.headers["x-request-id"]
    assert EMAIL not in json.dumps([first, second])


def test_uvicorns_own_access_log_is_off() -> None:
    """It would repeat ours and add the query string (an admin's search text)."""
    access = logging.getLogger("uvicorn.access")
    assert access.disabled
    assert not access.isEnabledFor(logging.INFO)


def test_a_logged_traceback_has_its_message_redacted() -> None:
    try:
        raise ValueError(
            f"duplicate key (email)=({EMAIL}), phone +91 98765 43210, password={PASSWORD}"
        )
    except ValueError:
        record = logging.getLogger("wingz.errors").makeRecord(
            "wingz.errors",
            logging.ERROR,
            __file__,
            1,
            "unhandled_error",
            (),
            __import__("sys").exc_info(),
        )
    line = json.loads(JsonFormatter().format(record))
    assert "ValueError" in line["exc"] and "Traceback" in line["exc"]
    for private in (EMAIL, "98765", PASSWORD):
        assert private not in line["exc"]


def test_redaction_keeps_ids_and_dates() -> None:
    request_id = str(uuid.uuid4())
    text = redact_text(f"student {request_id} at 2026-12-23 10:11:12 failed, line 1234")
    assert text == f"student {request_id} at 2026-12-23 10:11:12 failed, line 1234"
    assert redact_text("postgresql://wingz_api:pw123@db.example.com:5432/postgres") == (
        "postgresql://[dsn]@db.example.com:5432/postgres"
    )
    token = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl"
    assert token not in redact_text(f"token was {token}")
    assert token not in redact_text(f"Authorization: Bearer {token}")
