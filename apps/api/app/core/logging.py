"""Structured JSON logs.

Each line is one JSON object. Only identifiers are logged for people (user id,
never name, email or phone). Request bodies, tokens and passwords are never logged.
"""

from __future__ import annotations

import json
import logging
import re
import sys
from datetime import UTC, datetime
from typing import Any

_STANDARD_ATTRS = frozenset(logging.makeLogRecord({}).__dict__) | {"message", "asctime", "taskName"}


_UUID = r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
_SENSITIVE = re.compile(
    "|".join(
        (
            # Ids and dates are not personal and are what an error is traced by: kept.
            rf"(?P<keep>\b{_UUID}\b|\b\d{{4}}-\d\d-\d\d(?:[ T]\d\d:\d\d(?::\d\d(?:\.\d+)?)?)?)",
            # user:password in a connection string.
            r"(?P<dsn>(?<=://)[^\s/@:]+:[^\s/@]+(?=@))",
            r"(?P<email>[\w.+-]+@[\w-]+(?:\.[\w-]+)+)",
            r"(?P<jwt>\beyJ[\w-]{5,}\.[\w-]{5,}(?:\.[\w-]*)?)",
            r"(?P<bearer>(?i:bearer|basic)\s+[\w.~+/=-]{8,})",
            # password=..., "token": "...", api_key: ...
            r"(?P<pair>(?i:password|passwd|pwd|secret|token|api[_-]?key|authorization|cookie)"
            r"\w*[\"']?\s*[:=]\s*(?:\"[^\"]*\"|'[^']*'|[^\s,;&)}\]]+))",
            r"(?P<key>\b(?:sk|pk|rk|gsk|re|whsec|sb_secret|sb_publishable|sbp|AIza|AKIA)"
            r"[_-]?[\w-]{16,})",
            # Long and mixed letters and digits: a key or a hash, not a name.
            r"(?P<long>\b(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{32,}\b)",
            # Phone-like: eight or more digits, with the usual separators.
            r"(?P<phone>(?<![\w.])\+?\(?\d(?:[ \t().\-/]{0,2}\d){7,}(?!\w))",
        )
    ),
    re.UNICODE,
)


def redact_text(text: str) -> str:
    """Remove what must not reach a log line or an error report from free text.

    Emails, phone-like numbers, signed tokens, keys, passwords in `key=value`
    form and the credentials of a connection string. An exception's message
    can quote any of these (a database error quotes the value it refused).
    """

    def replace(match: re.Match[str]) -> str:
        kind = match.lastgroup
        if kind == "keep":
            return match.group()
        if kind == "pair":
            name = re.match(r"\w+", match.group())
            return f"{name.group() if name else 'secret'}=[redacted]"
        return f"[{kind}]"

    return _SENSITIVE.sub(replace, text)


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "ts": datetime.fromtimestamp(record.created, UTC).isoformat(timespec="milliseconds"),
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
        }
        for key, value in record.__dict__.items():
            if key not in _STANDARD_ATTRS and not key.startswith("_"):
                payload[key] = value
        if record.exc_info:
            # A traceback ends with the exception's message, which can quote data.
            payload["exc"] = redact_text(self.formatException(record.exc_info))
        return json.dumps(payload, default=str)


def configure_logging(level: str) -> None:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger()
    root.handlers[:] = [handler]
    root.setLevel(level)
    # uvicorn's own access log would duplicate ours and include query strings.
    logging.getLogger("uvicorn.access").disabled = True
    # The HTTP client logs the full address of every call it makes at INFO.
    for name in ("httpx", "httpcore"):
        logging.getLogger(name).setLevel(max(logging.WARNING, root.level))
    for name in ("uvicorn", "uvicorn.error"):
        logging.getLogger(name).handlers[:] = []
        logging.getLogger(name).propagate = True
