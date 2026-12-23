"""Error tracking with Sentry (decision 33). Off until SENTRY_DSN is set.

Without a DSN the SDK is never imported and nothing leaves the server.

With one, only unexpected errors are reported: the exceptions that end as a
500 (`unhandled_error` in app.core.errors). Refusals (4xx), rate limits and
"the AI is busy" are answers, not errors, and are never sent.

What a report holds is built here rather than left to the SDK:

- the exception's type, its message with emails, phone numbers, tokens, keys
  and passwords removed, and the stack (file, function, line; no local
  variables);
- the user id and role, the request id, the method, the route template
  (`/admin/students/{student_id}`, never the address) and the status.

It never holds a request body, a cookie, a header, a query string, a name, an
email, a phone number, an IP address, SQL parameters or anything said to or by
the AI. None of the SDK's integrations are switched on, so it records no
breadcrumbs of database queries or outgoing HTTP calls, and `scrub_event`
rebuilds every event from an allow-list as the last step before sending.
"""

from __future__ import annotations

import atexit
import logging
from contextvars import ContextVar
from typing import TYPE_CHECKING, Any

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.config import Settings
from app.core.logging import redact_text

# The SDK is imported inside the functions that need it, never at module level:
# with no DSN it must not be loaded at all.

if TYPE_CHECKING:
    from sentry_sdk.transport import Transport

# Log events that are reported. Each is an exception nobody planned for.
REPORTED_EVENTS = frozenset({"unhandled_error", "outbox_loop_failed"})

_TAGS = ("request_id", "route", "method", "status", "role", "log_event", "error_type")
_CONTEXTS = ("trace", "runtime", "os")
_FRAME_KEYS = (
    "filename",
    "function",
    "module",
    "lineno",
    "colno",
    "in_app",
    "pre_context",
    "context_line",
    "post_context",
)
_SPAN_ATTRIBUTES = (
    "http.request.method",
    "http.route",
    "http.response.status_code",
    "sentry.environment",
    "sentry.release",
    "sentry.origin",
    "sentry.op",
    "sentry.platform",
    "sentry.sdk.name",
    "sentry.sdk.version",
    "sentry.segment.id",
    "sentry.segment.name",
    "sentry.segment.name.source",
    "sentry.trace_lifecycle",
)

# Nothing is collected by the SDK on its own.
_COLLECT_NOTHING: dict[str, Any] = {
    "user_info": False,
    "cookies": {"mode": "off"},
    "http_headers": {"request": {"mode": "off"}},
    "http_bodies": [],
    "url_query_params": {"mode": "off"},
    "graphql": {"document": False, "variables": False},
    "gen_ai": {"inputs": False, "outputs": False},
    "mcp": {"inputs": False, "outputs": False},
    "database_query_data": False,
    "queues": False,
    "stack_frame_variables": False,
}

# The request being served, for the report. Set by ErrorTrackingMiddleware and
# deliberately not reset: the handler that logs an unhandled error runs outside
# the middleware, in the same task. Each request has its own task.
_request_scope: ContextVar[Scope | None] = ContextVar("wingz_error_tracking_scope", default=None)

# Tests replace the network transport with one that keeps what it is given.
_transport: type[Transport] | None = None
_handler: logging.Handler | None = None
_flush_registered = False


def _flush_at_exit() -> None:
    if _handler is not None:
        import sentry_sdk  # noqa: PLC0415

        sentry_sdk.flush(timeout=2)


def _is_refusal(exc: BaseException | None) -> bool:
    """An answer the API chose to give (4xx, rate limit, "busy"), not a fault."""
    from fastapi.exceptions import RequestValidationError  # noqa: PLC0415
    from starlette.exceptions import HTTPException  # noqa: PLC0415

    from app.core.errors import AppError, BodyTooLargeError  # noqa: PLC0415

    return isinstance(exc, AppError | HTTPException | RequestValidationError | BodyTooLargeError)


