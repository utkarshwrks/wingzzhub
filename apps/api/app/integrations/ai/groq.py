"""Groq adapter: OpenAI-compatible chat completions with a strict JSON shape.

Request and response fields follow Groq's API reference, structured-outputs,
reasoning, rate-limits and errors pages as read on 23 Dec 2026. The request
carries the instructions, the conversation text and the output shape. It has
no `user` field, no tools and no identifiers of ours.
"""

from __future__ import annotations

import json
import logging
import re
from typing import Any

import httpx

from app.integrations.ai.base import (
    AiBadOutput,
    AiBlocked,
    AiRateLimited,
    AiUnavailable,
    Budget,
    Message,
    split_schema,
)

logger = logging.getLogger("wingz.ai")

DEFAULT_BASE_URL = "https://api.groq.com/openai/v1"

# Stop this many requests short of the daily limit the provider reports, and
# when fewer than this many tokens are left in the minute.
_RESERVE_REQUESTS = 1
_RESERVE_TOKENS = 1500

# "2m59.56s", "7.66s", "1h2m3s", "250ms"
_DURATION_PART = re.compile(r"(\d+(?:\.\d+)?)(ms|h|m|s)")
_UNIT_SECONDS = {"h": 3600.0, "m": 60.0, "s": 1.0, "ms": 0.001}


def parse_duration(value: str | None) -> float | None:
    """Seconds from a header such as "2m59.56s" or "12". None when it cannot be read."""
    if not value:
        return None
    text = value.strip().lower()
    try:
        return max(0.0, float(text))
    except ValueError:
        pass
    parts = _DURATION_PART.findall(text)
    if not parts or "".join(number + unit for number, unit in parts) != text:
        return None
    return sum(float(number) * _UNIT_SECONDS[unit] for number, unit in parts)


def _int_header(headers: httpx.Headers, name: str) -> int | None:
    try:
        return int(float(headers[name]))
    except (KeyError, ValueError):
        return None


class GroqProvider:
    name = "groq"

    def __init__(
        self,
        api_key: str,
        model: str,
        budget: Budget,
        *,
        base_url: str = DEFAULT_BASE_URL,
        timeout_seconds: float = 20.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.model = model
        self.budget = budget
        self._client = httpx.AsyncClient(
            base_url=base_url.rstrip("/"),
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            timeout=httpx.Timeout(timeout_seconds, connect=min(5.0, timeout_seconds)),
            transport=transport,
        )

    async def aclose(self) -> None:
        await self._client.aclose()

    def build_request(
        self,
        messages: list[Message],
        schema: dict[str, Any],
        max_output_tokens: int,
        temperature: float,
    ) -> dict[str, Any]:
        """The whole request body. Nothing else is sent."""
        name, body = split_schema(schema)
        return {
            "model": self.model,
            "messages": [{"role": m.role, "content": m.content} for m in messages],
            "temperature": temperature,
            "max_completion_tokens": max_output_tokens,
            "response_format": {
                "type": "json_schema",
                "json_schema": {"name": name, "strict": True, "schema": body},
            },
            # The gpt-oss models reason before answering. Keep it short and
            # keep the reasoning text out of the reply: it is never shown.
            "reasoning_effort": "low",
            "include_reasoning": False,
            "stream": False,
        }

    async def complete(
        self,
        messages: list[Message],
        schema: dict[str, Any],
        max_output_tokens: int,
        temperature: float,
    ) -> dict[str, Any]:
        payload = self.build_request(messages, schema, max_output_tokens, temperature)
        try:
            response = await self._client.post("/chat/completions", json=payload)
        except httpx.TimeoutException as exc:
            raise AiUnavailable("timeout") from exc
        except httpx.HTTPError as exc:
            raise AiUnavailable("network") from exc

        self._observe(response.headers)
        if response.status_code != 200:
            raise self._error(response)
        return self._parse(response)

    def _observe(self, headers: httpx.Headers) -> None:
        """Groq reports what is left: requests for the day, tokens for the minute."""
        requests_left = _int_header(headers, "x-ratelimit-remaining-requests")
        if requests_left is not None and requests_left <= _RESERVE_REQUESTS:
            wait = parse_duration(headers.get("x-ratelimit-reset-requests"))
            self.budget.block(wait if wait is not None else 600.0)
        tokens_left = _int_header(headers, "x-ratelimit-remaining-tokens")
        if tokens_left is not None and tokens_left < _RESERVE_TOKENS:
            wait = parse_duration(headers.get("x-ratelimit-reset-tokens"))
            self.budget.block(wait if wait is not None else 60.0)

    def _error(self, response: httpx.Response) -> Exception:
        """Map a failed call to one of our errors. The body is never kept or passed on."""
        status = response.status_code
        if status == 429:
            wait = parse_duration(response.headers.get("retry-after"))
            return AiRateLimited(int(wait) + 1 if wait is not None else None)
        if status in (401, 403):
            # A wrong or revoked key: nothing the student can do, and worth an alert.
            logger.error(
                "ai_auth_failed",
                extra={"event": "ai_auth_failed", "provider": self.name, "status": status},
            )
            return AiUnavailable("auth")
        if status == 422 or (status == 400 and self._is_schema_mismatch(response)):
            # The model produced something that does not fit the shape.
            return AiBadOutput("schema_mismatch")
        if status == 400:
            logger.error(
                "ai_request_rejected",
                extra={"event": "ai_request_rejected", "provider": self.name, "model": self.model},
            )
            return AiUnavailable("rejected")
        if status == 413:
            return AiUnavailable("too_large")
        return AiUnavailable(f"http_{status}")

    @staticmethod
    def _is_schema_mismatch(response: httpx.Response) -> bool:
        # UNCONFIRMED DETAIL: Groq documents the message "Generated JSON does
        # not match the expected schema" for HTTP 400 but no machine-readable
        # code, so the message is matched here, in this one place.
        try:
            message = str(response.json()["error"]["message"]).lower()
        except (ValueError, KeyError, TypeError):
            return False
        return (
            "does not match the expected schema" in message or "failed to generate json" in message
        )

    @staticmethod
    def _parse(response: httpx.Response) -> dict[str, Any]:
        try:
            choice = response.json()["choices"][0]
            message = choice["message"]
        except (ValueError, KeyError, IndexError, TypeError) as exc:
            raise AiBadOutput("unexpected_response") from exc
        # UNCONFIRMED DETAIL: `finish_reason` values other than "stop" and a
        # `refusal` field are not listed in Groq's reference. They are read
        # here as the OpenAI-compatible format defines them.
        finish = choice.get("finish_reason") if isinstance(choice, dict) else None
        if finish == "content_filter" or (isinstance(message, dict) and message.get("refusal")):
            raise AiBlocked("content_filter")
        if finish == "length":
            raise AiBadOutput("cut_off")
        content = message.get("content") if isinstance(message, dict) else None
        if not isinstance(content, str) or not content.strip():
            raise AiBadOutput("empty_reply")
        try:
            parsed = json.loads(content)
        except ValueError as exc:
            raise AiBadOutput("not_json") from exc
        if not isinstance(parsed, dict):
            raise AiBadOutput("not_an_object")
        return parsed
