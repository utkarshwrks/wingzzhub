"""What every job source adapter gives back, whatever the source looks like.

An adapter talks to one official source and returns `NormalisedJob`s. It
never decides what is stored: the sync (`app.core.jobs_sync`) hands the
listings to the database, which checks every field again and rejects what is
malformed.

Adapters here:
- `himalayas`  the Himalayas Remote Jobs API (official, free, public JSON).
- `academy`    openings the academy's staff post by hand. They are entered
               straight into the same table through `/staff/opportunities`,
               so there is nothing to fetch; the adapter exists so that the
               source is listed and reported like the others.
- `adzuna`     an empty, switched-off slot for one more official API.

There is no scraper and there will not be one: a source is added only when
it has an official API whose terms allow this use.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import asdict, dataclass, field
from datetime import datetime
from typing import Any, Literal, Protocol

Kind = Literal["internship", "full_time", "part_time", "contract"]
Confirmation = Literal["open", "gone", "unknown"]

MAX_AGE_DAYS = 45
DESCRIPTION_MAX = 12000


class SourceError(Exception):
    """The source could not be read. `code` is a short reason safe to store and show."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class SourceRateLimited(SourceError):
    """The source asked us to slow down; `retry_after` is in seconds, if it said."""

    def __init__(self, retry_after: int | None = None) -> None:
        super().__init__("rate_limited")
        self.retry_after = retry_after


class SourceNotConnectedError(SourceError):
    def __init__(self) -> None:
        super().__init__("not_connected")


@dataclass(frozen=True)
class NormalisedJob:
    external_id: str
    title: str
    company: str
    kind: Kind
    description: str
    apply_url: str
    posted_at: datetime
    listing_url: str | None = None
    seniority: tuple[str, ...] = ()
    countries: tuple[str, ...] = ()
    worldwide: bool = False
    is_remote: bool = False
    location: str = ""
    skills: tuple[str, ...] = ()
    categories: tuple[str, ...] = ()
    salary_text: str = ""
    closes_at: datetime | None = None

    def as_record(self) -> dict[str, Any]:
        record = asdict(self)
        record["posted_at"] = self.posted_at.isoformat(timespec="seconds")
        record["closes_at"] = (
            self.closes_at.isoformat(timespec="seconds") if self.closes_at else None
        )
        for key in ("seniority", "countries", "skills", "categories"):
            record[key] = list(record[key])
        return record


@dataclass
class Page:
    """One page from a source: the listings that were well formed, and how many were not."""

    jobs: list[NormalisedJob] = field(default_factory=list)
    rejected: int = 0


class SourceAdapter(Protocol):
    key: str

    def pages(self, budget: int) -> AsyncIterator[Page]:
        """Up to `budget` requests' worth of listings students need, newest first."""
        ...

    async def confirm(self, external_id: str) -> Confirmation:
        """Whether one listing is still open at the source."""
        ...

    async def aclose(self) -> None: ...