def _scrub_exception(value: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {
        "type": value.get("type"),
        "module": value.get("module"),
        "value": redact_text(str(value.get("value") or ""))[:1000],
    }
    if isinstance(value.get("mechanism"), dict):
        out["mechanism"] = {
            k: v for k, v in value["mechanism"].items() if isinstance(v, str | int | bool)
        }
    frames = (value.get("stacktrace") or {}).get("frames") or []
    # No local variables, and no absolute path (it names the machine's folders).
    out["stacktrace"] = {
        "frames": [{k: f[k] for k in _FRAME_KEYS if k in f} for f in frames if isinstance(f, dict)]
    }
    return out


def scrub_event(event: dict[str, Any], hint: dict[str, Any]) -> dict[str, Any] | None:
    """Sentry's `before_send`: the last step before an error report leaves.

    Returns a new event holding only what the module docstring lists, or None
    to send nothing. It keeps by allow-list, so a field a later SDK version or
    integration adds is dropped until someone decides it is safe.
    """
    exc_info = hint.get("exc_info")
    if exc_info and _is_refusal(exc_info[1]):
        return None

    out: dict[str, Any] = {
        k: event[k]
        for k in (
            "event_id",
            "timestamp",
            "level",
            "platform",
            "release",
            "environment",
            "server_name",
            "sdk",
            "fingerprint",
        )
        if k in event
    }

    values = (event.get("exception") or {}).get("values") or []
    if values:
        out["exception"] = {"values": [_scrub_exception(v) for v in values if isinstance(v, dict)]}
    message = event.get("message") or (event.get("logentry") or {}).get("message")
    if isinstance(message, str):
        # The template only: its parameters are dropped.
        out["message"] = redact_text(message)[:1000]

    tags = event.get("tags") or {}
    if isinstance(tags, list):
        tags = dict(tags)
    out["tags"] = {k: str(tags[k]) for k in _TAGS if tags.get(k) is not None}

    user_id = (event.get("user") or {}).get("id")
    if user_id:
        out["user"] = {"id": str(user_id)}

    contexts = event.get("contexts") or {}
    out["contexts"] = {k: contexts[k] for k in _CONTEXTS if k in contexts}

    # The name of the request is "GET /route/{template}", set by us. Anything
    # else (an address the SDK worked out for itself) is dropped.
    route, method = out["tags"].get("route"), out["tags"].get("method")
    if route and method:
        out["transaction"] = f"{method} {route}"
        out["request"] = {"method": method}
    return out


def scrub_span(span: dict[str, Any], hint: dict[str, Any]) -> dict[str, Any] | None:
    """Sentry's `before_send_span`: a request timing holds a method, a route template
    and a status, nothing else."""
    attributes = span.get("attributes") or {}
    span["attributes"] = {k: attributes[k] for k in _SPAN_ATTRIBUTES if k in attributes}
    return span


def _request_tags(scope: Scope | None) -> tuple[dict[str, str], str | None]:
    if scope is None:
        return {}, None
    state = scope.get("state") or {}
    tags = {
        "request_id": state.get("request_id"),
        "role": state.get("role"),
        "method": scope.get("method"),
        "route": getattr(scope.get("route"), "path", None) or "unmatched",
    }
    return {k: str(v) for k, v in tags.items() if v}, state.get("user_id")


class _ReportHandler(logging.Handler):
    """Turns the log line of an unexpected error into a report."""

    def emit(self, record: logging.LogRecord) -> None:
        event = getattr(record, "event", None)
        if event not in REPORTED_EVENTS:
            return
        try:
            import sentry_sdk  # noqa: PLC0415

            exc = record.exc_info[1] if record.exc_info else None
            tags, user_id = _request_tags(_request_scope.get() if exc is not None else None)
            tags["log_event"] = str(event)
            with sentry_sdk.new_scope() as scope:
                scope.clear()
                scope.set_tags(tags)
                if user_id:
                    scope.set_user({"id": str(user_id)})
                if exc is not None:
                    scope.set_tag("status", "500")
                    sentry_sdk.capture_exception(exc)
                else:
                    # A background job logs the type of what went wrong, never its text.
                    scope.set_tag("error_type", str(getattr(record, "error", "")))
                    sentry_sdk.capture_message(str(event), level="error")
        except Exception:
            # Reporting an error must never cause one.
            self.handleError(record)


class ErrorTrackingMiddleware:
    """Remembers which request is being served, and times it when tracing is on.

    Installed only when error tracking is on.
    """

    def __init__(self, app: ASGIApp, traced: bool = False) -> None:
        self.app = app
        self.traced = traced

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        _request_scope.set(scope)
        if not self.traced:
            await self.app(scope, receive, send)
            return

        import sentry_sdk  # noqa: PLC0415

        status = 500

        async def send_wrapper(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        method = scope["method"]
        with sentry_sdk.start_span(name=method) as span:
            try:
                await self.app(scope, receive, send_wrapper)
            finally:
                route = getattr(scope.get("route"), "path", None) or "unmatched"
                span.name = f"{method} {route}"
                span.set_attributes(
                    {
                        "sentry.op": "http.server",
                        "http.request.method": method,
                        "http.route": route,
                        "http.response.status_code": status,
                    }
                )


def init_error_tracking(settings: Settings) -> bool:
    """Start error tracking if SENTRY_DSN is set. Returns whether it is on."""
    global _handler, _flush_registered  # noqa: PLW0603
    dsn = settings.sentry_dsn.get_secret_value().strip() if settings.sentry_dsn else ""
    if not dsn:
        return False

    import sentry_sdk  # noqa: PLC0415

    rate = settings.sentry_traces_sample_rate
    sentry_sdk.init(
        dsn=dsn,
        environment=settings.sentry_environment or settings.environment,
        release=settings.sentry_release or None,
        # A fixed name: the host name can identify a machine.
        server_name="wingz-api",
        transport=_transport,
        # No integrations: nothing is captured or recorded except by this module.
        default_integrations=False,
        auto_enabling_integrations=False,
        integrations=[],
        data_collection=_COLLECT_NOTHING,  # type: ignore[arg-type]
        max_breadcrumbs=0,
        before_breadcrumb=lambda crumb, hint: None,
        before_send=scrub_event,  # type: ignore[arg-type]
        before_send_span=scrub_span,  # type: ignore[arg-type]
        traces_sample_rate=rate if rate > 0 else None,
        attach_stacktrace=False,
        auto_session_tracking=False,
        send_client_reports=False,
        max_request_body_size="never",
        shutdown_timeout=2,
    )

    root = logging.getLogger()
    if _handler is not None:
        root.removeHandler(_handler)
    _handler = _ReportHandler(level=logging.ERROR)
    root.addHandler(_handler)
    if not _flush_registered:
        # An error raised just before the process stops is still sent.
        atexit.register(_flush_at_exit)
        _flush_registered = True
    return True


def shutdown_error_tracking() -> None:
    """Send what is waiting and switch error tracking off again."""
    global _handler  # noqa: PLW0603
    if _handler is None:
        return
    logging.getLogger().removeHandler(_handler)
    _handler = None

    import sentry_sdk  # noqa: PLC0415

    sentry_sdk.get_client().close(timeout=2)
    sentry_sdk.get_global_scope().set_client(None)
