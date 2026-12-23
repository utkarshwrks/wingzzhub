"""The model behind one interface.

A provider turns a list of messages and an output shape into one JSON object.
That is all it can do: there are no tools, no function calls and no retrieval
anywhere in this package, so nothing a student types can make the model act.

`AiChain` holds the providers in order of preference for each kind of call,
keeps an academy-wide budget for each one (the free plans are small and shared
by everybody), and falls through to the next provider when one is busy.

What is kept where:

- In the database (through the `CallLedger` a run is given): the number of
  requests per provider, model and day for the whole academy, and each
  person's own count of model calls. These survive a restart and are shared
  by every API process.
- In this process only (`Budget`): requests and tokens in the current minute,
  how long a provider asked us to wait, and a second copy of the daily count.
  With several API processes each keeps its own minute window, so the
  per-minute settings must be divided by the number of processes.

Logging: provider name, model, purpose, outcome and timing only. Prompts,
replies, keys and provider error bodies are never logged or returned.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any, Literal, Protocol

logger = logging.getLogger("wingz.ai")

Purpose = Literal["question", "feedback"]

DEFAULT_RETRY_AFTER = 60
MAX_RETRY_AFTER = 3600


@dataclass(frozen=True)
class Message:
    role: Literal["system", "user"]
    content: str


class AiError(Exception):
    """Base for everything a provider can raise. The message is a short reason for logs."""

    # How many requests of the run a provider accepted before this was raised:
    # every request sent, except those turned away as "too many requests".
    # Zero means the run cost nothing, and only then may a daily use be given
    # back. Set by `AiChain.run`.
    requests_used: int = 0


class AiRateLimited(AiError):
    """The provider said "too many requests" (HTTP 429)."""

    def __init__(self, retry_after: int | None = None) -> None:
        super().__init__("rate_limited")
        self.retry_after = retry_after


class AiUnavailable(AiError):
    """The provider is overloaded, failed, timed out or refused the request."""


class AiBlocked(AiError):
    """The provider's safety filter refused the input or the reply."""


class AiBadOutput(AiError):
    """The reply was not the JSON object that was asked for."""


class AiNotConfigured(AiError):
    """No provider can be used (no key, or a setting forbids it)."""


class AiCallLimit(AiError):
    """The caller has made too many model calls today. Raised by a `CallLedger`."""


class AiBusy(AiError):
    """No provider in the chain could answer right now."""

    def __init__(
        self,
        retry_after: int = DEFAULT_RETRY_AFTER,
        reason: str = "busy",
        requests_used: int = 0,
    ) -> None:
        super().__init__(reason)
        self.retry_after = max(1, min(int(retry_after), MAX_RETRY_AFTER))
        self.reason = reason
        self.requests_used = requests_used


