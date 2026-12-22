"""Gemini adapter: generateContent with a JSON reply and a JSON Schema.

Off unless `gemini_enabled` is true and a key is set (see registry.py and
docs/DECISIONS.md decision 32: on the free tier Google may use what is sent to
improve its products, with human review, and bars apps likely to be used by
under-18s).

Field names follow Google's generateContent reference as read on 23 Dec 2026
(camelCase). The request carries the instructions, the conversation text and
the output shape: no tools, no cached content, no identifiers of ours.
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

DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"

# Reasons that mean "the safety system refused", for the prompt or the reply.
_BLOCKED = frozenset(
    {"SAFETY", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "RECITATION", "IMAGE_SAFETY"}
)
_MODEL_NAME = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$")
_RETRY_DELAY = re.compile(r"^(\d+(?:\.\d+)?)s$")


class GeminiProvider:
    name = "gemini"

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
        if not _MODEL_NAME.match(model):
            raise ValueError("invalid Gemini model name")
        self.model = model
        self.budget = budget
        # The key travels in a header, never in the URL, so it cannot end up
        # in an access log or an error message.
        self._client = httpx.AsyncClient(
            base_url=base_url.rstrip("/"),
            headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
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
        _, body = split_schema(schema)
        system = "\n\n".join(m.content for m in messages if m.role == "system")
        request: dict[str, Any] = {
            "contents": [
                {"role": "user", "parts": [{"text": m.content}]}
                for m in messages
                if m.role == "user"
            ],
            "generationConfig": {
                "temperature": temperature,
                "maxOutputTokens": max_output_tokens,
                "responseMimeType": "application/json",
                "responseJsonSchema": body,
            },
        }
        if system:
            request["systemInstruction"] = {"parts": [{"text": system}]}
        return request

    async def complete(
        self,
        messages: list[Message],
        schema: dict[str, Any],
        max_output_tokens: int,
        temperature: float,
    ) -> dict[str, Any]:
        payload = self.build_request(messages, schema, max_output_tokens, temperature)
        # UNCONFIRMED DETAIL: the path "models/{model}:generateContent" is the
        # long-standing one; the reference page read for this adapter did not
        # show the URL itself.
        try:
            response = await self._client.post(
                f"/models/{self.model}:generateContent", json=payload
            )
        except httpx.TimeoutException as exc:
            raise AiUnavailable("timeout") from exc
        except httpx.HTTPError as exc:
            raise AiUnavailable("network") from exc

        if response.status_code != 200:
            raise self._error(response)
        return self._parse(response)

    def _error(self, response: httpx.Response) -> Exception:
        """Map a failed call to one of our errors. The body is never kept or passed on."""
        status = response.status_code
        if status == 429:
            return AiRateLimited(self._retry_after(response))
        if status in (401, 403):
            logger.error(
                "ai_auth_failed",
                extra={"event": "ai_auth_failed", "provider": self.name, "status": status},
            )
            return AiUnavailable("auth")
        if status == 400:
            logger.error(
                "ai_request_rejected",
                extra={"event": "ai_request_rejected", "provider": self.name, "model": self.model},
            )
            return AiUnavailable("rejected")
        return AiUnavailable(f"http_{status}")

    @staticmethod
    def _retry_after(response: httpx.Response) -> int | None:
        """Gemini documents no Retry-After header; use one if it is there.

        UNCONFIRMED DETAIL: some 429 bodies carry a google.rpc.RetryInfo
        detail with `retryDelay` ("23s"). It is read when present and ignored
        otherwise.
        """
        header = response.headers.get("retry-after")
        if header and header.strip().isdigit():
            return int(header.strip()) + 1
        try:
            details = response.json()["error"]["details"]
            for detail in details:
                match = _RETRY_DELAY.match(str(detail.get("retryDelay", "")))
                if match:
                    return int(float(match.group(1))) + 1
        except (ValueError, KeyError, TypeError, AttributeError):
            return None
        return None

    @staticmethod
    def _parse(response: httpx.Response) -> dict[str, Any]:
        try:
            data = response.json()
        except ValueError as exc:
            raise AiBadOutput("unexpected_response") from exc
        if not isinstance(data, dict):
            raise AiBadOutput("unexpected_response")

        feedback = data.get("promptFeedback")
        if isinstance(feedback, dict) and feedback.get("blockReason"):
            raise AiBlocked("prompt_blocked")

        candidates = data.get("candidates")
        if (
            not isinstance(candidates, list)
            or not candidates
            or not isinstance(candidates[0], dict)
        ):
            raise AiBadOutput("no_candidate")
        candidate = candidates[0]
        finish = candidate.get("finishReason")
        if finish in _BLOCKED:
            raise AiBlocked("reply_blocked")
        if finish == "MAX_TOKENS":
            raise AiBadOutput("cut_off")

        content = candidate.get("content")
        parts = content.get("parts") if isinstance(content, dict) else None
        if not isinstance(parts, list):
            raise AiBadOutput("empty_reply")
        text = "".join(
            part["text"]
            for part in parts
            if isinstance(part, dict)
            and isinstance(part.get("text"), str)
            and not part.get("thought")
        )
        if not text.strip():
            raise AiBadOutput("empty_reply")
        try:
            parsed = json.loads(text)
        except ValueError as exc:
            raise AiBadOutput("not_json") from exc
        if not isinstance(parsed, dict):
            raise AiBadOutput("not_an_object")
        return parsed
