"""The Himalayas Remote Jobs API (https://himalayas.app/api).

Official, free and public. Their terms are requirements here:

- every Apply button uses the job's `applicationLink`, unchanged: it is
  stored as received and never rewritten;
- every job shows a visible link to the listing on Himalayas (`guid`);
- their jobs are shown only on this site and never passed on (no feed, no
  structured data for other job boards);
- a job is removed once it has expired.

How it is read (their documentation as of 28 Dec 2026):

- `GET /jobs/api/search` with `country`, `seniority`, `employment_type`,
  `sort=recent` and a 1-based `page`. A page that returns no jobs is the end.
  Only what students need is asked for: internships and entry-level roles
  open to India (which includes worldwide roles), newest first.
- `GET /jobs/api/companies/{company}/jobs/{slug}` answers 200 while a job is
  open and 410 or 404 once it is not. Both parts come from the job's `guid`.
- A key is optional: `Authorization: Bearer <key>`, never in a URL.
- Too many requests gives 429 with `Retry-After`. A short wait is obeyed
  once; a long one ends the run, and the next run carries on.
- Responses are cached on their side for an hour or more, so polling more
  often than that gains nothing.

The whole feed is never crawled.
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx

from app.core.html_text import html_to_text, one_line
from app.core.outbound import guarded_client
from app.integrations.jobs.base import (
    DESCRIPTION_MAX,
    MAX_AGE_DAYS,
    Confirmation,
    Kind,
    NormalisedJob,
    Page,
    SourceError,
    SourceRateLimited,
)

HOST = "himalayas.app"
BASE_URL = f"https://{HOST}"
USER_AGENT = "WINGZHub-jobs-sync/1.0 (academy job board; server to server)"
# The longest Retry-After that is waited out inside a run.
MAX_WAIT_SECONDS = 20
PAUSE_SECONDS = 0.5

# What students need, asked for one page at a time, in turn.
QUERIES: tuple[dict[str, str], ...] = (
    {"employment_type": "Intern", "country": "IN", "sort": "recent"},
    {"seniority": "Entry-level", "country": "IN", "sort": "recent"},
)

_KINDS: dict[str, Kind] = {
    "Intern": "internship",
    "Full Time": "full_time",
    "Part Time": "part_time",
    "Contractor": "contract",
    "Temporary": "contract",
}
_SENIORITY = {
    "Entry-level": "entry",
    "Mid-level": "mid",
    "Senior": "senior",
    "Manager": "lead",
    "Director": "lead",
    "Executive": "lead",
}
_PERIODS = {
    "hourly": "an hour",
    "weekly": "a week",
    "fortnightly": "a fortnight",
    "monthly": "a month",
    "annual": "a year",
}
# A page of 20 listings is a few hundred kB; anything far larger is not one.
MAX_RESPONSE_BYTES = 8 * 1024 * 1024
_GUID = re.compile(
    r"^https://himalayas\.app/companies/([a-z0-9][a-z0-9-]{0,150})/jobs/([a-z0-9][a-z0-9-]{0,150})\Z"
)
_COUNTRY = re.compile(r"^[A-Za-z][A-Za-z .'()&,-]{1,59}$")
_CURRENCY = re.compile(r"^[A-Z]{3}$")


def _strings(value: Any, limit: int, max_chars: int) -> tuple[str, ...]:
    if not isinstance(value, list):
        return ()
    seen: list[str] = []
    for item in value:
        text = one_line(item, max_chars)
        if text and text not in seen:
            seen.append(text)
    return tuple(seen[:limit])


def _moment(value: Any) -> datetime | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    try:
        return datetime.fromtimestamp(int(value), UTC)
    except (OverflowError, OSError, ValueError):
        return None


def _salary(raw: dict[str, Any]) -> str:
    low, high = raw.get("minSalary"), raw.get("maxSalary")
    numbers = [
        int(n)
        for n in (low, high)
        if isinstance(n, int | float) and not isinstance(n, bool) and n > 0
    ]
    currency = raw.get("currency")
    if not numbers or not isinstance(currency, str) or not _CURRENCY.match(currency):
        return ""
    period = _PERIODS.get(str(raw.get("salaryPeriod") or "annual"), "a year")
    amount = " to ".join(f"{n:,}" for n in sorted(set(numbers)))
    return f"{currency} {amount} {period}"


def normalise(  # noqa: PLR0911 - one reason to reject after another
    raw: Any, now: datetime | None = None
) -> NormalisedJob | None:
    """One job from the API as a normalised listing, or None when it is malformed.

    Also None for kinds that are not jobs here (volunteer work, "other").
    """
    if not isinstance(raw, dict):
        return None
    guid = raw.get("guid")
    link = raw.get("applicationLink")
    if not isinstance(guid, str) or not _GUID.match(guid):
        return None
    if not isinstance(link, str) or not link.startswith("https://") or len(link) > 500:
        return None
    kind = _KINDS.get(str(raw.get("employmentType")))
    title = one_line(raw.get("title"), 200)
    company = one_line(raw.get("companyName"), 200)
    posted = _moment(raw.get("pubDate"))
    if kind is None or not title or not company or posted is None:
        return None
    now = now or datetime.now(UTC)
    if posted > now + timedelta(days=1):
        return None
    description = html_to_text(raw.get("description"), DESCRIPTION_MAX) or one_line(
        raw.get("excerpt"), 2000
    )
    if not description:
        return None

    levels = [_SENIORITY[s] for s in _strings(raw.get("seniority"), 10, 30) if s in _SENIORITY]
    if kind == "internship":
        levels.insert(0, "intern")
    restrictions = raw.get("locationRestrictions")
    if not isinstance(restrictions, list):
        return None
    countries = tuple(c for c in _strings(restrictions, 60, 60) if _COUNTRY.match(c))
    expires = _moment(raw.get("expiryDate"))
    return NormalisedJob(
        external_id=guid,
        title=title,
        company=company,
        kind=kind,
        description=description,
        # Used unchanged for every Apply button: their terms.
        apply_url=link,
        listing_url=guid,
        posted_at=posted,
        closes_at=expires if expires and expires > posted else None,
        seniority=tuple(dict.fromkeys(levels)),
        countries=countries,
        # No restriction listed means the role is open worldwide.
        worldwide=len(restrictions) == 0,
        is_remote=True,
        skills=tuple(s.lower() for s in _strings(raw.get("categories"), 40, 40)),
        categories=_strings(raw.get("parentCategories"), 20, 60),
        salary_text=_salary(raw),
    )


class HimalayasAdapter:
    key = "himalayas"

    def __init__(
        self,
        api_key: str | None = None,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        pause_seconds: float = PAUSE_SECONDS,
    ) -> None:
        headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        self._client = guarded_client(frozenset({HOST}), headers=headers, transport=transport)
        self._pause = pause_seconds

    async def aclose(self) -> None:
        await self._client.aclose()

    async def _get(self, path: str, params: dict[str, str] | None = None) -> httpx.Response:
        """One GET, with one short rate-limit wait and two retries of a server error."""
        waited = False
        for attempt in range(3):
            try:
                response = await self._client.get(f"{BASE_URL}{path}", params=params)
            except httpx.TimeoutException as exc:
                if attempt == 2:
                    raise SourceError("timeout") from exc
                await asyncio.sleep(self._pause * (2**attempt))
                continue
            except httpx.HTTPError as exc:
                raise SourceError("network_error") from exc
            if response.status_code == 429:
                header = response.headers.get("Retry-After", "")
                retry = int(header) if header.isdigit() else None
                if waited or retry is None or retry > MAX_WAIT_SECONDS:
                    raise SourceRateLimited(retry)
                waited = True
                await asyncio.sleep(retry)
                continue
            if response.status_code >= 500:
                if attempt == 2:
                    raise SourceError("source_unavailable")
                await asyncio.sleep(self._pause * (2**attempt))
                continue
            return response
        raise SourceError("source_unavailable")

    async def _search(self, query: dict[str, str], page: int) -> list[Any]:
        response = await self._get("/jobs/api/search", {**query, "page": str(page)})
        if response.status_code in (401, 403):
            raise SourceError("key_refused")
        if response.status_code != 200:
            raise SourceError(f"http_{response.status_code}")
        if len(response.content) > MAX_RESPONSE_BYTES:
            raise SourceError("too_large")
        try:
            body = response.json()
        except ValueError as exc:
            raise SourceError("not_json") from exc
        raw_jobs = body.get("jobs") if isinstance(body, dict) else None
        if not isinstance(raw_jobs, list):
            raise SourceError("unexpected_shape")
        return raw_jobs[:100]

    async def pages(self, budget: int) -> AsyncIterator[Page]:
        seen: set[str] = set()
        cutoff = datetime.now(UTC) - timedelta(days=MAX_AGE_DAYS)
        next_page = [1 for _ in QUERIES]
        open_queries = list(range(len(QUERIES)))
        used = 0
        while used < budget and open_queries:
            index = open_queries.pop(0)
            if used:
                await asyncio.sleep(self._pause)
            used += 1
            raw_jobs = await self._search(QUERIES[index], next_page[index])
            next_page[index] += 1
            if not raw_jobs:
                continue
            page = Page()
            normalised = [normalise(raw) for raw in raw_jobs]
            page.rejected = sum(1 for job in normalised if job is None)
            recent = [job for job in normalised if job is not None and job.posted_at >= cutoff]
            for job in recent:
                if job.external_id not in seen:
                    seen.add(job.external_id)
                    page.jobs.append(job)
            # Newest first: a page with nothing recent enough ends this query.
            if recent or page.rejected == len(raw_jobs):
                open_queries.append(index)
            yield page

    async def confirm(self, external_id: str) -> Confirmation:
        match = _GUID.match(external_id)
        if not match:
            return "gone"
        response = await self._get(f"/jobs/api/companies/{match[1]}/jobs/{match[2]}")
        if response.status_code == 200:
            return "open"
        if response.status_code in (404, 410):
            return "gone"
        return "unknown"
