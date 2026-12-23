"""Request middleware: request id, size limit, IP rate limit, security headers, access log."""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import logging
import re
import time
import uuid
from typing import Any

from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.config import Settings
from app.core.db import RequestTimings, request_timings
from app.core.errors import BodyTooLargeError, error_json
from app.core.ratelimit import RateLimiter

logger = logging.getLogger("wingz.access")

_REQUEST_ID = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
# Liveness only (an exact match). The readiness check opens a database
# connection, so it is rate limited like everything else.
_UNLIMITED_PATHS = frozenset({"/api/v1/health"})


def resolve_client_ip(scope: Scope, headers: Headers, settings: Settings) -> str:
    """The caller's IP.

    X-Forwarded-For is believed only when the request also carries the secret
    shared with our own web server; otherwise anyone could fake their address
    to dodge rate limits.
    """
    client = scope.get("client")
    direct = client[0] if client else "unknown"
    secret = settings.proxy_shared_secret
    if secret is None:
        return direct
    presented = headers.get("x-proxy-secret", "")
    if not hmac.compare_digest(presented.encode(), secret.get_secret_value().encode()):
        return direct
    forwarded = headers.get("x-forwarded-for", "").split(",")[0].strip()
    try:
        return str(ipaddress.ip_address(forwarded))
    except ValueError:
        return direct


def server_timing(timings: RequestTimings, elapsed_seconds: float) -> str:
    """The Server-Timing header: where one request's time went, in milliseconds.

    `auth` is the token check plus loading the caller (it is part of `db`
    too), `pool` is waiting for a connection, `db` is every statement and its
    description is the number of round trips. Durations and a count only.
    """
    return (
        f"auth;dur={timings.auth_ms:.1f}, "
        f"pool;dur={timings.pool_wait_ms:.1f}, "
        f'db;dur={timings.db_ms:.1f};desc="{timings.db_round_trips} round trips", '
        f"total;dur={elapsed_seconds * 1000:.1f}"
    )


class RequestMiddleware:
    def __init__(self, app: ASGIApp, settings: Settings, ip_limiter: RateLimiter) -> None:
        self.app = app
        self.settings = settings
        self.ip_limiter = ip_limiter
        # The request log carries a keyed hash of the caller's address, not the
        # address: enough to see that many requests came from one place, and to
        # check a known address against the log, without storing it.
        self._ip_key = hashlib.sha256(
            b"wingz-request-log-ip:" + settings.media_signing_key.get_secret_value().encode()
        ).digest()

    def _ip_hash(self, client_ip: str) -> str:
        return hmac.new(self._ip_key, client_ip.encode(), hashlib.sha256).hexdigest()[:16]

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        settings = self.settings
        headers = Headers(scope=scope)
        inbound_id = headers.get("x-request-id", "")
        request_id = inbound_id if _REQUEST_ID.match(inbound_id) else uuid.uuid4().hex
        client_ip = resolve_client_ip(scope, headers, settings)

        state: dict[str, Any] = scope.setdefault("state", {})
        state["request_id"] = request_id
        state["client_ip"] = client_ip
        state["ip_hash"] = self._ip_hash(client_ip)

        started = time.perf_counter()
        status_holder = {"status": 500}
        timings = RequestTimings()
        timings_token = request_timings.set(timings)

        async def send_wrapper(message: Message) -> None:
            if message["type"] == "http.response.start":
                status_holder["status"] = message["status"]
                out = MutableHeaders(scope=message)
                out["X-Request-ID"] = request_id
                out["X-Content-Type-Options"] = "nosniff"
                out["X-Frame-Options"] = "DENY"
                out["Referrer-Policy"] = "no-referrer"
                out["Cross-Origin-Resource-Policy"] = "same-site"
                out["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
                # Where the time went: durations and one count, nothing about
                # the caller or the data. By now the transaction is committed.
                out["Server-Timing"] = server_timing(timings, time.perf_counter() - started)
                if "cache-control" not in out:
                    out["Cache-Control"] = "no-store"
                if settings.is_production:
                    out["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains"
                    out["Content-Security-Policy"] = "default-src 'none'; frame-ancestors 'none'"
            await send(message)

        async def respond(status: int, code: str, message: str, extra: dict[str, str]) -> None:
            response = error_json(status, code, message, request_id, headers=extra or None)
            await response(scope, receive, send_wrapper)

        path: str = scope["path"]
        try:
            # 1. Request size.
            declared = headers.get("content-length")
            if declared is not None and (
                not declared.isdigit() or int(declared) > settings.max_request_bytes
            ):
                await respond(413, "payload_too_large", "The request is too large.", {})
                return

            # 2. No NUL characters in the address. Postgres cannot hold one in
            # text, so a search box or an id carrying one is refused here
            # rather than by the database.
            query: bytes = scope.get("query_string", b"")
            if "\x00" in path or b"%00" in query or b"\x00" in query:
                await respond(422, "invalid_request", "The request is not valid.", {})
                return

            # 3. Per-IP rate limit.
            if path not in _UNLIMITED_PATHS:
                allowed, retry_after = self.ip_limiter.hit(f"ip:{client_ip}")
                if not allowed:
                    await respond(
                        429,
                        "rate_limited",
                        "Too many requests. Please wait a moment and try again.",
                        {"Retry-After": str(retry_after)},
                    )
                    return

            received = 0

            async def receive_wrapper() -> Message:
                nonlocal received
                message = await receive()
                if message["type"] == "http.request":
                    received += len(message.get("body", b""))
                    if received > settings.max_request_bytes:
                        raise BodyTooLargeError
                return message

            await self.app(scope, receive_wrapper, send_wrapper)
        finally:
            request_timings.reset(timings_token)
            route = scope.get("route")
            logger.info(
                "request",
                extra={
                    "event": "request",
                    "request_id": request_id,
                    "method": scope["method"],
                    # The route template, never the raw URL: no ids from query strings,
                    # no tokens. Nothing from the headers or the body either.
                    "route": getattr(route, "path", None) or "unmatched",
                    "status": status_holder["status"],
                    "duration_ms": round((time.perf_counter() - started) * 1000, 1),
                    # Numbers only. Round trips to the database decide how long
                    # a request takes when the database is far away.
                    "db_ms": round(timings.db_ms, 1),
                    "db_round_trips": timings.db_round_trips,
                    "db_statements": timings.db_statements,
                    "pool_wait_ms": round(timings.pool_wait_ms, 1),
                    "auth_ms": round(timings.auth_ms, 1),
                    "user_id": state.get("user_id"),
                    "role": state.get("role"),
                    "ip_hash": self._ip_hash(client_ip),
                },
            )
