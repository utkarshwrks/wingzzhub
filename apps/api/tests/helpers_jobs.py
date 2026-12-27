"""Shared helpers for the internships-and-jobs tests.

No test calls a real job source or a real AI provider. Listings come from
`ScriptedSource` (a test-only adapter) or from a mocked Himalayas transport,
text from the scripted `FakeProvider`, and vectors from `FakeEmbedder`. The
listings these helpers invent exist only in the throwaway test database.
"""

from __future__ import annotations

import io
import zipfile
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

import asyncpg
import httpx
from fastapi import FastAPI

from app.core import indexer, jobs_sync
from app.integrations.jobs.base import Confirmation, NormalisedJob, Page, SourceError
from tests.conftest import Actor, World
from tests.helpers_writing import Bench, bench

API = "/api/v1"
OPPS = f"{API}/opportunities"
OPENINGS = f"{API}/staff/opportunities/openings"
ADMIN = f"{API}/admin/opportunities"
JOBS_KEY = "jobs-worker-key-for-tests-0123456789abcdef"

WIPE = (
    "delete from app.job_explanations; delete from app.job_matches; "
    "delete from app.career_extractions; delete from app.career_profiles; "
    "delete from app.jobs; delete from app.job_sync_runs; "
    "update app.job_sources set last_started_at = null, last_finished_at = null, "
    "last_ok_at = null, last_error = null, last_added = 0, last_updated = 0, last_closed = 0, "
    "last_rejected = 0, is_enabled = (key <> 'adzuna'); "
    "delete from app.service_keys where name = 'jobs'"
)


def listing(n: int = 1, **changes: Any) -> NormalisedJob:
    """An invented listing, for the test database only."""
    fields: dict[str, Any] = {
        "external_id": f"https://himalayas.app/companies/zq-co-{n}/jobs/zq-role-{n}",
        "title": f"ZQ Python Intern {n}",
        "company": f"ZQ Company {n}",
        "kind": "internship",
        "description": "Build small data tools in Python and SQL with a mentor. " * 3,
        "apply_url": f"https://himalayas.app/companies/zq-co-{n}/jobs/zq-role-{n}?utm_source=api",
        "listing_url": f"https://himalayas.app/companies/zq-co-{n}/jobs/zq-role-{n}",
        "posted_at": datetime.now(UTC) - timedelta(days=2, minutes=n),
        "seniority": ("intern",),
        "countries": (),
        "worldwide": True,
        "is_remote": True,
        "skills": ("python", "sql"),
        "categories": ("Engineering",),
    }
    fields.update(changes)
    return NormalisedJob(**fields)


@dataclass
class ScriptedSource:
    """A source adapter for tests: it returns what it was given."""

    key: str = "himalayas"
    jobs: list[NormalisedJob] = field(default_factory=list)
    rejected: int = 0
    fail_with: str | None = None
    fail_after_pages: int = 0
    answers: dict[str, Confirmation] = field(default_factory=dict)
    confirmed: list[str] = field(default_factory=list)
    budgets: list[int] = field(default_factory=list)

    async def pages(self, budget: int) -> AsyncIterator[Page]:
        self.budgets.append(budget)
        starts = range(0, len(self.jobs), 20)
        for sent, start in enumerate(starts):
            if self.fail_with and sent >= self.fail_after_pages:
                raise SourceError(self.fail_with)
            if sent >= budget:
                return
            yield Page(
                jobs=self.jobs[start : start + 20], rejected=self.rejected if sent == 0 else 0
            )
        if self.fail_with:
            raise SourceError(self.fail_with)

    async def confirm(self, external_id: str) -> Confirmation:
        self.confirmed.append(external_id)
        return self.answers.get(external_id, "open")

    async def aclose(self) -> None:
        return None


@dataclass
class Desk:
    bench: Bench
    db: asyncpg.Pool[Any]
    app: FastAPI
    admin: Actor

    async def sync(self, source: ScriptedSource) -> jobs_sync.SyncReport:
        """A sync run as the jobs worker, then the search index worked."""
        report = await jobs_sync.sync_source(self.app.state.pool, source, JOBS_KEY)
        await self.index()
        return report

    async def index(self) -> None:
        for _ in range(20):
            done = await indexer.run_once(
                self.app.state.pool,
                self.bench.embedder,
                None,
                limit=50,
                actor=indexer.IndexActor(self.admin.id, self.admin.session_id),
            )
            if not done.claimed:
                break

    async def job_id(self, title: str) -> str:
        return str(await self.db.fetchval("select id from app.jobs where title = $1", title))


