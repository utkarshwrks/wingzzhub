"""The provider layer: exact outgoing requests, error mapping, budgets and the chain.

No real provider is called. Replies are in the shape each provider documents.
"""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from pydantic import SecretStr

from app.core import ai_prompts
from app.core.ai_prompts import QUESTION_SCHEMA, REPAIR_NOTE
from app.core.ai_safety import validate_question
from app.integrations.ai.base import (
    AiBadOutput,
    AiBlocked,
    AiBusy,
    AiChain,
    AiNotConfigured,
    AiRateLimited,
    AiUnavailable,
    Budget,
    Message,
    estimate_tokens,
)
from app.integrations.ai.fake import FakeProvider
from app.integrations.ai.gemini import GeminiProvider
from app.integrations.ai.groq import GroqProvider, parse_duration
from app.integrations.ai.registry import build_chain, fake_allowed, get_chain

MESSAGES = [Message("system", "You are a coach."), Message("user", "Job role: Tester")]
KEY = "gsk_TESTONLYSECRETKEY0000"


def big_budget() -> Budget:
    return Budget(requests_per_minute=1000, requests_per_day=1000)


def groq_reply(content: Any, finish: str = "stop", **message: Any) -> dict[str, Any]:
    text = content if isinstance(content, str) else json.dumps(content)
    return {
        "id": "chatcmpl-abc",
        "object": "chat.completion",
        "created": 1730241104,
        "model": "openai/gpt-oss-20b",
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": text, **message},
                "logprobs": None,
                "finish_reason": finish,
            }
        ],
        "usage": {"prompt_tokens": 18, "completion_tokens": 20, "total_tokens": 38},
        "x_groq": {"id": "req_abc"},
    }


def groq(handler: Any, budget: Budget | None = None) -> GroqProvider:
    return GroqProvider(
        KEY, "openai/gpt-oss-20b", budget or big_budget(), transport=httpx.MockTransport(handler)
    )


def gemini(handler: Any, budget: Budget | None = None) -> GeminiProvider:
    return GeminiProvider(
        "AIza-TESTONLY-KEY",
        "gemini-3.5-flash-lite",
        budget or big_budget(),
        transport=httpx.MockTransport(handler),
    )


# --- Groq ----------------------------------------------------------------------


async def test_groq_sends_exactly_this_request() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=groq_reply({"question": "Why this role?"}))

    provider = groq(handler)
    result = await provider.complete(MESSAGES, QUESTION_SCHEMA, 700, 0.7)
    assert result == {"question": "Why this role?"}

    request = seen[0]
    assert request.method == "POST"
    assert str(request.url) == "https://api.groq.com/openai/v1/chat/completions"
    assert request.headers["authorization"] == f"Bearer {KEY}"
    assert request.headers["content-type"] == "application/json"
    assert json.loads(request.content) == {
        "model": "openai/gpt-oss-20b",
        "messages": [
            {"role": "system", "content": "You are a coach."},
            {"role": "user", "content": "Job role: Tester"},
        ],
        "temperature": 0.7,
        "max_completion_tokens": 700,
        "response_format": {
            "type": "json_schema",
            "json_schema": {
                "name": "interview_question",
                "strict": True,
                "schema": {
                    "type": "object",
                    "properties": {
                        "question": {
                            "type": "string",
                            "description": "One interview question in simple English.",
                        }
                    },
                    "required": ["question"],
                    "additionalProperties": False,
                },
            },
        },
        "reasoning_effort": "low",
        "include_reasoning": False,
        "stream": False,
    }
    # The key is never in the URL or the body.
    assert KEY not in str(request.url) and KEY.encode() not in request.content
    await provider.aclose()


