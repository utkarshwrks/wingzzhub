"""In-memory fixed-window rate limiter.

Right-sized for one API instance. If the API is ever scaled to several
instances, replace the store with a shared one (see docs/DECISIONS.md).
"""

from __future__ import annotations

import time
from collections.abc import Callable


class RateLimiter:
    def __init__(
        self,
        limit: int,
        window_seconds: int = 60,
        *,
        clock: Callable[[], float] = time.monotonic,
        max_keys: int = 50_000,
    ) -> None:
        self.limit = limit
        self.window = window_seconds
        self._clock = clock
        self._max_keys = max_keys
        self._hits: dict[str, tuple[int, int]] = {}

    def hit(self, key: str) -> tuple[bool, int]:
        """Count one request. Returns (allowed, seconds until the window resets)."""
        now = self._clock()
        window_id = int(now // self.window)
        retry_after = int(self.window - (now % self.window)) + 1

        stored = self._hits.get(key)
        count = stored[1] + 1 if stored and stored[0] == window_id else 1
        self._hits[key] = (window_id, count)

        if len(self._hits) > self._max_keys:
            self._prune(window_id)
        return count <= self.limit, retry_after

    def _prune(self, window_id: int) -> None:
        self._hits = {k: v for k, v in self._hits.items() if v[0] == window_id}

    def reset(self) -> None:
        self._hits.clear()
