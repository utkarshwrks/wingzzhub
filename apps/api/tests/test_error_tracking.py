"""Error tracking: off without a DSN; with one, only unexpected errors are
reported and a report holds nothing personal.

Nothing is sent anywhere: the SDK's network transport is replaced by one that
keeps what it is given.
"""

from __future__ import annotations

import json
import logging
import subprocess
import sys
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any, ClassVar

import asyncpg
import httpx
import pytest_asyncio
from fastapi import FastAPI, Request
from sentry_sdk.envelope import Envelope
from sentry_sdk.transport import Transport

from app.auth.context import CtxDep
from app.core import error_tracking
from app.core.config import Settings
from app.core.errors import rate_limited, unavailable
from app.main import create_app
from tests.conftest import Database, FakeAuthAdmin, FakeStorage, World, make_settings

DSN = "https://public-key@o0.ingest.sentry.invalid/1"
EMAIL = "priya.private@example.com"
PHONE = "+91 98765 43210"
PASSWORD = "hunter2-Passw0rd!"
QUERY_SECRET = "search-for-rahul-verma"


class KeepingTransport(Transport):
    """Keeps every envelope instead of sending it."""

    kept: ClassVar[list[Envelope]] = []

    def capture_envelope(self, envelope: Envelope) -> None:
        KeepingTransport.kept.append(envelope)


def sent(kind: str = "event") -> list[dict[str, Any]]:
    items = [i for e in KeepingTransport.kept for i in e.items if i.headers.get("type") == kind]
    return [json.loads(i.get_bytes()) for i in items]


def everything_sent() -> str:
    return "\n".join(i.get_bytes().decode() for e in KeepingTransport.kept for i in e.items)


@pytest_asyncio.fixture(scope="module")
async def tracked_app(database: Database, admin_db: asyncpg.Pool[Any]) -> AsyncIterator[FastAPI]:
    """The API with error tracking on, plus routes that fail in known ways."""
    error_tracking._transport = KeepingTransport
    root = logging.getLogger()
    handlers, level = root.handlers[:], root.level
    application = create_app(
        make_settings(database, sentry_dsn=DSN, sentry_traces_sample_rate=1.0, sentry_release="r1")
    )
    application.state.auth_admin = FakeAuthAdmin(admin_db)
    application.state.storage = FakeStorage()

    async def boom(request: Request) -> None:
        body = await request.json()
        token = request.headers["authorization"]
        raise RuntimeError(
            f"could not save {body['email']} ({body['phone']}), password={body['password']}, "
            f"sent {token}"
        )

    async def database_fault() -> None:
        raise asyncpg.exceptions.UndefinedTableError(f"no table for {EMAIL}")

    async def limited() -> None:
        raise rate_limited(5)

    async def busy() -> None:
        raise unavailable("ai_busy", "The AI is busy. Please try again in a minute.")

    application.add_api_route("/api/v1/test/boom/{item_id}", boom, methods=["POST"])
    application.add_api_route("/api/v1/test/database", database_fault, methods=["GET"])
    application.add_api_route("/api/v1/test/limited", limited, methods=["GET"])
    application.add_api_route("/api/v1/test/busy", busy, methods=["GET"])
    try:
        async with application.router.lifespan_context(application):
            yield application
    finally:
        error_tracking.shutdown_error_tracking()
        error_tracking._transport = None
        root.handlers[:] = handlers
        root.setLevel(level)


