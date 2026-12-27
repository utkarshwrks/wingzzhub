"""Embeddings behind one interface, beside the text-generation providers.

An embedding provider turns text into a list of numbers of unit length, so
that texts about the same thing end up close together. Groq has no such
endpoint, so this is a separate interface from `AiProvider`.

Two implementations:

- `GeminiEmbedder`: Google's embedding model over plain HTTPS. Off unless
  `EMBEDDING_PROVIDER=gemini` and a Gemini key are set (docs/DECISIONS.md
  decision 37: on the free tier Google may keep and review what it is sent).
- `FakeEmbedder`: the same text always gives the same vector, and texts that
  share words give close vectors. For tests and the local demo only.

The model name, the number of dimensions and the version number are settings.
A vector is only comparable with vectors from the same model and version, so
both are stored with every vector.

What is sent: the text to embed, and for a document its title. No identifier
of ours, no user, no session. Callers redact student text before it gets here.

Logging: provider, model, how many texts, outcome and timing. Never the text.
"""

from __future__ import annotations

import hashlib
import logging
import math
import re
import time
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Protocol

import httpx

from app.integrations.ai.base import AiBadOutput, AiRateLimited, AiUnavailable, Budget

logger = logging.getLogger("wingz.ai")

DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
BATCH_SIZE = 20
MAX_TEXT_CHARS = 8000
_MODEL_NAME = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$")


@dataclass(frozen=True)
class Document:
    """A piece of academy content to store: its title helps the model place it."""

    title: str
    text: str


class EmbeddingProvider(Protocol):
    name: str
    model: str
    version: int
    dimension: int
    budget: Budget

    async def embed_documents(self, documents: Sequence[Document]) -> list[list[float]]:
        """One unit-length vector per document, in order. Raises an AiError."""
        ...

    async def embed_query(self, text: str) -> list[float]:
        """The vector to search with. Raises an AiError."""
        ...

    async def aclose(self) -> None: ...


def unit(values: Sequence[float]) -> list[float]:
    """The same direction with length 1. Raises AiBadOutput for a zero or non-finite vector."""
    numbers = [float(v) for v in values]
    length = math.sqrt(sum(v * v for v in numbers))
    if not math.isfinite(length) or length <= 0:
        raise AiBadOutput("zero_vector")
    return [v / length for v in numbers]