@asynccontextmanager
async def desk(app: FastAPI, db: asyncpg.Pool[Any], world: World) -> AsyncIterator[Desk]:
    """Empty job tables, a registered jobs worker key, scripted AI and a fake embedder."""
    await db.execute(WIPE)
    before = dict(
        await db.fetch(
            "select key, value from app.settings where key like 'jobs_%' or key like 'ai_cap_%'"
        )
    )
    await db.execute(
        "insert into app.service_keys (name, key_hash) "
        "values ('jobs', encode(sha256(convert_to($1, 'UTF8')), 'hex'))",
        JOBS_KEY,
    )
    had_adapters = getattr(app.state, "job_adapters", None)
    admin = await world.user("admin")
    try:
        async with bench(app, db, world, words=False) as made:
            yield Desk(bench=made, db=db, app=app, admin=admin)
    finally:
        app.state.job_adapters = had_adapters
        for key, value in before.items():
            await db.execute("update app.settings set value = $2 where key = $1", key, value)
        await db.execute(WIPE)
        await db.execute("delete from app.ai_index_jobs; delete from app.ai_chunks")


def profile_body(**changes: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "source": "form",
        "skills": ["Python", "SQL", "Excel"],
        "education": [{"degree": "B.Tech", "field": "Computer Science", "year": 2027}],
        "experience_level": "student",
        "past_roles": ["Campus ambassador"],
        "target_roles": ["Python intern", "Data analyst"],
        "locations": ["Bengaluru"],
        "remote_ok": True,
        "wants": "both",
        "seniority": ["intern", "entry", "junior"],
        "use_for_matching": True,
    }
    body.update(changes)
    return body


async def save_profile(client: httpx.AsyncClient, student: Actor, **changes: Any) -> dict[str, Any]:
    saved = await client.put(
        f"{OPPS}/profile", json=profile_body(**changes), headers=student.headers
    )
    assert saved.status_code == 200, saved.text
    data: dict[str, Any] = saved.json()
    return data


def opening_body(**changes: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "title": "ZQ Marketing Intern",
        "company": "ZQ Local Traders",
        "kind": "internship",
        "location": "Lucknow",
        "is_remote": False,
        "salary_text": "Rs 8,000 a month",
        "skills": ["Excel", "Communication"],
        "seniority": ["intern"],
        "description": "Help the sales team with customer calls, follow-ups and weekly reports.",
        "apply_url": "https://example.org/apply/zq-marketing",
        "closes_at": (datetime.now(UTC) + timedelta(days=20)).isoformat(),
        "is_published": True,
    }
    body.update(changes)
    return body


RESUME_TEXT = (
    "Zubin Qureshi\nzubin.qureshi@example.com | +91 98765 43210\n"
    "Final-year B.Tech student in Computer Science, graduating in 2027.\n"
    "Skills: Python, SQL, Excel, public speaking.\n"
    "Experience: Campus ambassador for a coding club; built a small attendance tool in Python.\n"
    "Looking for a Python or data internship in Bengaluru or remote.\n"
)


def draft_reply(**changes: Any) -> dict[str, Any]:
    reply: dict[str, Any] = {
        "skills": ["Python", "SQL", "Excel", "Public Speaking"],
        "education": [{"degree": "B.Tech", "field": "Computer Science", "year": 2027}],
        "experience_level": "student",
        "past_roles": ["Campus ambassador"],
        "target_roles": ["Python intern", "Data analyst intern"],
        "locations": ["Bengaluru"],
        "remote_ok": True,
        "wants": "internships",
    }
    reply.update(changes)
    return reply


def fit_reply(**changes: Any) -> dict[str, Any]:
    reply: dict[str, Any] = {
        "summary": "Your Python and SQL fit this internship well. You have less to show for teamwork.",
        "why_it_fits": ["The listing asks for Python and SQL, which your profile lists."],
        "gaps": ["It mentions working with a mentor on data tools; show one finished project."],
        "next_steps": ["Put your attendance tool on your resume with what it does."],
    }
    reply.update(changes)
    return reply


def pdf_bytes(lines: list[str]) -> bytes:
    """A small one-page PDF with a text layer, written by hand."""
    text = " ".join(
        f"({line.replace(chr(92), '').replace('(', '').replace(')', '')}) Tj 0 -14 Td"
        for line in lines
    )
    stream = f"BT /F1 11 Tf 40 780 Td {text} ET".encode("latin-1", "replace")
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R "
        b"/Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = io.BytesIO()
    out.write(b"%PDF-1.4\n")
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(out.tell())
        out.write(f"{number} 0 obj\n".encode() + body + b"\nendobj\n")
    xref = out.tell()
    out.write(f"xref\n0 {len(objects) + 1}\n".encode())
    out.write(b"0000000000 65535 f \n")
    for offset in offsets:
        out.write(f"{offset:010d} 00000 n \n".encode())
    out.write(
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    )
    return out.getvalue()


def docx_bytes(lines: list[str], *, extra: bytes = b"") -> bytes:
    """A minimal DOCX: the parts a reader needs, and nothing else."""
    ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    body = "".join(f"<w:p><w:r><w:t>{line}</w:t></w:r></w:p>" for line in lines)
    document = (
        f'<?xml version="1.0" encoding="UTF-8"?>{extra.decode()}'
        f'<w:document xmlns:w="{ns}"><w:body>{body}</w:body></w:document>'
    ).encode()
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(
            "[Content_Types].xml",
            '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/'
            'content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
        )
        archive.writestr("word/document.xml", document)
    return out.getvalue()