@pytest.mark.parametrize(
    ("status", "headers", "body", "expected", "reason"),
    [
        (
            429,
            {"retry-after": "7"},
            {"error": {"message": "Rate limit reached"}},
            AiRateLimited,
            "rate_limited",
        ),
        (429, {}, {"error": {"message": "Rate limit reached"}}, AiRateLimited, "rate_limited"),
        (500, {}, {"error": {"message": "boom"}}, AiUnavailable, "http_500"),
        (502, {}, "<html>bad gateway</html>", AiUnavailable, "http_502"),
        (503, {}, {"error": {"message": "overloaded"}}, AiUnavailable, "http_503"),
        (498, {}, {"error": {"message": "capacity"}}, AiUnavailable, "http_498"),
        (401, {}, {"error": {"message": "Invalid API Key"}}, AiUnavailable, "auth"),
        (403, {}, {"error": {"message": "forbidden"}}, AiUnavailable, "auth"),
        (413, {}, {"error": {"message": "too large"}}, AiUnavailable, "too_large"),
        (400, {}, {"error": {"message": "unknown field"}}, AiUnavailable, "rejected"),
        (
            400,
            {},
            {
                "error": {
                    "message": "Generated JSON does not match the expected schema. Please adjust your prompt."
                }
            },
            AiBadOutput,
            "schema_mismatch",
        ),
        (422, {}, {"error": {"message": "hallucination"}}, AiBadOutput, "schema_mismatch"),
    ],
)
async def test_groq_error_mapping(
    status: int, headers: dict[str, str], body: Any, expected: type[Exception], reason: str
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if isinstance(body, str):
            return httpx.Response(status, headers=headers, text=body)
        return httpx.Response(status, headers=headers, json=body)

    provider = groq(handler)
    with pytest.raises(expected) as caught:
        await provider.complete(MESSAGES, QUESTION_SCHEMA, 700, 0.7)
    # Our own short reason, never the provider's words.
    assert str(caught.value) == reason
    if status == 429:
        assert caught.value.retry_after == (8 if headers else None)  # type: ignore[attr-defined]
    await provider.aclose()


@pytest.mark.parametrize(
    ("reply", "expected"),
    [
        (groq_reply("not json at all"), AiBadOutput),
        (groq_reply("[1, 2, 3]"), AiBadOutput),
        (groq_reply(""), AiBadOutput),
        (groq_reply({"question": "cut"}, finish="length"), AiBadOutput),
        (groq_reply({"question": "x"}, finish="content_filter"), AiBlocked),
        (groq_reply("", refusal="I cannot help with that."), AiBlocked),
        ({"choices": []}, AiBadOutput),
        ({"unexpected": True}, AiBadOutput),
    ],
)
async def test_groq_unusable_replies(reply: dict[str, Any], expected: type[Exception]) -> None:
    provider = groq(lambda request: httpx.Response(200, json=reply))
    with pytest.raises(expected):
        await provider.complete(MESSAGES, QUESTION_SCHEMA, 700, 0.7)
    await provider.aclose()


async def test_groq_timeouts_and_network_failures_are_unavailable() -> None:
    def timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out", request=request)

    def refused(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    for handler, reason in ((timeout, "timeout"), (refused, "network")):
        provider = groq(handler)
        with pytest.raises(AiUnavailable) as caught:
            await provider.complete(MESSAGES, QUESTION_SCHEMA, 700, 0.7)
        assert str(caught.value) == reason
        await provider.aclose()


async def test_groq_rate_limit_headers_stop_requests_before_the_limit() -> None:
    now = [1000.0]
    budget = Budget(requests_per_minute=100, requests_per_day=100, clock=lambda: now[0])
    headers = {
        "x-ratelimit-limit-requests": "100",
        "x-ratelimit-remaining-requests": "1",
        "x-ratelimit-reset-requests": "2m59.56s",
        "x-ratelimit-limit-tokens": "8000",
        "x-ratelimit-remaining-tokens": "7000",
        "x-ratelimit-reset-tokens": "7.66s",
    }
    provider = groq(
        lambda request: httpx.Response(200, headers=headers, json=groq_reply({"question": "Why?"})),
        budget,
    )
    assert budget.wait_seconds() == 0
    await provider.complete(MESSAGES, QUESTION_SCHEMA, 700, 0.7)
    # One request left for the day: hold back until the provider's reset time.
    assert 179 <= budget.wait_seconds() <= 181
    now[0] += 181
    assert budget.wait_seconds() == 0

    # Nearly out of tokens for the minute: wait for the token reset.
    headers.update({"x-ratelimit-remaining-requests": "50", "x-ratelimit-remaining-tokens": "900"})
    await provider.complete(MESSAGES, QUESTION_SCHEMA, 700, 0.7)
    assert 8 <= budget.wait_seconds() <= 9
    await provider.aclose()


def test_duration_headers() -> None:
    assert parse_duration("2m59.56s") == pytest.approx(179.56)
    assert parse_duration("7.66s") == pytest.approx(7.66)
    assert parse_duration("1h2m3s") == 3723
    assert parse_duration("250ms") == pytest.approx(0.25)
    assert parse_duration("12") == 12
    for junk in (None, "", "soon", "5 minutes", "1d"):
        assert parse_duration(junk) is None


# --- Gemini --------------------------------------------------------------------


def gemini_reply(content: Any, finish: str = "STOP") -> dict[str, Any]:
    text = content if isinstance(content, str) else json.dumps(content)
    return {
        "candidates": [
            {
                "content": {"role": "model", "parts": [{"text": text}]},
                "finishReason": finish,
                "index": 0,
            }
        ],
        "usageMetadata": {
            "promptTokenCount": 10,
            "candidatesTokenCount": 12,
            "totalTokenCount": 22,
        },
    }


async def test_gemini_sends_exactly_this_request() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=gemini_reply({"question": "Why this role?"}))

    provider = gemini(handler)
    assert await provider.complete(MESSAGES, QUESTION_SCHEMA, 700, 0.7) == {
        "question": "Why this role?"
    }

    request = seen[0]
    assert str(request.url) == (
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent"
    )
    # The key travels in a header, never in the URL.
    assert request.headers["x-goog-api-key"] == "AIza-TESTONLY-KEY"
    assert "key=" not in str(request.url) and b"AIza" not in request.content
    assert json.loads(request.content) == {
        "systemInstruction": {"parts": [{"text": "You are a coach."}]},
        "contents": [{"role": "user", "parts": [{"text": "Job role: Tester"}]}],
        "generationConfig": {
            "temperature": 0.7,
            "maxOutputTokens": 700,
            "responseMimeType": "application/json",
            "responseJsonSchema": {
                "type": "object",
                "properties": {
                    "question": {
                        "type": "string",
                        "description": "One interview question in simple English.",
                    }
                },
                "required": ["question"],
                "additionalProperties": False,
            },
        },
    }
    await provider.aclose()


@pytest.mark.parametrize(
    ("status", "reply", "headers", "expected"),
    [
        (
            429,
            {"error": {"code": 429, "status": "RESOURCE_EXHAUSTED", "message": "quota"}},
            {},
            AiRateLimited,
        ),
        (
            429,
            {
                "error": {
                    "code": 429,
                    "status": "RESOURCE_EXHAUSTED",
                    "details": [
                        {"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "23s"}
                    ],
                }
            },
            {},
            AiRateLimited,
        ),
        (429, {"error": {}}, {"retry-after": "9"}, AiRateLimited),
        (500, {"error": {"status": "INTERNAL"}}, {}, AiUnavailable),
        (503, {"error": {"status": "UNAVAILABLE"}}, {}, AiUnavailable),
        (504, {"error": {"status": "DEADLINE_EXCEEDED"}}, {}, AiUnavailable),
        (400, {"error": {"status": "INVALID_ARGUMENT"}}, {}, AiUnavailable),
        (403, {"error": {"status": "PERMISSION_DENIED"}}, {}, AiUnavailable),
        (200, {"promptFeedback": {"blockReason": "SAFETY"}}, {}, AiBlocked),
        (
            200,
            {"promptFeedback": {"blockReason": "PROHIBITED_CONTENT"}, "candidates": []},
            {},
            AiBlocked,
        ),
        (200, gemini_reply("", finish="SAFETY"), {}, AiBlocked),
        (200, gemini_reply({"question": "x"}, finish="SPII"), {}, AiBlocked),
        (200, gemini_reply({"question": "x"}, finish="RECITATION"), {}, AiBlocked),
        (200, gemini_reply({"question": "cut"}, finish="MAX_TOKENS"), {}, AiBadOutput),
        (200, gemini_reply("not json"), {}, AiBadOutput),
        (200, gemini_reply("[]"), {}, AiBadOutput),
        (200, {"candidates": []}, {}, AiBadOutput),
        (200, {"candidates": [{"finishReason": "STOP"}]}, {}, AiBadOutput),
    ],
)
async def test_gemini_error_mapping(
    status: int, reply: dict[str, Any], headers: dict[str, str], expected: type[Exception]
) -> None:
    provider = gemini(lambda request: httpx.Response(status, headers=headers, json=reply))
    with pytest.raises(expected) as caught:
        await provider.complete(MESSAGES, QUESTION_SCHEMA, 700, 0.7)
    if status == 429:
        details = reply.get("error", {}).get("details")
        wanted = 24 if details else 10 if headers else None
        assert caught.value.retry_after == wanted  # type: ignore[attr-defined]
    await provider.aclose()


async def test_gemini_skips_thinking_parts() -> None:
    reply = gemini_reply("")
    reply["candidates"][0]["content"]["parts"] = [
        {"text": "Let me think about the instructions...", "thought": True},
        {"text": '{"question": '},
        {"text": '"Why this role?"}'},
    ]
    provider = gemini(lambda request: httpx.Response(200, json=reply))
    assert await provider.complete(MESSAGES, QUESTION_SCHEMA, 700, 0.7) == {
        "question": "Why this role?"
    }
    await provider.aclose()


def test_gemini_model_name_cannot_change_the_path() -> None:
    for bad in ("../../v1/files", "gemini:streamGenerateContent?key=x", "a b", ""):
        with pytest.raises(ValueError, match="invalid Gemini model name"):
            GeminiProvider("k", bad, big_budget())


# --- budget ----------------------------------------------------------------------


def test_budget_minute_day_and_token_windows() -> None:
    now = [0.0]
    budget = Budget(
        requests_per_minute=2, requests_per_day=3, tokens_per_minute=1000, clock=lambda: now[0]
    )
    assert budget.wait_seconds(400) == 0
    budget.spend(400)
    budget.spend(400)
    # Two requests this minute: wait for the next one.
    assert budget.wait_seconds(100) == 61
    now[0] = 61
    assert budget.wait_seconds(100) == 0
    budget.spend(900)
    # Third of the day: nothing more until tomorrow, whatever the minute says.
    now[0] = 200
    assert budget.wait_seconds() == 86_400 - 200 + 1
    now[0] = 86_400 + 1
    assert budget.wait_seconds() == 0

    # Tokens: a request that would cross the minute's allowance waits.
    budget.spend(700)
    assert budget.wait_seconds(400) > 0
    assert budget.wait_seconds(200) == 0
    # A single request larger than the allowance is still allowed on an empty minute.
    now[0] += 60
    assert budget.wait_seconds(5000) == 0

    budget.block(30)
    assert budget.wait_seconds() == 31
    budget.reset()
    assert budget.wait_seconds() == 0

    assert Budget(requests_per_minute=5, requests_per_day=0).wait_seconds() > 0
    assert (
        estimate_tokens(MESSAGES, 700)
        == (len("You are a coach.") + len("Job role: Tester")) // 3 + 700
    )


# --- chain -----------------------------------------------------------------------


def chain_of(*providers: FakeProvider) -> AiChain:
    return AiChain(list(providers), list(providers), repair_note=REPAIR_NOTE)


async def run(chain: AiChain) -> Any:
    return await chain.run(
        "question",
        MESSAGES,
        QUESTION_SCHEMA,
        validate_question,
        max_output_tokens=700,
        temperature=0.7,
    )


async def test_chain_falls_through_and_remembers_who_is_busy() -> None:
    first, second = FakeProvider("first", "m1"), FakeProvider("second", "m2")
    chain = chain_of(first, second)
    first.push(AiRateLimited(retry_after=90))
    second.push({"question": "Why do you want this job?"})
    result = await run(chain)
    assert (result.value, result.provider, result.model) == (
        "Why do you want this job?",
        "second",
        "m2",
    )

    # The first provider asked for 90 seconds: it is skipped, not called again.
    second.push({"question": "What are your strengths?"})
    assert (await run(chain)).provider == "second"
    assert len(first.calls) == 1 and len(second.calls) == 2

    # Both unavailable: busy, with the shortest known wait.
    second.push(AiUnavailable("http_503"))
    with pytest.raises(AiBusy) as caught:
        await run(chain)
    assert 1 <= caught.value.retry_after <= 91
    assert len(first.calls) == 1


async def test_chain_repairs_once_and_never_loops() -> None:
    first, second = FakeProvider("first", "m1"), FakeProvider("second", "m2")
    chain = chain_of(first, second)
    bad = {"question": "This is not a question"}
    first.push(bad, bad, bad, bad)
    second.push(bad, bad, bad, bad)
    with pytest.raises(AiBusy) as caught:
        await run(chain)
    assert caught.value.reason == "bad_output"
    # First provider: the call and one repair. Second: one call, no second repair.
    assert len(first.calls) == 2 and len(second.calls) == 1
    assert first.calls[1].messages[-1] == Message("user", REPAIR_NOTE)
    assert second.calls[0].messages == MESSAGES


async def test_chain_does_not_shop_around_after_a_safety_block() -> None:
    first, second = FakeProvider("first", "m1"), FakeProvider("second", "m2")
    chain = chain_of(first, second)
    first.push(AiBlocked("prompt_blocked"))
    with pytest.raises(AiBlocked):
        await run(chain)
    assert second.calls == []


async def test_empty_chain_is_not_configured() -> None:
    chain = AiChain()
    assert chain.configured is False and chain.provider_names == []
    with pytest.raises(AiNotConfigured):
        await run(chain)
    with pytest.raises(AiNotConfigured):
        chain.primary("feedback")


# --- registry ----------------------------------------------------------------------


def settings(**values: Any) -> SimpleNamespace:
    return SimpleNamespace(environment="development", **values)


async def test_no_key_means_no_provider() -> None:
    for config in (settings(), settings(groq_api_key=None), settings(groq_api_key=SecretStr("  "))):
        chain = build_chain(config)
        assert chain.configured is False and chain.provider_names == []


async def test_groq_key_builds_the_documented_chain() -> None:
    chain = build_chain(settings(groq_api_key=SecretStr(KEY)))
    assert chain.configured and chain.provider_names == ["groq"]
    assert [p.model for p in chain.providers("question")] == ["openai/gpt-oss-20b"]
    assert [p.model for p in chain.providers("feedback")] == [
        "openai/gpt-oss-120b",
        "openai/gpt-oss-20b",
    ]
    small = chain.providers("question")[0]
    # The small model is one provider with one budget, wherever it appears.
    assert chain.providers("feedback")[1] is small
    assert (small.budget.requests_per_minute, small.budget.requests_per_day) == (8, 95)
    assert small.budget.tokens_per_minute == 7000
    await chain.aclose()

    tuned = build_chain(
        settings(
            groq_api_key=KEY,
            ai_groq_question_model="openai/gpt-oss-120b",
            ai_groq_requests_per_minute=3,
            ai_groq_requests_per_day=20,
        )
    )
    assert len(tuned.providers("feedback")) == 1
    assert tuned.providers("feedback")[0] is tuned.providers("question")[0]
    assert tuned.providers("question")[0].budget.requests_per_day == 20
    await tuned.aclose()


async def test_gemini_is_off_unless_enabled_and_keyed() -> None:
    key = SecretStr("AIza-TESTONLY-KEY")
    off = build_chain(settings(groq_api_key=SecretStr(KEY), gemini_api_key=key))
    assert off.provider_names == ["groq"]
    await off.aclose()
    no_key = build_chain(settings(groq_api_key=SecretStr(KEY), gemini_enabled=True))
    assert no_key.provider_names == ["groq"]
    await no_key.aclose()

    on = build_chain(settings(groq_api_key=SecretStr(KEY), gemini_api_key=key, gemini_enabled=True))
    assert on.provider_names == ["groq", "gemini"]
    assert [p.name for p in on.providers("question")] == ["groq", "gemini"]
    assert [p.name for p in on.providers("feedback")] == ["groq", "groq", "gemini"]
    assert on.providers("question")[-1].model == "gemini-3.5-flash-lite"
    await on.aclose()

    only = build_chain(settings(gemini_api_key=key, gemini_enabled=True))
    assert only.configured and only.provider_names == ["gemini"]
    await only.aclose()


async def test_the_fake_provider_is_refused_in_production() -> None:
    demo = build_chain(settings(ai_provider="fake"))
    assert demo.configured and demo.provider_names == ["fake"]
    # The demo provider writes a usable reply for each shape, with no network.
    result = await demo.run(
        "question",
        MESSAGES,
        QUESTION_SCHEMA,
        validate_question,
        max_output_tokens=700,
        temperature=0.7,
    )
    assert result.value.endswith("?")
    for schema in (ai_prompts.INTERVIEW_FEEDBACK_SCHEMA, ai_prompts.EXTEMPORE_FEEDBACK_SCHEMA):
        reply = await demo.primary("feedback").complete(MESSAGES, schema, 1800, 0.3)
        assert set(reply) == set(schema["properties"])

    production = SimpleNamespace(environment="production", ai_provider="fake")
    assert fake_allowed(production) is False
    refused = build_chain(production)
    assert refused.configured is False and refused.provider_names == []
    # Even with a real key next to it, asking for the fake in production gives nothing.
    both = build_chain(
        SimpleNamespace(environment="production", ai_provider="FAKE", groq_api_key=KEY)
    )
    assert both.configured is False
    # An object with no environment at all is treated as production.
    assert fake_allowed(SimpleNamespace()) is False


async def test_the_chain_is_built_once_and_kept_on_the_app() -> None:
    state = SimpleNamespace(settings=settings(groq_api_key=KEY))
    chain = get_chain(state)
    assert state.ai_chain is chain and get_chain(state) is chain
    await chain.aclose()


def test_schemas_are_strict_everywhere() -> None:
    def check(node: Any) -> None:
        if isinstance(node, dict):
            if node.get("type") == "object":
                assert node["additionalProperties"] is False
                assert node["required"] == list(node["properties"])
            for value in node.values():
                check(value)
        elif isinstance(node, list):
            for value in node:
                check(value)

    for schema in (
        ai_prompts.QUESTION_SCHEMA,
        ai_prompts.INTERVIEW_FEEDBACK_SCHEMA,
        ai_prompts.EXTEMPORE_FEEDBACK_SCHEMA,
    ):
        assert schema["title"]
        check(schema)


async def test_chain_stops_starting_attempts_after_its_time_limit() -> None:
    first, second = FakeProvider("first", "m1"), FakeProvider("second", "m2")
    chain = AiChain([first, second], [first, second], repair_note=REPAIR_NOTE, max_seconds=0.0)
    with pytest.raises(AiBusy):
        await run(chain)
    assert first.calls == [] and second.calls == []
