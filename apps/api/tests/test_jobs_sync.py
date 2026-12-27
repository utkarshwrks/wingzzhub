"""Job sources and the sync: normalising, the allow-list, freshness, and failure."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from typing import Any

import asyncpg
import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI

from app.core import jobs_sync, outbound
from app.core.html_text import html_to_text
from app.integrations.ai import embeddings, gemini, groq
from app.integrations.jobs import himalayas, registry
from app.integrations.jobs.adzuna import AdzunaSlot
from app.integrations.jobs.base import SourceError, SourceNotConnectedError, SourceRateLimited
from app.integrations.jobs.himalayas import HimalayasAdapter, normalise
from tests.conftest import World
from tests.helpers_jobs import JOBS_KEY, Desk, ScriptedSource, desk, listing

NOW = datetime.now(UTC)


def raw(n: int = 1, **changes: Any) -> dict[str, Any]:
    """One job as the Himalayas API returns it (their documented shape)."""
    job: dict[str, Any] = {
        "title": f"  Junior Data Analyst {n} ",
        "excerpt": "Work with the analytics team.",
        "companyName": "ZQ Analytics",
        "companySlug": "zq-analytics",
        "companyLogo": "",
        "employmentType": "Full Time",
        "minSalary": 600000,
        "maxSalary": 900000,
        "salaryPeriod": "annual",
        "currency": "INR",
        "seniority": ["Entry-level"],
        "locationRestrictions": ["India", "Sri Lanka"],
        "timezoneRestrictions": [5.5],
        "categories": ["SQL", "Data Analysis", "SQL"],
        "parentCategories": ["Data"],
        "description": (
            "<h2>About the role</h2><p>Build <b>dashboards</b> &amp; reports.</p>"
            "<ul><li>SQL</li><li>Excel</li></ul>"
            "<script>alert('x')</script><a href='https://evil.example/x' onclick='x()'>Apply</a>"
        ),
        "pubDate": int((NOW - timedelta(days=3)).timestamp()),
        "expiryDate": int((NOW + timedelta(days=30)).timestamp()),
        "applicationLink": f"https://himalayas.app/companies/zq-analytics/jobs/analyst-{n}?utm_source=api",
        "guid": f"https://himalayas.app/companies/zq-analytics/jobs/analyst-{n}",
    }
    job.update(changes)
    return job


# --- Normalising ---------------------------------------------------------------


def test_a_job_is_normalised_and_its_links_are_kept_exactly() -> None:
    job = normalise(raw())
    assert job is not None
    assert (job.title, job.company, job.kind) == (
        "Junior Data Analyst 1",
        "ZQ Analytics",
        "full_time",
    )
    # Their terms: the application link unchanged, and a link to the listing itself.
    assert job.apply_url == raw()["applicationLink"]
    assert job.listing_url == job.external_id == raw()["guid"]
    assert job.seniority == ("entry",) and job.countries == ("India", "Sri Lanka")
    assert job.is_remote and not job.worldwide
    assert job.skills == ("sql", "data analysis") and job.categories == ("Data",)
    assert job.salary_text == "INR 600,000 to 900,000 a year"
    assert job.closes_at is not None and job.closes_at > job.posted_at

    worldwide = normalise(raw(locationRestrictions=[], employmentType="Intern", seniority=[]))
    assert worldwide is not None and worldwide.worldwide and worldwide.countries == ()
    assert worldwide.kind == "internship" and worldwide.seniority == ("intern",)


def test_source_html_becomes_plain_text_and_nothing_else() -> None:
    job = normalise(raw())
    assert job is not None
    assert (
        job.description
        == "About the role\n\nBuild dashboards & reports.\n\n- SQL\n- Excel\n\nApply"
    )
    for gone in ("<", ">", "alert", "evil.example", "onclick", "href"):
        assert gone not in job.description
    assert (
        html_to_text("<p>a<br>b</p><style>p{}</style><p>c &lt;3 years</p>", 100)
        == "a\nb\n\nc <3 years"
    )
    # However tags are nested or broken, what comes out is text: it is shown as text.
    assert "<script" not in html_to_text("<scr<script>x</script>ipt>alert(1)</script>ok", 100)
    assert html_to_text("x" * 50, 10) == "x" * 10
    assert html_to_text(None, 10) == "" and html_to_text(["<p>x</p>"], 10) == ""


@pytest.mark.parametrize(
    "broken",
    [
        {"guid": "https://evil.example/companies/a/jobs/b"},
        {"guid": "https://himalayas.app/companies/a/jobs/b?x=1"},
        {"guid": 7},
        {"applicationLink": "http://himalayas.app/x"},
        {"applicationLink": "javascript:alert(1)"},
        {"applicationLink": "https://himalayas.app/" + "a" * 600},
        {"title": ""},
        {"title": ["x"]},
        {"companyName": None},
        {"employmentType": "Volunteer"},
        {"employmentType": "Other"},
        {"pubDate": "yesterday"},
        {"pubDate": True},
        {"pubDate": int((NOW + timedelta(days=5)).timestamp())},
        {"locationRestrictions": "India"},
        {"description": "", "excerpt": ""},
    ],
)
def test_a_malformed_job_is_rejected(broken: dict[str, Any]) -> None:
    assert normalise(raw(**broken)) is None


def test_a_listing_address_with_anything_after_it_is_rejected() -> None:
    good = "https://himalayas.app/companies/zq-analytics/jobs/analyst-1"
    assert himalayas._GUID.match(good)
    for tail in ("\n", "\n/../x", "?a=1", "/", " "):
        assert himalayas._GUID.match(good + tail) is None, repr(tail)


def test_what_is_not_an_object_is_rejected() -> None:
    for value in (None, "job", 3, ["job"], {}):
        assert normalise(value) is None


# --- The adapter ---------------------------------------------------------------


def served(pages: dict[tuple[str, str], Any], seen: list[httpx.Request]) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.path == "/jobs/api/search":
            kind = request.url.params.get("employment_type") or request.url.params.get("seniority")
            answer = pages.get((str(kind), request.url.params["page"]), {"jobs": []})
        else:
            answer = pages.get(("job", request.url.path), httpx.Response(404, json={"ok": False}))
        return answer if isinstance(answer, httpx.Response) else httpx.Response(200, json=answer)

    return httpx.MockTransport(handler)


async def collect(adapter: HimalayasAdapter, budget: int) -> list[Any]:
    return [page async for page in adapter.pages(budget)]


async def test_it_asks_only_for_what_students_need_newest_first() -> None:
    seen: list[httpx.Request] = []
    pages = {
        ("Intern", "1"): {"jobs": [raw(1, employmentType="Intern"), raw(2), {"broken": True}]},
        ("Intern", "2"): {"jobs": []},
        ("Entry-level", "1"): {"jobs": [raw(2), raw(3)]},
    }
    adapter = HimalayasAdapter(transport=served(pages, seen), pause_seconds=0)
    got = await collect(adapter, 10)
    await adapter.aclose()
    assert [[j.title for j in p.jobs] for p in got] == [
        ["Junior Data Analyst 1", "Junior Data Analyst 2"],
        ["Junior Data Analyst 3"],  # the second sight of job 2 is dropped
    ]
    assert got[0].rejected == 1
    queries = [dict(r.url.params) for r in seen]
    assert queries[0] == {
        "employment_type": "Intern",
        "country": "IN",
        "sort": "recent",
        "page": "1",
    }
    assert queries[1] == {
        "seniority": "Entry-level",
        "country": "IN",
        "sort": "recent",
        "page": "1",
    }
    # an empty page ends a query; the whole feed is never crawled
    assert all(r.url.path == "/jobs/api/search" and r.url.host == "himalayas.app" for r in seen)
    assert len(seen) == 4
    assert seen[0].headers["user-agent"].startswith("WINGZHub-jobs-sync/")
    assert "authorization" not in seen[0].headers


async def test_the_page_budget_is_a_ceiling_and_a_key_goes_in_the_header_only() -> None:
    seen: list[httpx.Request] = []
    pages = {
        (kind, str(n)): {"jobs": [raw(n * 10 + i)]}
        for n in range(1, 30)
        for i, kind in enumerate(("Intern", "Entry-level"))
    }
    adapter = HimalayasAdapter("hml_test_key", transport=served(pages, seen), pause_seconds=0)
    await collect(adapter, 5)
    await adapter.aclose()
    assert len(seen) == 5
    assert seen[0].headers["authorization"] == "Bearer hml_test_key"
    assert all("hml_test_key" not in str(r.url) for r in seen)


async def test_a_page_of_only_old_jobs_ends_that_query() -> None:
    seen: list[httpx.Request] = []
    old = int((NOW - timedelta(days=60)).timestamp())
    pages = {
        ("Intern", "1"): {"jobs": [raw(1, pubDate=old)]},
        ("Intern", "2"): {"jobs": [raw(2)]},
    }
    adapter = HimalayasAdapter(transport=served(pages, seen), pause_seconds=0)
    got = await collect(adapter, 10)
    await adapter.aclose()
    assert [len(p.jobs) for p in got] == [0]
    assert [r.url.params["page"] for r in seen if "employment_type" in r.url.params] == ["1"]


async def test_a_rate_limit_is_obeyed(monkeypatch: pytest.MonkeyPatch) -> None:
    waits: list[float] = []

    async def no_sleep(seconds: float) -> None:
        waits.append(seconds)

    monkeypatch.setattr(himalayas.asyncio, "sleep", no_sleep)
    seen: list[httpx.Request] = []
    answers = iter(
        [
            httpx.Response(429, headers={"Retry-After": "7"}),
            httpx.Response(200, json={"jobs": [raw()]}),
        ]
    )
    adapter = HimalayasAdapter(
        transport=httpx.MockTransport(lambda r: (seen.append(r), next(answers))[1]), pause_seconds=0
    )
    got = [page async for page in adapter.pages(1)]
    assert len(got) == 1 and 7 in waits and len(seen) == 2

    # A long wait, or a second refusal, ends the run instead.
    for headers in ({"Retry-After": "600"}, {}):
        adapter = HimalayasAdapter(
            transport=httpx.MockTransport(lambda r, h=headers: httpx.Response(429, headers=h)),
            pause_seconds=0,
        )
        with pytest.raises(SourceRateLimited) as caught:
            await collect(adapter, 3)
        assert caught.value.code == "rate_limited"


@pytest.mark.parametrize(
    ("answer", "code"),
    [
        (httpx.Response(503), "source_unavailable"),
        (httpx.Response(401), "key_refused"),
        (httpx.Response(400), "http_400"),
        (httpx.Response(200, text="<html>maintenance</html>"), "not_json"),
        (httpx.Response(200, json={"jobs": "none"}), "unexpected_shape"),
        (httpx.Response(200, json=["x"]), "unexpected_shape"),
    ],
)
async def test_a_source_that_answers_badly_gives_a_short_reason(
    answer: httpx.Response, code: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        return answer

    adapter = HimalayasAdapter(transport=httpx.MockTransport(handler), pause_seconds=0)
    with pytest.raises(SourceError) as caught:
        await collect(adapter, 3)
    assert caught.value.code == code
    # a server error is tried three times, with a growing wait; nothing else is retried
    assert len(calls) == (3 if code == "source_unavailable" else 1)


async def test_a_timeout_and_a_dropped_connection_are_reasons_too() -> None:
    def slow(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down", request=request)

    for handler, code in ((slow, "timeout"), (down, "network_error")):
        adapter = HimalayasAdapter(transport=httpx.MockTransport(handler), pause_seconds=0)
        with pytest.raises(SourceError) as caught:
            await collect(adapter, 2)
        assert caught.value.code == code


async def test_one_job_is_confirmed_by_its_own_address() -> None:
    seen: list[httpx.Request] = []
    pages = {
        ("job", "/jobs/api/companies/zq-analytics/jobs/analyst-1"): {"job": raw(1)},
        ("job", "/jobs/api/companies/zq-analytics/jobs/analyst-2"): httpx.Response(
            410, json={"ok": False, "expired": True}
        ),
        ("job", "/jobs/api/companies/zq-analytics/jobs/analyst-4"): httpx.Response(500),
    }
    adapter = HimalayasAdapter(transport=served(pages, seen), pause_seconds=0)
    base = "https://himalayas.app/companies/zq-analytics/jobs/analyst-"
    assert await adapter.confirm(base + "1") == "open"
    assert await adapter.confirm(base + "2") == "gone"
    assert await adapter.confirm(base + "3") == "gone"  # 404
    with pytest.raises(SourceError):
        await adapter.confirm(base + "4")
    # an id that is not one of their addresses is never turned into a request
    before = len(seen)
    assert await adapter.confirm("https://evil.example/companies/a/jobs/b") == "gone"
    assert len(seen) == before
    await adapter.aclose()


# --- The allow-list ------------------------------------------------------------


async def test_a_call_to_any_other_host_is_refused_before_it_is_sent() -> None:
    sent: list[httpx.Request] = []
    inner = httpx.MockTransport(
        lambda r: (
            sent.append(r),
            httpx.Response(302, headers={"Location": "https://evil.example/"}),
        )[1]
    )
    client = outbound.guarded_client(
        frozenset({"himalayas.app"}), headers={"User-Agent": "t"}, transport=inner
    )
    for url in (
        "https://evil.example/jobs",
        "http://himalayas.app/jobs/api",  # not https
        "https://himalayas.app:8443/jobs/api",
        "https://user:pw@himalayas.app/jobs/api",
        "https://himalayas.app.evil.example/",
        "https://169.254.169.254/latest/meta-data",
        "https://api.groq.com/openai/v1",  # allowed elsewhere, not for this client
    ):
        with pytest.raises(outbound.HostNotAllowedError):
            await client.get(url)
    assert sent == []
    # a redirect is an address the other side chose: it is not followed
    answer = await client.get("https://himalayas.app/jobs/api")
    assert answer.status_code == 302 and len(sent) == 1
    await client.aclose()
    with pytest.raises(ValueError, match="allow-list"):
        outbound.guarded_client(frozenset({"evil.example"}), headers={})


def test_every_outbound_host_is_on_the_list() -> None:
    for url in (
        groq.DEFAULT_BASE_URL,
        gemini.DEFAULT_BASE_URL,
        embeddings.DEFAULT_BASE_URL,
        himalayas.BASE_URL,
    ):
        assert outbound.is_allowed(url), url
    assert {
        "himalayas.app", "api.groq.com", "generativelanguage.googleapis.com",
    } == outbound.ALLOWED_HOSTS  # fmt: skip
    assert not outbound.is_allowed("https://www.linkedin.com/jobs")
    assert not outbound.is_allowed("https://in.indeed.com/jobs")


async def test_the_empty_slot_is_not_connected_and_is_never_built() -> None:
    slot = AdzunaSlot()
    with pytest.raises(SourceNotConnectedError):
        await slot.confirm("x")
    with pytest.raises(SourceNotConnectedError):
        _ = [p async for p in slot.pages(1)]

    class Settings:
        himalayas_api_key = None

    built = registry.build(Settings())
    assert [a.key for a in built] == ["himalayas"]
    for adapter in built:
        await adapter.aclose()


# --- The sync, against the database ----------------------------------------------


@pytest_asyncio.fixture
async def room(app: FastAPI, admin_db: asyncpg.Pool[Any], world: World) -> AsyncIterator[Desk]:
    async with desk(app, admin_db, world) as made:
        yield made


async def test_a_sync_stores_listings_once_however_often_it_runs(room: Desk) -> None:
    source = ScriptedSource(jobs=[listing(n) for n in range(1, 26)], rejected=2)
    first = await room.sync(source)
    assert (first.status, first.added, first.updated, first.rejected, first.pages) == (
        "ok",
        25,
        0,
        2,
        2,
    )
    await room.db.execute("update app.job_sources set last_started_at = null")
    second = await room.sync(source)
    assert (second.status, second.added, second.updated) == ("ok", 0, 25)
    assert await room.db.fetchval("select count(*) from app.jobs") == 25
    row = await room.db.fetchrow("select * from app.job_sources where key = 'himalayas'")
    assert row["last_error"] is None and row["last_ok_at"] is not None
    assert (row["last_added"], row["last_updated"], row["last_rejected"]) == (0, 25, 2)
    assert await room.db.fetchval("select count(*) from app.job_sync_runs where ok") == 2
    # one search chunk a listing, made from its title, skills and description
    chunks = await room.db.fetch(
        "select title, body, visibility from app.ai_chunks where source_type = 'job'"
    )
    assert len(chunks) == 25 and {c["visibility"] for c in chunks} == {"students"}
    assert "Skills: python, sql" in chunks[0]["body"] and " at ZQ Company" in chunks[0]["title"]
    assert source.budgets == [10, 10]


async def test_the_database_rejects_what_is_malformed(room: Desk, as_api: Any) -> None:
    good = listing(1).as_record()
    bad = [
        {**good, "external_id": "b1", "kind": "volunteer"},
        {**good, "external_id": "b2", "apply_url": "http://insecure.example/x"},
        {**good, "external_id": "b3", "apply_url": "javascript:alert(1)"},
        {**good, "external_id": "b4", "posted_at": "2026-13-45T00:00:00+00:00"},
        {**good, "external_id": "b5", "posted_at": "soon"},
        {**good, "external_id": "b6", "title": ""},
        {**good, "external_id": "b7", "description": ""},
        {**good, "external_id": "b8", "skills": "python"},
        {**good, "external_id": "b9", "seniority": ["wizard"]},
        {**good, "external_id": "b10", "listing_url": "https://user:pw@evil.example/"},
        {**good, "external_id": "b11", "countries": [7]},
        {
            **good,
            "external_id": "b12",
            "posted_at": (NOW + timedelta(days=9)).isoformat(timespec="seconds"),
        },
        "not an object",
    ]
    rows = await as_api.run(
        room.admin, "select app.upsert_jobs('himalayas', $1::jsonb) as r", json.dumps([good, *bad])
    )
    counts = json.loads(rows[0]["r"])
    assert (counts["added"], counts["rejected"]) == (1, len(bad))
    assert await room.db.fetchval("select count(*) from app.jobs") == 1


async def test_when_the_source_is_down_the_last_good_data_stays(room: Desk) -> None:
    await room.sync(ScriptedSource(jobs=[listing(n) for n in range(1, 6)]))
    await room.db.execute("update app.job_sources set last_started_at = null")
    failed = await room.sync(ScriptedSource(jobs=[listing(9)], fail_with="source_unavailable"))
    assert (failed.status, failed.error, failed.added) == ("failed", "source_unavailable", 0)
    assert await room.db.fetchval("select count(*) from app.jobs where status = 'open'") == 5
    row = await room.db.fetchrow("select * from app.job_sources where key = 'himalayas'")
    assert row["last_error"] == "source_unavailable"
    assert row["last_ok_at"] < row["last_finished_at"]
    assert not await room.db.fetchval(
        "select ok from app.job_sync_runs order by finished_at desc limit 1"
    )

    # A failure part way keeps the pages that did arrive.
    await room.db.execute("update app.job_sources set last_started_at = null")
    part = await room.sync(
        ScriptedSource(
            jobs=[listing(n) for n in range(20, 60)], fail_with="timeout", fail_after_pages=1
        )
    )
    assert (part.status, part.error, part.added) == ("failed", "timeout", 20)
    assert await room.db.fetchval("select count(*) from app.jobs where status = 'open'") == 25


async def test_listings_the_source_no_longer_has_are_closed(room: Desk) -> None:
    await room.sync(ScriptedSource(jobs=[listing(n) for n in range(1, 5)]))
    await room.db.execute(
        "update app.jobs set last_confirmed_at = now() - interval '3 days'; "
        "update app.job_sources set last_started_at = null"
    )
    gone = listing(2).external_id
    source = ScriptedSource(
        jobs=[listing(1)], answers={gone: "gone", listing(3).external_id: "unknown"}
    )
    report = await room.sync(source)
    assert (report.checked, report.gone, report.closed) == (3, 1, 1)
    assert listing(1).external_id not in source.confirmed  # seen in this run already
    rows = {r["external_id"]: r for r in await room.db.fetch("select * from app.jobs")}
    assert (rows[gone]["status"], rows[gone]["closed_reason"]) == ("closed", "gone")
    assert rows[listing(4).external_id]["last_confirmed_at"] > NOW - timedelta(minutes=5)
    # "unknown" proves nothing either way
    assert rows[listing(3).external_id]["last_confirmed_at"] < NOW - timedelta(days=2)
    assert rows[listing(3).external_id]["status"] == "open"
    # its search chunk went with it
    assert (
        await room.db.fetchval(
            "select count(*) from app.ai_chunks where source_type = 'job' and source_id = $1",
            rows[gone]["id"],
        )
        == 0
    )

    # The source shows it again: it is open again.
    await room.db.execute("update app.job_sources set last_started_at = null")
    await room.sync(ScriptedSource(jobs=[listing(2)]))
    assert (
        await room.db.fetchval("select status from app.jobs where external_id = $1", gone) == "open"
    )


async def test_old_and_expired_listings_close_and_are_deleted_after_30_days(room: Desk) -> None:
    await room.sync(ScriptedSource(jobs=[listing(n) for n in range(1, 5)]))
    ids = {
        n: await room.db.fetchval(
            "select id from app.jobs where external_id = $1", listing(n).external_id
        )
        for n in range(1, 5)
    }
    await room.db.execute(
        "update app.jobs set posted_at = now() - interval '46 days' where id = $1", ids[1]
    )
    await room.db.execute(
        "update app.jobs set closes_at = now() - interval '1 minute' where id = $1", ids[2]
    )
    await room.db.execute(
        "update app.jobs set status = 'closed', closed_at = now() - interval '31 days', "
        "closed_reason = 'gone' where id = $1", ids[3],
    )  # fmt: skip
    # Not live at once, before any sync has run.
    live = await room.db.fetch("select id from app.jobs j where app.job_is_live(j)")
    assert {r["id"] for r in live} == {ids[4]}
    await room.db.execute("update app.job_sources set last_started_at = null")
    report = await room.sync(ScriptedSource(jobs=[]))
    assert report.closed == 2
    rows = {r["id"]: r for r in await room.db.fetch("select * from app.jobs")}
    assert (
        rows[ids[1]]["closed_reason"] == "old" and rows[ids[2]]["closed_reason"] == "closing_date"
    )
    assert ids[3] not in rows  # deleted, with its vectors
    assert (
        await room.db.fetchval("select count(*) from app.ai_chunks where source_type = 'job'") == 1
    )


async def test_the_cap_on_open_listings_holds(room: Desk) -> None:
    await room.db.execute(
        "update app.settings set min_value = 1, value = 3 where key = 'jobs_max_open'"
    )
    try:
        report = await room.sync(ScriptedSource(jobs=[listing(n) for n in range(1, 8)]))
        assert (report.added, report.capped) == (3, 4)
        assert await room.db.fetchval("select count(*) from app.jobs where status = 'open'") == 3
    finally:
        await room.db.execute(
            "update app.settings set min_value = 100, value = 5000 where key = 'jobs_max_open'"
        )


async def test_the_same_job_from_two_places_is_shown_once(room: Desk) -> None:
    twin = listing(
        2, title="zq  PYTHON intern 1!", company="ZQ Company 1", posted_at=NOW - timedelta(days=1)
    )
    await room.sync(ScriptedSource(jobs=[listing(1), twin, listing(3)]))
    rows = {r["external_id"]: r for r in await room.db.fetch("select * from app.jobs")}
    keeper = rows[listing(1).external_id]
    assert rows[twin.external_id]["duplicate_of"] == keeper["id"] and keeper["duplicate_of"] is None
    assert await room.db.fetchval("select count(*) from app.jobs j where app.job_is_live(j)") == 2
    # the keeper closes: the other one takes its place
    await room.db.execute(
        "update app.jobs set last_confirmed_at = now() - interval '1 day'; "
        "update app.job_sources set last_started_at = null"
    )
    await room.sync(ScriptedSource(jobs=[], answers={listing(1).external_id: "gone"}))
    assert (
        await room.db.fetchval(
            "select duplicate_of from app.jobs where external_id = $1", twin.external_id
        )
        is None
    )


async def test_only_the_worker_or_an_admin_can_sync(
    room: Desk, world: World, as_api: Any, app: FastAPI
) -> None:
    student, trainer = await world.user("student"), await world.user("trainer")
    for actor in (None, student, trainer):
        for call in (
            "select app.begin_job_sync('himalayas')",
            "select app.upsert_jobs('himalayas', '[]'::jsonb)",
            "select * from app.jobs_to_confirm('himalayas', 5)",
            "select app.confirm_jobs('himalayas', '{}', '{}')",
            "select app.finish_job_sync('himalayas', null, 0, 0, 0, 0)",
        ):
            with pytest.raises(asyncpg.InsufficientPrivilegeError):
                await as_api.run(actor, call)
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await jobs_sync.sync_source(app.state.pool, ScriptedSource(), "x" * 40)
    ok = await jobs_sync.sync_source(app.state.pool, ScriptedSource(jobs=[listing(1)]), JOBS_KEY)
    assert ok.added == 1
    # the academy's openings and the empty slot are not synced
    for key in ("academy", "adzuna"):
        with pytest.raises(asyncpg.PostgresError):
            await as_api.run(room.admin, f"select app.upsert_jobs('{key}', '[]'::jsonb)")
    off = await jobs_sync.sync_source(app.state.pool, ScriptedSource(key="adzuna"), JOBS_KEY)
    assert off.status == "off"


async def test_two_runs_at_once_do_not_overlap(room: Desk, app: FastAPI) -> None:
    await room.db.execute(
        "update app.job_sources set last_started_at = now(), last_finished_at = null where key = 'himalayas'"
    )
    busy = await jobs_sync.sync_source(app.state.pool, ScriptedSource(jobs=[listing(1)]), JOBS_KEY)
    assert busy.status == "busy" and await room.db.fetchval("select count(*) from app.jobs") == 0
    # a run that died is not waited for beyond ten minutes
    await room.db.execute(
        "update app.job_sources set last_started_at = now() - interval '11 minutes'"
    )
    assert (
        await jobs_sync.sync_source(app.state.pool, ScriptedSource(jobs=[listing(1)]), JOBS_KEY)
    ).added == 1


async def test_the_operator_script_needs_its_key(
    monkeypatch: pytest.MonkeyPatch, capsys: Any
) -> None:
    from scripts import sync_jobs

    class NoKey:
        jobs_worker_key = None

    monkeypatch.setattr(sync_jobs, "get_settings", NoKey)
    assert await sync_jobs.run(None) == sync_jobs.EXIT_NOT_CONFIGURED
    assert "JOBS_WORKER_KEY" in capsys.readouterr().out
