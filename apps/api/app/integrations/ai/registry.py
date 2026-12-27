"""Builds the provider chain from settings, once, and keeps it on the app.

Settings are read with `getattr` and a default, so the chain works before the
names below are added to `app.core.config.Settings`:

    groq_api_key                 SecretStr | None   None      GROQ_API_KEY
    gemini_api_key               SecretStr | None   None      GEMINI_API_KEY
    gemini_enabled               bool               False     GEMINI_ENABLED
    ai_provider                  "auto" | "fake"    "auto"    AI_PROVIDER
    ai_groq_question_model       str    "openai/gpt-oss-20b"   AI_GROQ_QUESTION_MODEL
    ai_groq_feedback_model       str    "openai/gpt-oss-120b"  AI_GROQ_FEEDBACK_MODEL
    ai_gemini_model              str    "gemini-3.5-flash-lite" AI_GEMINI_MODEL
    ai_timeout_seconds           float              20.0      AI_TIMEOUT_SECONDS
    ai_total_timeout_seconds     float              12.0      AI_TOTAL_TIMEOUT_SECONDS
    ai_groq_requests_per_minute  int                8         AI_GROQ_REQUESTS_PER_MINUTE
    ai_groq_requests_per_day     int                95        AI_GROQ_REQUESTS_PER_DAY
    ai_groq_tokens_per_minute    int                7000      AI_GROQ_TOKENS_PER_MINUTE
    ai_gemini_requests_per_minute int               5         AI_GEMINI_REQUESTS_PER_MINUTE
    ai_gemini_requests_per_day   int                100       AI_GEMINI_REQUESTS_PER_DAY

The Groq defaults sit just under the free plan's published limits (10 a
minute, 100 a day, 8,000 tokens a minute, per model, for the whole
organisation). Gemini publishes none, so its defaults are a cautious guess.

`ai_total_timeout_seconds` is the longest one AI request may spend on
providers, every attempt and fallback included. It must stay below the time
the web app waits for the API (15 seconds), so the student gets the API's own
"busy" answer and not a dropped connection. One attempt gets the smaller of
the two timeouts.

Order of preference:
    questions: Groq small model, then Gemini if enabled
    feedback:  Groq large model, then the Groq small model, then Gemini if enabled
Questions never fall back to the large model, so a busy day of interviews
cannot use up the requests that feedback needs.
"""

from __future__ import annotations

import logging
from typing import Any

import httpx

from app.core.ai_prompts import REPAIR_NOTE
from app.integrations.ai.base import AiChain, AiProvider, Budget
from app.integrations.ai.embeddings import EmbeddingProvider, FakeEmbedder, GeminiEmbedder
from app.integrations.ai.fake import FakeProvider
from app.integrations.ai.gemini import GeminiProvider
from app.integrations.ai.groq import GroqProvider

logger = logging.getLogger("wingz.ai")

# The attribute on `app.state` that holds the chain. Tests set it to inject a fake.
STATE_ATTRIBUTE = "ai_chain"


def _secret(settings: Any, name: str) -> str | None:
    value = getattr(settings, name, None)
    if value is None:
        return None
    text = value.get_secret_value() if hasattr(value, "get_secret_value") else str(value)
    text = text.strip()
    return text or None


def _number(settings: Any, name: str, default: int) -> int:
    value = getattr(settings, name, default)
    return int(value) if isinstance(value, (int, float)) and value >= 0 else default


def fake_allowed(settings: Any) -> bool:
    """The scripted provider is for tests and local demos, never for production."""
    return getattr(settings, "environment", "production") != "production"


