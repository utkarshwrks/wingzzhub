"""Which job sources can be synced with the settings as they are."""

from __future__ import annotations

from typing import Any

from app.integrations.jobs.base import SourceAdapter
from app.integrations.jobs.himalayas import HimalayasAdapter

# Sources with nothing to fetch: the academy's own openings are typed in by
# staff, and the Adzuna slot is not connected (see adzuna.py).
NOT_SYNCED = ("academy", "adzuna")


def build(settings: Any) -> list[SourceAdapter]:
    """The adapters to sync. Himalayas needs no key; one is used when set."""
    key = getattr(settings, "himalayas_api_key", None)
    reveal = getattr(key, "get_secret_value", None)
    plain = (reveal() if callable(reveal) else str(key or "")).strip()
    return [HimalayasAdapter(plain or None)]