class GeminiEmbedder:
    """Google's embedding endpoint.

    Field names follow Google's embeddings reference as read on 28 Dec 2026.
    `gemini-embedding-001` takes a task type (and a title for documents);
    later models take neither and expect the task written into the text, so
    both forms are supported and chosen from the model name.
    """

    name = "gemini"

    def __init__(
        self,
        api_key: str,
        model: str,
        budget: Budget,
        *,
        dimension: int = 768,
        version: int = 1,
        base_url: str = DEFAULT_BASE_URL,
        timeout_seconds: float = 10.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        if not _MODEL_NAME.match(model):
            raise ValueError("invalid embedding model name")
        self.model = model
        self.version = version
        self.dimension = dimension
        self.budget = budget
        self._task_field = model.startswith(("gemini-embedding-001", "text-embedding-"))
        # The key travels in a header, never in the URL.
        self._client = httpx.AsyncClient(
            base_url=base_url.rstrip("/"),
            headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
            timeout=httpx.Timeout(timeout_seconds, connect=min(5.0, timeout_seconds)),
            transport=transport,
        )

    async def aclose(self) -> None:
        await self._client.aclose()

    def document_request(self, document: Document) -> dict[str, Any]:
        """One document as the API expects it. Nothing else is sent."""
        title = " ".join(document.title.split())[:200]
        text = document.text[:MAX_TEXT_CHARS]
        request: dict[str, Any] = {"model": f"models/{self.model}"}
        if self._task_field:
            request["content"] = {"parts": [{"text": text}]}
            request["taskType"] = "RETRIEVAL_DOCUMENT"
            if title:
                request["title"] = title
        else:
            request["content"] = {"parts": [{"text": f"title: {title or 'none'} | text: {text}"}]}
        request["outputDimensionality"] = self.dimension
        return request

    def query_request(self, text: str) -> dict[str, Any]:
        text = text[:MAX_TEXT_CHARS]
        request: dict[str, Any] = {"model": f"models/{self.model}"}
        if self._task_field:
            request["content"] = {"parts": [{"text": text}]}
            request["taskType"] = "RETRIEVAL_QUERY"
        else:
            request["content"] = {"parts": [{"text": f"task: search result | query: {text}"}]}
        request["outputDimensionality"] = self.dimension
        return request

    async def embed_documents(self, documents: Sequence[Document]) -> list[list[float]]:
        vectors: list[list[float]] = []
        for start in range(0, len(documents), BATCH_SIZE):
            batch = documents[start : start + BATCH_SIZE]
            body = {"requests": [self.document_request(d) for d in batch]}
            data = await self._post(f"/models/{self.model}:batchEmbedContents", body, len(batch))
            found = data.get("embeddings")
            if not isinstance(found, list) or len(found) != len(batch):
                raise AiBadOutput("wrong_count")
            vectors.extend(self._vector(item) for item in found)
        return vectors

    async def embed_query(self, text: str) -> list[float]:
        data = await self._post(f"/models/{self.model}:embedContent", self.query_request(text), 1)
        return self._vector(data.get("embedding"))

    def _vector(self, item: Any) -> list[float]:
        values = item.get("values") if isinstance(item, dict) else None
        if (
            not isinstance(values, list)
            or len(values) != self.dimension
            or not all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in values)
        ):
            raise AiBadOutput("wrong_shape")
        # Shortened vectors from the older model are not unit length.
        return unit(values)

    async def _post(self, path: str, body: dict[str, Any], texts: int) -> dict[str, Any]:
        wait = self.budget.wait_seconds()
        if wait > 0:
            raise AiRateLimited(wait)
        self.budget.spend()
        started = time.monotonic()
        outcome = "ok"
        try:
            try:
                response = await self._client.post(path, json=body)
            except httpx.TimeoutException as exc:
                outcome = "timeout"
                raise AiUnavailable("timeout") from exc
            except httpx.HTTPError as exc:
                outcome = "network"
                raise AiUnavailable("network") from exc
            if response.status_code == 429:
                outcome = "rate_limited"
                retry = _retry_after(response)
                self.budget.block(float(retry or 60))
                raise AiRateLimited(retry)
            if response.status_code != 200:
                # The body is never kept or passed on.
                outcome = "auth" if response.status_code in (401, 403) else "rejected"
                if response.status_code >= 500:
                    outcome = "unavailable"
                raise AiUnavailable(outcome)
            try:
                data = response.json()
            except ValueError as exc:
                outcome = "bad_json"
                raise AiBadOutput("bad_json") from exc
            if not isinstance(data, dict):
                outcome = "bad_json"
                raise AiBadOutput("bad_json")
            return data
        finally:
            logger.info(
                "embedding_call",
                extra={
                    "event": "embedding_call",
                    "provider": self.name,
                    "model": self.model,
                    "texts": texts,
                    "outcome": outcome,
                    "ms": int((time.monotonic() - started) * 1000),
                },
            )


def _retry_after(response: httpx.Response) -> int | None:
    header = response.headers.get("retry-after", "")
    return min(int(header), 3600) if header.isdigit() else None


_WORD = re.compile(r"[a-z0-9]{3,}")


class FakeEmbedder:
    """Deterministic vectors from the words of a text. No network.

    Each word adds to one of the dimensions, chosen by a hash of the word, so
    texts that share words point the same way. A plural counts as its singular.
    `fail_with` makes the next calls raise, to test the full-text fallback.
    """

    name = "fake"

    def __init__(self, model: str = "fake-embedding", dimension: int = 768, version: int = 1):
        self.model = model
        self.version = version
        self.dimension = dimension
        self.budget = Budget(requests_per_minute=1_000_000, requests_per_day=1_000_000_000)
        self.fail_with: Exception | None = None
        self.document_calls: list[list[Document]] = []
        self.query_calls: list[str] = []

    async def aclose(self) -> None:
        return None

    def vector(self, text: str) -> list[float]:
        values = [0.0] * self.dimension
        for word in _WORD.findall(text.lower()):
            stem = word[:-1] if word.endswith("s") and len(word) > 3 else word
            digest = hashlib.sha256(f"{self.model}:{self.version}:{stem}".encode()).digest()
            index = int.from_bytes(digest[:4], "big") % self.dimension
            values[index] += 1.0 if digest[4] % 2 == 0 else -1.0
        if not any(values):
            values[0] = 1.0
        return unit(values)

    async def embed_documents(self, documents: Sequence[Document]) -> list[list[float]]:
        if self.fail_with is not None:
            raise self.fail_with
        self.document_calls.append(list(documents))
        return [self.vector(f"{d.title} {d.text}") for d in documents]

    async def embed_query(self, text: str) -> list[float]:
        if self.fail_with is not None:
            raise self.fail_with
        self.query_calls.append(text)
        return self.vector(text)
