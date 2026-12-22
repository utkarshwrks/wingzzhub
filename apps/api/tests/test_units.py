"""Unit tests for the small building blocks, and for limits and configuration."""

from __future__ import annotations

import json
import logging
import uuid
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from pydantic import ValidationError

from app.core.logging import JsonFormatter
from app.core.media_tokens import MediaTokenError, MediaTokenSigner
from app.core.ratelimit import RateLimiter
from app.modules.admin_students import generate_password
from tests.conftest import Database, World, make_settings


class Clock:
    def __init__(self, now: float = 1_000_000.0) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now


# --- rate limiter ---------------------------------------------------------------


def test_rate_limiter_allows_up_to_the_limit_then_blocks() -> None:
    clock = Clock()
    limiter = RateLimiter(3, 60, clock=clock)
    assert [limiter.hit("a")[0] for _ in range(4)] == [True, True, True, False]
    assert limiter.hit("b")[0] is True  # keys are independent


def test_rate_limiter_resets_in_the_next_window() -> None:
    clock = Clock()
    limiter = RateLimiter(1, 60, clock=clock)
    assert limiter.hit("a")[0] is True
    allowed, retry_after = limiter.hit("a")
    assert allowed is False
    assert 1 <= retry_after <= 61
    clock.now += 61
    assert limiter.hit("a")[0] is True


def test_rate_limiter_does_not_grow_without_bound() -> None:
    clock = Clock()
    limiter = RateLimiter(5, 60, clock=clock, max_keys=100)
    for i in range(150):
        limiter.hit(f"k{i}")
    clock.now += 120
    limiter.hit("fresh")
    for i in range(150):
        limiter.hit(f"n{i}")
    assert len(limiter._hits) <= 152


async def test_per_user_limit_returns_429(
    app: FastAPI, client: httpx.AsyncClient, world: World
) -> None:
    user = await world.user()
    app.state.user_limiter.limit = 2
    try:
        codes = [
            (await client.get("/api/v1/me", headers=user.headers)).status_code for _ in range(3)
        ]
    finally:
        app.state.user_limiter.limit = 100_000
    assert codes == [200, 200, 429]