class Budget:
    """An in-process allowance for one provider and model, shared by the whole academy.

    It mirrors the provider's own limits (requests a minute, requests a day,
    tokens a minute) and stops just before them, so the API says "busy" itself
    instead of spending a request to be told so. Counts live in memory, on a
    clock that starts with the process: right for the minute windows of one
    API instance, and corrected by the provider's own rate-limit headers
    whenever a reply carries them. The daily count that matters is the one in
    the database (`CallLedger.claim`); the one here is a second line.
    """

    def __init__(
        self,
        *,
        requests_per_minute: int,
        requests_per_day: int,
        tokens_per_minute: int | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.requests_per_minute = max(0, requests_per_minute)
        self.requests_per_day = max(0, requests_per_day)
        self.tokens_per_minute = tokens_per_minute
        self._clock = clock
        self._minute: tuple[int, int, int] = (-1, 0, 0)  # window, requests, tokens
        self._day: tuple[int, int] = (-1, 0)  # window, requests
        self._blocked_until = 0.0

    def _windows(self) -> tuple[float, int, int]:
        now = self._clock()
        minute, day = int(now // 60), int(now // 86_400)
        if self._minute[0] != minute:
            self._minute = (minute, 0, 0)
        if self._day[0] != day:
            self._day = (day, 0)
        return now, minute, day

    def wait_seconds(self, tokens: int = 0) -> int:
        """0 when a request of this size may go now, else how long to wait."""
        now, _, _ = self._windows()
        if now < self._blocked_until:
            return int(self._blocked_until - now) + 1
        if self._day[1] >= self.requests_per_day:
            return int(86_400 - now % 86_400) + 1
        over_tokens = (
            self.tokens_per_minute is not None
            and self._minute[2] > 0
            and self._minute[2] + tokens > self.tokens_per_minute
        )
        if self._minute[1] >= self.requests_per_minute or over_tokens:
            return int(60 - now % 60) + 1
        return 0

    def spend(self, tokens: int = 0) -> None:
        _, minute, day = self._windows()
        self._minute = (minute, self._minute[1] + 1, self._minute[2] + max(0, tokens))
        self._day = (day, self._day[1] + 1)

    def block(self, seconds: float) -> None:
        """The provider said to wait: send nothing until then."""
        until = self._clock() + max(1.0, min(float(seconds), 86_400.0))
        self._blocked_until = max(self._blocked_until, until)

    def reset(self) -> None:
        self._minute = (-1, 0, 0)
        self._day = (-1, 0)
        self._blocked_until = 0.0


class AiProvider(Protocol):
    """One model at one provider."""

    name: str
    model: str
    budget: Budget

    async def complete(
        self,
        messages: list[Message],
        schema: dict[str, Any],
        max_output_tokens: int,
        temperature: float,
    ) -> dict[str, Any]:
        """One JSON object matching `schema`, or one of the errors above.

        `schema` is a JSON Schema object whose `title` names the shape.
        """
        ...

    async def aclose(self) -> None: ...


class CallLedger(Protocol):
    """Counts requests somewhere that outlives the request and the process.

    `AiChain.run` calls `claim` before every request it sends. Nothing is sent
    unless the claim succeeds.
    """

    async def claim(self, provider: AiProvider) -> int:
        """Count one request to `provider`.

        Returns 0 to go ahead, or the seconds until this provider may be used
        again (its allowance for the day is used up: try the next one).
        Raises AiCallLimit when the caller's own allowance is used up.
        """
        ...

    async def refused(self, provider: AiProvider) -> None:
        """The request just claimed was turned away as "too many requests"."""
        ...


@dataclass(frozen=True)
class AiResult[T]:
    value: T
    provider: str
    model: str
    # requests a provider accepted in this run, the successful one included
    requests_used: int = 1


def estimate_tokens(messages: Sequence[Message], max_output_tokens: int) -> int:
    """A deliberately high guess: about three characters a token, plus the whole reply."""
    return sum(len(m.content) for m in messages) // 3 + max_output_tokens


def split_schema(schema: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    """The shape's name and the schema without it."""
    body = {k: v for k, v in schema.items() if k != "title"}
    name = re.sub(r"[^a-zA-Z0-9_-]", "_", str(schema.get("title") or "output"))[:64]
    return name, body


class AiChain:
    """Providers in order of preference, for each kind of call.

    `question` writes interview questions (many small calls); `feedback`
    writes the feedback at the end (one larger call). A provider may appear
    in both.
    """

    def __init__(
        self,
        question: Sequence[AiProvider] = (),
        feedback: Sequence[AiProvider] = (),
        *,
        repair_note: str = "",
        max_seconds: float = 12.0,
    ) -> None:
        # The whole run, every attempt included, ends by this time: no new
        # attempt is started after it and one in flight is cut short. It must
        # stay under the time the web app waits for the API.
        self._max_seconds = max_seconds
        self._chains: dict[Purpose, tuple[AiProvider, ...]] = {
            "question": tuple(question),
            "feedback": tuple(feedback),
        }
        self._repair_note = repair_note

    @property
    def configured(self) -> bool:
        return all(self._chains[purpose] for purpose in ("question", "feedback"))

    @property
    def provider_names(self) -> list[str]:
        names: list[str] = []
        for chain in self._chains.values():
            for provider in chain:
                if provider.name not in names:
                    names.append(provider.name)
        return names

    def providers(self, purpose: Purpose) -> tuple[AiProvider, ...]:
        return self._chains[purpose]

    def primary(self, purpose: Purpose) -> AiProvider:
        chain = self._chains[purpose]
        if not chain:
            raise AiNotConfigured("no_provider")
        return chain[0]

    def wait_seconds(self, purpose: Purpose) -> int:
        """0 when some provider has budget for a call now, else the shortest wait."""
        waits = [provider.budget.wait_seconds() for provider in self._chains[purpose]]
        return 0 if not waits or 0 in waits else min(*waits, MAX_RETRY_AFTER)

    async def aclose(self) -> None:
        closed: list[int] = []
        for chain in self._chains.values():
            for provider in chain:
                if id(provider) not in closed:
                    closed.append(id(provider))
                    await provider.aclose()

    async def run[T](
        self,
        purpose: Purpose,
        messages: list[Message],
        schema: dict[str, Any],
        validate: Callable[[dict[str, Any]], T],
        *,
        max_output_tokens: int,
        temperature: float,
        ledger: CallLedger | None = None,
    ) -> AiResult[T]:
        """Ask the first provider that can answer, and check what comes back.

        `validate` turns the raw object into the value to keep, or raises
        ValueError. Bounded: each provider is tried once, plus at most one
        second attempt in the whole run when a reply was unusable, and the
        whole run ends within `max_seconds`.

        With a `ledger`, every request is counted there first and is not sent
        if the count is refused.

        Raises AiNotConfigured, AiCallLimit (from the ledger), AiBlocked (a
        safety filter refused: do not retry elsewhere), or AiBusy with how
        long to wait. AiBlocked and AiBusy carry `requests_used`.
        """
        chain = self._chains[purpose]
        if not chain:
            raise AiNotConfigured("no_provider")

        waits: list[int] = []
        reason = "busy"
        repaired = False
        used = 0
        deadline = time.monotonic() + self._max_seconds
        for provider in chain:
            attempt_messages = messages
            while time.monotonic() < deadline:
                tokens = estimate_tokens(attempt_messages, max_output_tokens)
                wait = await self._wait_before(provider, tokens, ledger, used)
                if wait:
                    waits.append(wait)
                    self._log(provider, purpose, "budget_exhausted", 0.0)
                    break
                provider.budget.spend(tokens)
                started = time.monotonic()
                used += 1
                try:
                    raw = await self._complete(
                        provider, attempt_messages, schema, max_output_tokens, temperature, deadline
                    )
                    value = validate(raw)
                except AiBlocked as exc:
                    exc.requests_used = used
                    self._log(provider, purpose, "blocked", started)
                    raise
                except AiRateLimited as exc:
                    used -= 1
                    if ledger is not None:
                        await ledger.refused(provider)
                    wait = exc.retry_after or DEFAULT_RETRY_AFTER
                    provider.budget.block(wait)
                    waits.append(wait)
                    self._log(provider, purpose, "rate_limited", started)
                    break
                except (AiBadOutput, ValueError) as exc:
                    reason = "bad_output"
                    self._log(provider, purpose, "bad_output", started, detail=_reason(exc))
                    if repaired or not self._repair_note:
                        break
                    repaired = True
                    attempt_messages = [*messages, Message("user", self._repair_note)]
                    continue
                except AiError as exc:
                    reason = "unavailable"
                    self._log(provider, purpose, "unavailable", started, detail=_reason(exc))
                    break
                self._log(provider, purpose, "ok", started)
                return AiResult(
                    value=value, provider=provider.name, model=provider.model, requests_used=used
                )

        raise AiBusy(min(waits) if waits else DEFAULT_RETRY_AFTER, reason, used)

    @staticmethod
    async def _wait_before(
        provider: AiProvider, tokens: int, ledger: CallLedger | None, used: int
    ) -> int:
        """0 when a request may go to this provider now (and is counted), else how long to wait."""
        wait = provider.budget.wait_seconds(tokens)
        if wait or ledger is None:
            return wait
        try:
            wait = await ledger.claim(provider)
        except AiError as exc:
            exc.requests_used = used
            raise
        if wait:
            # The day's allowance in the database is used up, by this process
            # or another: remember it here as well.
            provider.budget.block(wait)
        return wait

    @staticmethod
    async def _complete(
        provider: AiProvider,
        messages: list[Message],
        schema: dict[str, Any],
        max_output_tokens: int,
        temperature: float,
        deadline: float,
    ) -> dict[str, Any]:
        """One request, cut short when the run's time is up."""
        try:
            return await asyncio.wait_for(
                provider.complete(messages, schema, max_output_tokens, temperature),
                timeout=max(0.05, deadline - time.monotonic()),
            )
        except TimeoutError as exc:
            raise AiUnavailable("timeout") from exc

    @staticmethod
    def _log(
        provider: AiProvider, purpose: str, outcome: str, started: float, detail: str | None = None
    ) -> None:
        level = logging.INFO if outcome == "ok" else logging.WARNING
        logger.log(
            level,
            "ai_call",
            extra={
                "event": "ai_call",
                "provider": provider.name,
                "model": provider.model,
                "purpose": purpose,
                "outcome": outcome,
                "detail": detail,
                "ms": int((time.monotonic() - started) * 1000) if started else 0,
            },
        )


_REASON = re.compile(r"^[a-z0-9_]{1,60}$")


def _reason(exc: Exception) -> str:
    """A short code for the log. Anything that is not one of our own codes is dropped."""
    text = str(exc)
    return text if _REASON.match(text) else type(exc).__name__