@pytest_asyncio.fixture
async def tracked(tracked_app: FastAPI) -> AsyncIterator[httpx.AsyncClient]:
    KeepingTransport.kept.clear()
    transport = httpx.ASGITransport(app=tracked_app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://api.test") as c:
        yield c


async def test_a_crash_is_reported_once_with_nothing_personal(
    tracked: httpx.AsyncClient, world: World
) -> None:
    import sentry_sdk

    student = await world.student()
    # The caller is known by the time the route fails.
    await tracked.get("/api/v1/me", headers=student.headers)
    KeepingTransport.kept.clear()

    response = await tracked.post(
        "/api/v1/test/boom/12345",
        params={"q": QUERY_SECRET, "email": EMAIL},
        json={"email": EMAIL, "phone": PHONE, "password": PASSWORD},
        headers={
            **student.headers,
            "Cookie": "sb-access-token=cookie-secret-value",
            "X-Request-ID": "request-id-for-this-test",
            "User-Agent": "PrivateBrowser/1.0",
        },
    )
    assert response.status_code == 500
    assert response.json()["error"]["request_id"] == "request-id-for-this-test"
    sentry_sdk.flush()

    events = sent()
    assert len(events) == 1
    event = events[0]
    error = event["exception"]["values"][-1]
    assert error["type"] == "RuntimeError"
    assert error["value"].startswith("could not save [email]")
    assert all("vars" not in f and "abs_path" not in f for f in error["stacktrace"]["frames"])
    assert event["tags"] == {
        "request_id": "request-id-for-this-test",
        "route": "/api/v1/test/boom/{item_id}",
        "method": "POST",
        "status": "500",
        "log_event": "unhandled_error",
    }
    assert event["transaction"] == "POST /api/v1/test/boom/{item_id}"
    assert event["request"] == {"method": "POST"}
    assert event["environment"] == "test" and event["release"] == "r1"
    assert event["server_name"] == "wingz-api"
    assert "user" not in event  # this test route does not sign anyone in
    assert set(event) <= {
        "event_id", "timestamp", "level", "platform", "release", "environment", "server_name",
        "sdk", "exception", "tags", "contexts", "transaction", "request",
    }  # fmt: skip

    everything = everything_sent()
    for private in (
        EMAIL, "priya", PHONE, "98765", PASSWORD, "hunter2", student.token, "Bearer",
        "eyJ", QUERY_SECRET, "cookie-secret-value", "PrivateBrowser", student.email,
        student.device_id, "12345", "127.0.0.1",
    ):  # fmt: skip
        assert private not in everything, private


async def test_a_report_names_the_signed_in_user_by_id_only(
    tracked: httpx.AsyncClient, tracked_app: FastAPI, world: World
) -> None:
    import sentry_sdk

    async def fails_signed_in(ctx: CtxDep) -> None:
        raise ValueError(f"{ctx.principal.email} {ctx.principal.full_name}")

    tracked_app.add_api_route("/api/v1/test/signed-in", fails_signed_in, methods=["GET"])
    student = await world.user("student", full_name="Zubeida Uniquename")
    response = await tracked.get("/api/v1/test/signed-in", headers=student.headers)
    assert response.status_code == 500
    sentry_sdk.flush()

    (event,) = sent()
    assert event["user"] == {"id": str(student.id)}
    assert student.email not in everything_sent()


async def test_a_database_fault_answered_with_500_is_reported(tracked: httpx.AsyncClient) -> None:
    import sentry_sdk

    response = await tracked.get("/api/v1/test/database")
    assert response.status_code == 500
    sentry_sdk.flush()
    (event,) = sent()
    assert event["exception"]["values"][-1]["type"] == "UndefinedTableError"
    assert EMAIL not in everything_sent()


async def test_a_failed_background_job_is_reported_by_its_type_only(
    tracked: httpx.AsyncClient,
) -> None:
    import sentry_sdk

    logging.getLogger("wingz.outbox").error(
        "outbox_loop_failed", extra={"event": "outbox_loop_failed", "error": "ConnectionError"}
    )
    # Other error lines are not reports: they are expected failures of something outside.
    logging.getLogger("wingz.storage").error(
        "storage_error", extra={"event": "storage_error", "operation": "head", "code": "503"}
    )
    sentry_sdk.flush()
    (event,) = sent()
    assert event["message"] == "outbox_loop_failed"
    assert event["tags"] == {"log_event": "outbox_loop_failed", "error_type": "ConnectionError"}
    assert "user" not in event and "request" not in event


async def test_refusals_are_not_reported(tracked: httpx.AsyncClient, world: World) -> None:
    import sentry_sdk

    student = await world.student()
    statuses = [
        (await tracked.get("/api/v1/nothing-here")).status_code,
        (await tracked.get("/api/v1/me")).status_code,
        (await tracked.get("/api/v1/admin/overview", headers=student.headers)).status_code,
        (
            await tracked.get(
                "/api/v1/admin/students", params={"limit": "many"}, headers=student.headers
            )
        ).status_code,
        (
            await tracked.patch("/api/v1/me", json={"full_name": 7}, headers=student.headers)
        ).status_code,
        (await tracked.get("/api/v1/test/limited")).status_code,
        (await tracked.get("/api/v1/test/busy")).status_code,
    ]
    assert statuses[:3] == [404, 401, 403]
    assert 422 in statuses[3:5]
    assert statuses[5:] == [429, 503]
    sentry_sdk.flush()
    assert sent() == []


async def test_request_timings_hold_the_route_template_only(
    tracked: httpx.AsyncClient, world: World
) -> None:
    import sentry_sdk

    student = await world.student()
    await tracked.get("/api/v1/me", params={"q": QUERY_SECRET}, headers=student.headers)
    sentry_sdk.flush()
    spans = [s for batch in sent("span") for s in batch["items"]]
    assert [s["name"] for s in spans] == ["GET /me"]
    assert set(spans[0]["attributes"]) <= set(error_tracking._SPAN_ATTRIBUTES)
    assert spans[0]["attributes"]["http.response.status_code"]["value"] == 200
    everything = everything_sent()
    for private in (QUERY_SECRET, student.token, student.email, str(student.id)):
        assert private not in everything


def test_the_scrubber_keeps_only_what_is_listed() -> None:
    """Whatever an SDK version or integration adds to an event is dropped."""
    event = {
        "event_id": "e1",
        "level": "error",
        "exception": {
            "values": [
                {
                    "type": "ValueError",
                    "value": f"bad value for {EMAIL}, call {PHONE}, key gsk_abcdefghij1234567890",
                    "stacktrace": {
                        "frames": [
                            {
                                "filename": "app/x.py",
                                "abs_path": "/Users/someone/app/x.py",
                                "function": "f",
                                "lineno": 3,
                                "vars": {"password": PASSWORD},
                            }
                        ]
                    },
                }
            ]
        },
        "request": {
            "url": "http://api.test/api/v1/admin/students",
            "query_string": f"q={QUERY_SECRET}",
            "data": {"password": PASSWORD},
            "cookies": {"session": "cookie-secret-value"},
            "headers": {"Authorization": "Bearer abc.def.ghi", "X-Forwarded-For": "203.0.113.9"},
            "env": {"REMOTE_ADDR": "203.0.113.9"},
        },
        "user": {
            "id": "u-1",
            "email": EMAIL,
            "username": "Priya",
            "ip_address": "203.0.113.9",
            "phone": PHONE,
        },
        "breadcrumbs": {"values": [{"message": f"select * from t where email = '{EMAIL}'"}]},
        "extra": {"prompt": "Tell me about yourself", "sql_params": [EMAIL]},
        "contexts": {"trace": {"trace_id": "t"}, "ai": {"answer": "I am Priya"}},
        "tags": {"route": "/admin/students", "method": "GET", "email": EMAIL, "role": "admin"},
        "modules": {"x": "1"},
        "transaction": f"/api/v1/admin/students?q={QUERY_SECRET}",
    }
    scrubbed = error_tracking.scrub_event(event, {})
    assert scrubbed is not None
    text = json.dumps(scrubbed)
    for private in (
        EMAIL, "98765", PASSWORD, QUERY_SECRET, "cookie-secret-value", "abc.def.ghi", "203.0.113.9",
        "Priya", "gsk_", "Tell me about yourself", "/Users/someone", "select",
    ):  # fmt: skip
        assert private not in text, private
    assert scrubbed["user"] == {"id": "u-1"}
    assert scrubbed["tags"] == {"route": "/admin/students", "method": "GET", "role": "admin"}
    assert scrubbed["transaction"] == "GET /admin/students"
    assert scrubbed["request"] == {"method": "GET"}
    assert scrubbed["contexts"] == {"trace": {"trace_id": "t"}}
    assert scrubbed["exception"]["values"][0]["value"] == (
        "bad value for [email], call [phone], key [key]"
    )


def test_the_scrubber_drops_planned_refusals() -> None:
    for exc in (rate_limited(3), unavailable("ai_busy", "Busy.")):
        hint = {"exc_info": (type(exc), exc, None)}
        assert error_tracking.scrub_event({"level": "error"}, hint) is None


def test_without_a_dsn_nothing_is_started(database: Database) -> None:
    settings: Settings = make_settings(database)
    assert settings.sentry_dsn is None and settings.sentry_traces_sample_rate == 0
    assert error_tracking.init_error_tracking(settings) is False
    assert error_tracking.init_error_tracking(make_settings(database, sentry_dsn="  ")) is False


def test_without_a_dsn_the_sdk_is_never_imported() -> None:
    code = """
import sys
from app.core.config import Settings
from app.main import create_app
settings = Settings(
    _env_file=None, environment="test", database_url="postgresql://u:p@localhost/none",
    supabase_url="http://supabase.test", supabase_secret_key="k", supabase_jwt_secret="s" * 40,
    media_signing_key="m" * 48,
)
app = create_app(settings)
names = [type(m.cls).__name__ + ":" + getattr(m.cls, "__name__", "") for m in app.user_middleware]
assert not any("ErrorTracking" in n for n in names), names
assert "sentry_sdk" not in sys.modules, "the SDK was imported"
print("ok")
"""
    done = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code],
        cwd=Path(__file__).resolve().parents[1],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    assert done.stdout.strip().endswith("ok")