def build_chain(settings: Any, *, transport: httpx.AsyncBaseTransport | None = None) -> AiChain:
    """The chain for these settings. With no usable key it is empty (`configured` is False)."""
    if str(getattr(settings, "ai_provider", "auto")).lower() == "fake":
        if not fake_allowed(settings):
            logger.error("ai_fake_refused", extra={"event": "ai_fake_refused"})
            return AiChain(repair_note=REPAIR_NOTE)
        fake = FakeProvider()
        return AiChain(
            [fake],
            [fake],
            repair_note=REPAIR_NOTE,
            max_seconds=float(getattr(settings, "ai_total_timeout_seconds", 12.0) or 12.0),
        )

    total = float(getattr(settings, "ai_total_timeout_seconds", 12.0) or 12.0)
    timeout = min(float(getattr(settings, "ai_timeout_seconds", 20.0) or 20.0), total)
    question: list[AiProvider] = []
    feedback: list[AiProvider] = []

    groq_key = _secret(settings, "groq_api_key")
    if groq_key:
        small_model = str(getattr(settings, "ai_groq_question_model", "openai/gpt-oss-20b"))
        large_model = str(getattr(settings, "ai_groq_feedback_model", "openai/gpt-oss-120b"))

        def groq(model: str) -> GroqProvider:
            return GroqProvider(
                groq_key,
                model,
                Budget(
                    requests_per_minute=_number(settings, "ai_groq_requests_per_minute", 8),
                    requests_per_day=_number(settings, "ai_groq_requests_per_day", 95),
                    tokens_per_minute=_number(settings, "ai_groq_tokens_per_minute", 7000),
                ),
                timeout_seconds=timeout,
                transport=transport,
            )

        small = groq(small_model)
        # One model for both jobs shares one budget: the limit is per model.
        large = small if large_model == small_model else groq(large_model)
        question.append(small)
        feedback.append(large)
        if large is not small:
            feedback.append(small)

    gemini_key = _secret(settings, "gemini_api_key")
    if gemini_key and bool(getattr(settings, "gemini_enabled", False)):
        gemini = GeminiProvider(
            gemini_key,
            str(getattr(settings, "ai_gemini_model", "gemini-3.5-flash-lite")),
            Budget(
                requests_per_minute=_number(settings, "ai_gemini_requests_per_minute", 5),
                requests_per_day=_number(settings, "ai_gemini_requests_per_day", 100),
            ),
            timeout_seconds=timeout,
            transport=transport,
        )
        question.append(gemini)
        feedback.append(gemini)

    return AiChain(question, feedback, repair_note=REPAIR_NOTE, max_seconds=total)


EMBEDDER_ATTRIBUTE = "embedder"


def build_embedder(
    settings: Any, *, transport: httpx.AsyncBaseTransport | None = None
) -> EmbeddingProvider | None:
    """The embedding provider for these settings, or None: search then uses words only."""
    choice = str(getattr(settings, "embedding_provider", "off")).lower()
    dimension = _number(settings, "embedding_dimension", 768)
    version = _number(settings, "embedding_version", 1)
    if choice == "fake":
        if not fake_allowed(settings):
            logger.error("embedding_fake_refused", extra={"event": "embedding_fake_refused"})
            return None
        return FakeEmbedder(dimension=dimension, version=version)
    key = _secret(settings, "gemini_api_key")
    if choice != "gemini" or not key:
        return None
    return GeminiEmbedder(
        key,
        str(getattr(settings, "embedding_model", "gemini-embedding-001")),
        Budget(
            requests_per_minute=_number(settings, "embedding_requests_per_minute", 60),
            requests_per_day=1_000_000_000,
        ),
        dimension=dimension,
        version=version,
        timeout_seconds=float(getattr(settings, "embedding_timeout_seconds", 10.0) or 10.0),
        transport=transport,
    )


def get_embedder(state: Any) -> EmbeddingProvider | None:
    """The app's embedding provider, built on first use. None when it is off."""
    if not hasattr(state, EMBEDDER_ATTRIBUTE):
        setattr(state, EMBEDDER_ATTRIBUTE, build_embedder(state.settings))
    found: EmbeddingProvider | None = getattr(state, EMBEDDER_ATTRIBUTE)
    return found


def get_chain(state: Any) -> AiChain:
    """The app's chain, built on first use. `state` is `request.app.state`."""
    chain = getattr(state, STATE_ATTRIBUTE, None)
    if not isinstance(chain, AiChain):
        chain = build_chain(state.settings)
        setattr(state, STATE_ATTRIBUTE, chain)
    return chain


def ai_configured(state: Any) -> bool:
    """True when a provider can answer. For the features list: see the report to the lead."""
    return get_chain(state).configured