async def test_per_ip_limit_returns_429_with_retry_after(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    app.state.ip_limiter.limit = 1
    try:
        await client.get("/api/v1/me")
        limited = await client.get("/api/v1/me")
        health = await client.get("/api/v1/health")
    finally:
        app.state.ip_limiter.limit = 100_000
    assert limited.status_code == 429
    assert limited.json()["error"]["code"] == "rate_limited"
    assert int(limited.headers["retry-after"]) >= 1
    assert health.status_code == 200  # health checks are never limited


async def test_password_change_has_its_own_tight_limit(
    app: FastAPI, client: httpx.AsyncClient, world: World
) -> None:
    user = await world.user()
    app.state.sensitive_limiter.limit = 1
    try:
        body = {"new_password": "long-enough-password-1"}
        first = await client.post("/api/v1/me/password", json=body, headers=user.headers)
        second = await client.post("/api/v1/me/password", json=body, headers=user.headers)
    finally:
        app.state.sensitive_limiter.limit = 100_000
    assert (first.status_code, second.status_code) == (200, 429)


# --- request size -----------------------------------------------------------------


async def test_oversized_request_is_rejected(client: httpx.AsyncClient, world: World) -> None:
    user = await world.user()
    response = await client.patch(
        "/api/v1/me",
        content=b'{"full_name":"' + b"a" * 1_100_000 + b'"}',
        headers={**user.headers, "Content-Type": "application/json"},
    )
    assert response.status_code == 413
    assert response.json()["error"]["code"] == "payload_too_large"


# --- media tokens -----------------------------------------------------------------


def test_media_token_round_trip_and_expiry() -> None:
    clock = Clock()
    signer = MediaTokenSigner("k" * 40, clock=clock)
    asset, user, session = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    token = signer.encode(signer.issue(asset, user, session, 300))

    grant = signer.decode(token)
    assert (grant.asset_id, grant.user_id, grant.session_id) == (asset, user, session)

    clock.now += 301
    with pytest.raises(MediaTokenError, match="expired"):
        signer.decode(token)


def test_media_token_signed_with_another_key_is_rejected() -> None:
    token = MediaTokenSigner("a" * 40).encode(
        MediaTokenSigner("a" * 40).issue(uuid.uuid4(), uuid.uuid4(), uuid.uuid4(), 60)
    )
    with pytest.raises(MediaTokenError, match="bad signature"):
        MediaTokenSigner("b" * 40).decode(token)
    for junk in ("", "abc", "a.b.c", "!!!.???"):
        with pytest.raises(MediaTokenError):
            MediaTokenSigner("a" * 40).decode(junk)


# --- passwords ----------------------------------------------------------------------


def test_generated_passwords_are_random_and_unambiguous() -> None:
    passwords = {generate_password() for _ in range(200)}
    assert len(passwords) == 200
    assert all(len(p) == 14 for p in passwords)
    assert not set("".join(passwords)) & set("0O1lI")


# --- configuration ------------------------------------------------------------------


def test_settings_refuse_the_live_project_outside_production(database: Database) -> None:
    with pytest.raises(ValidationError, match="live project"):
        make_settings(
            database,
            environment="development",
            supabase_url="https://liveprojectref.supabase.co",
            production_supabase_ref="liveprojectref",
        )
    with pytest.raises(ValidationError, match="live project"):
        make_settings(
            database,
            environment="development",
            database_url="postgresql://wingz_api:x@db.liveprojectref.supabase.co:5432/postgres",
            production_supabase_ref="liveprojectref",
        )


def test_production_settings_require_https_and_a_proxy_secret(database: Database) -> None:
    with pytest.raises(ValidationError, match="https"):
        make_settings(database, environment="production", proxy_shared_secret="s" * 32)
    with pytest.raises(ValidationError, match="PROXY_SHARED_SECRET"):
        make_settings(
            database,
            environment="production",
            supabase_url="https://x.supabase.co",
            web_origins="https://app.example.com",
        )
    with pytest.raises(ValidationError):
        make_settings(database, media_signing_key="too-short")


def test_secrets_do_not_appear_when_settings_are_printed(database: Database) -> None:
    settings = make_settings(database)
    text = repr(settings) + str(settings.model_dump())
    for secret in ("test-secret-key", "test-only-password", "m" * 48):
        assert secret not in text


async def test_production_app_has_no_docs_and_sets_hsts(database: Database) -> None:
    from app.main import create_app

    application = create_app(
        make_settings(
            database,
            environment="production",
            supabase_url="https://x.supabase.co",
            web_origins="https://app.example.com",
            proxy_shared_secret="s" * 32,
        )
    )
    transport = httpx.ASGITransport(app=application)
    async with httpx.AsyncClient(transport=transport, base_url="https://api.test") as c:
        assert (await c.get("/api/v1/docs")).status_code == 404
        assert (await c.get("/api/v1/openapi.json")).status_code == 404
        health = await c.get("/api/v1/health")
    assert "max-age" in health.headers["strict-transport-security"]
    assert "frame-ancestors 'none'" in health.headers["content-security-policy"]


# --- client address ---------------------------------------------------------------


def test_forwarded_ip_is_trusted_only_with_the_proxy_secret(database: Database) -> None:
    from starlette.datastructures import Headers

    from app.core.middleware import resolve_client_ip

    settings = make_settings(database, proxy_shared_secret="p" * 32)
    scope: dict[str, Any] = {"client": ("10.0.0.5", 1234)}

    spoofed = Headers({"x-forwarded-for": "1.2.3.4"})
    wrong = Headers({"x-forwarded-for": "1.2.3.4", "x-proxy-secret": "nope"})
    trusted = Headers({"x-forwarded-for": "1.2.3.4, 10.0.0.1", "x-proxy-secret": "p" * 32})
    garbage = Headers({"x-forwarded-for": "<script>", "x-proxy-secret": "p" * 32})

    assert resolve_client_ip(scope, spoofed, settings) == "10.0.0.5"
    assert resolve_client_ip(scope, wrong, settings) == "10.0.0.5"
    assert resolve_client_ip(scope, trusted, settings) == "1.2.3.4"
    assert resolve_client_ip(scope, garbage, settings) == "10.0.0.5"


# --- CORS -------------------------------------------------------------------------


async def test_cors_allows_only_our_origin(client: httpx.AsyncClient) -> None:
    def preflight(origin: str) -> dict[str, str]:
        return {"Origin": origin, "Access-Control-Request-Method": "GET"}

    ours = await client.options("/api/v1/me", headers=preflight("http://localhost:3000"))
    theirs = await client.options("/api/v1/me", headers=preflight("https://evil.example"))
    assert ours.headers.get("access-control-allow-origin") == "http://localhost:3000"
    assert "access-control-allow-origin" not in theirs.headers
    assert "access-control-allow-credentials" not in ours.headers


# --- logging ------------------------------------------------------------------------


def test_log_lines_are_json_with_extra_fields() -> None:
    record = logging.LogRecord("wingz.test", logging.INFO, __file__, 1, "request", None, None)
    record.event = "request"
    record.status = 200
    line = json.loads(JsonFormatter().format(record))
    assert line["msg"] == "request"
    assert line["status"] == 200
    assert line["level"] == "INFO"


async def test_request_log_has_the_route_template_and_no_personal_data(
    client: httpx.AsyncClient, world: World, caplog: pytest.LogCaptureFixture
) -> None:
    user = await world.user(full_name="Private Person")
    with caplog.at_level(logging.INFO, logger="wingz.access"):
        await client.get(
            f"/api/v1/admin/students/{uuid.uuid4()}",
            params={"token": "secret-value"},
            headers=user.headers,
        )
    record = next(r for r in caplog.records if getattr(r, "event", "") == "request")
    line = JsonFormatter().format(record)
    assert json.loads(line)["route"] == "/admin/students/{student_id}"
    assert json.loads(line)["user_id"] == str(user.id)
    for private in (user.email, "Private Person", user.token, "secret-value"):
        assert private not in line


async def test_denied_requests_are_logged(
    client: httpx.AsyncClient, world: World, caplog: pytest.LogCaptureFixture
) -> None:
    student = await world.student()
    with caplog.at_level(logging.WARNING, logger="wingz.auth"):
        await client.get("/api/v1/admin/overview", headers=student.headers)
    denied = [r for r in caplog.records if getattr(r, "event", "") == "permission_denied"]
    assert len(denied) == 1
    assert denied[0].user_id == str(student.id)  # type: ignore[attr-defined]
