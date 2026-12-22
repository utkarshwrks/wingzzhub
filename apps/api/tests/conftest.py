"""Test harness.

Tests run against a real Postgres with the real migrations applied, so the
row-level security policies are exercised exactly as written. The database is
always local and throwaway:

- in CI, the Postgres service container (TEST_DATABASE_ADMIN_URL);
- on a laptop, a temporary Postgres started by the `pgserver` package.

No test ever talks to Supabase. Supabase Auth is replaced by a fake.
"""

from __future__ import annotations

import os
import shutil
import tempfile
import time
import uuid
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from uuid import UUID

import asyncpg
import httpx
import jwt
import pytest
import pytest_asyncio
from fastapi import FastAPI

from app.core.config import Settings
from app.integrations.email import EmailAttachment, EmailSendError
from app.integrations.storage import (
    Disposition,
    StorageError,
    StorageMissingError,
    UploadedPart,
)
from app.integrations.supabase_admin import AuthAdminError
from app.main import create_app

REPO_ROOT = Path(__file__).resolve().parents[3]
MIGRATIONS = REPO_ROOT / "supabase" / "migrations"
STUB = Path(__file__).parent / "sql" / "supabase_stub.sql"

JWT_SECRET = "test-jwt-secret-that-is-long-enough-123456"
SUPABASE_URL = "http://supabase.test"
ISSUER = f"{SUPABASE_URL}/auth/v1"
API_ROLE_PASSWORD = "test-only-password"


def derive_dsn(admin_url: str, *, user: str, password: str, database: str) -> str:
    """Same server as the admin URL, different user and database."""
    parts = urlsplit(admin_url)
    host = parts.hostname or ""
    port = f":{parts.port}" if parts.port else ""
    netloc = f"{user}:{password}@{host}{port}"
    query = dict(parse_qsl(parts.query))
    return urlunsplit((parts.scheme, netloc, f"/{database}", urlencode(query), ""))


@pytest.fixture(scope="session")
def admin_url() -> Iterator[str]:
    """Superuser URL of a throwaway Postgres server."""
    configured = os.environ.get("TEST_DATABASE_ADMIN_URL")
    if configured:
        host = urlsplit(configured).hostname or ""
        if host not in ("localhost", "127.0.0.1", "::1", "postgres"):
            # Tests create and drop databases. They must never run against a
            # hosted project.
            raise RuntimeError("TEST_DATABASE_ADMIN_URL must point at a local Postgres")
        yield configured
        return

    import pgserver

    data_dir = tempfile.mkdtemp(prefix="wingz-pg-")
    server = pgserver.get_server(data_dir)
    try:
        yield server.get_uri()
    finally:
        server.cleanup()
        shutil.rmtree(data_dir, ignore_errors=True)


@dataclass
class Database:
    admin_dsn: str
    api_dsn: str


@pytest_asyncio.fixture(scope="session")
async def database(admin_url: str) -> AsyncIterator[Database]:
    name = f"wingz_test_{uuid.uuid4().hex[:10]}"
    root = await asyncpg.connect(admin_url)
    await root.execute(f'create database "{name}"')

    admin_dsn = derive_dsn(
        admin_url,
        user=urlsplit(admin_url).username or "postgres",
        password=urlsplit(admin_url).password or "",
        database=name,
    )
    conn = await asyncpg.connect(admin_dsn)
    try:
        await conn.execute(STUB.read_text())
        for migration in sorted(MIGRATIONS.glob("*.sql")):
            await conn.execute(migration.read_text())
        # Migrations create the role without a login; each environment enables it.
        await conn.execute(f"alter role wingz_api with login password '{API_ROLE_PASSWORD}'")
    finally:
        await conn.close()

    try:
        yield Database(
            admin_dsn=admin_dsn,
            api_dsn=derive_dsn(
                admin_url, user="wingz_api", password=API_ROLE_PASSWORD, database=name
            ),
        )
    finally:
        await root.execute(f'drop database if exists "{name}" with (force)')
        await root.close()


@pytest_asyncio.fixture(scope="session")
async def admin_db(database: Database) -> AsyncIterator[asyncpg.Pool[Any]]:
    """Superuser pool for arranging test data. The API never uses it."""
    pool = await asyncpg.create_pool(database.admin_dsn, min_size=1, max_size=4)
    assert pool is not None
    yield pool
    await pool.close()


class FakeAuthAdmin:
    """Stands in for Supabase Auth's admin API."""

    def __init__(self, admin_db: asyncpg.Pool[Any]) -> None:
        self._db = admin_db
        self.passwords: dict[UUID, str] = {}
        self.banned: dict[UUID, bool] = {}
        self.deleted: list[UUID] = []
        self.fail_next_create: str | None = None

    async def create_user(self, email: str, password: str, full_name: str) -> UUID:
        if self.fail_next_create:
            code, self.fail_next_create = self.fail_next_create, None
            raise AuthAdminError(code)
        try:
            user_id: UUID = await self._db.fetchval(
                "insert into auth.users (email, raw_user_meta_data) "
                "values ($1, jsonb_build_object('full_name', $2::text)) returning id",
                email,
                full_name,
            )
        except asyncpg.UniqueViolationError as exc:
            raise AuthAdminError("email_exists") from exc
        self.passwords[user_id] = password
        return user_id

    async def delete_user(self, user_id: UUID) -> None:
        await self._db.execute("delete from auth.users where id = $1", user_id)
        self.deleted.append(user_id)

    async def set_password(self, user_id: UUID, password: str) -> None:
        self.passwords[user_id] = password

    async def set_banned(self, user_id: UUID, banned: bool) -> None:
        self.banned[user_id] = banned

    async def aclose(self) -> None:
        return None


class PartRefusedError(Exception):
    """Storage refused a PUT to a part URL (403 SignatureDoesNotMatch on real storage)."""


class FakeStorage:
    """An in-memory stand-in for the private bucket, implementing the whole Storage protocol.

    It really keeps the bytes of every part and every object, so the API's
    size checks and content sniffing run against real data. `put_part` plays
    the browser: it sends bytes to a presigned part URL.
    """

    def __init__(self) -> None:
        self.objects: dict[str, bytes] = {}
        self.content_types: dict[str, str] = {}
        # multipart id -> (key, {part number: bytes})
        self.multiparts: dict[str, tuple[str, dict[int, bytes]]] = {}
        self.calls: list[tuple[str, str]] = []
        self._fail: list[str] = []

    def fail_next(self, operation: str) -> None:
        """Make the next call of this operation fail, as if storage were down."""
        self._fail.append(operation)

    def _enter(self, operation: str, key: str) -> None:
        self.calls.append((operation, key))
        if operation in self._fail:
            self._fail.remove(operation)
            raise StorageError(operation)

    def presign_get(
        self,
        key: str,
        ttl_seconds: int,
        download_name: str | None = None,
        content_type: str | None = None,
        disposition: Disposition = "inline",
    ) -> str:
        return f"https://storage.test/{key}?expires_in={ttl_seconds}&disposition={disposition}"

    def presign_upload_part(
        self, key: str, multipart_id: str, part_number: int, ttl_seconds: int, size_bytes: int
    ) -> str:
        return (
            f"https://storage.test/{key}?uploadId={multipart_id}"
            f"&partNumber={part_number}&expires_in={ttl_seconds}&size={size_bytes}"
        )

    def put_part(self, url: str, data: bytes, *, enforce_size: bool = True) -> None:
        """What the browser does with a part URL: PUT the bytes straight to storage.

        Like real storage with a signed Content-Length, the PUT is refused
        unless the body is exactly the size the URL was issued for.
        `enforce_size=False` plays a store that does not enforce it, to test
        the API's own check when the upload is completed.
        """
        parts = urlsplit(url)
        query = dict(parse_qsl(parts.query))
        key, stored = self.multiparts[query["uploadId"]]
        assert key == parts.path.lstrip("/"), "part URL does not match its upload"
        if enforce_size and len(data) != int(query["size"]):
            raise PartRefusedError(f"signed for {query['size']} bytes, got {len(data)}")
        stored[int(query["partNumber"])] = data

    async def create_multipart(self, key: str, content_type: str) -> str:
        self._enter("create_multipart", key)
        multipart_id = uuid.uuid4().hex
        self.multiparts[multipart_id] = (key, {})
        self.content_types[key] = content_type
        return multipart_id

    async def list_parts(self, key: str, multipart_id: str) -> list[UploadedPart]:
        self._enter("list_parts", key)
        if multipart_id not in self.multiparts:
            raise StorageMissingError("list_parts")
        return [
            UploadedPart(number, len(data), f'"etag-{number}"')
            for number, data in sorted(self.multiparts[multipart_id][1].items())
        ]

    async def complete_multipart(
        self, key: str, multipart_id: str, parts: list[UploadedPart]
    ) -> None:
        self._enter("complete_multipart", key)
        if multipart_id not in self.multiparts:
            raise StorageMissingError("complete_multipart")
        _, stored = self.multiparts.pop(multipart_id)
        self.objects[key] = b"".join(stored[p.part_number] for p in parts)

    async def abort_multipart(self, key: str, multipart_id: str) -> None:
        self._enter("abort_multipart", key)
        self.multiparts.pop(multipart_id, None)

    async def head(self, key: str) -> int | None:
        self._enter("head", key)
        return len(self.objects[key]) if key in self.objects else None

    async def read_range(self, key: str, start: int, length: int) -> bytes:
        self._enter("read_range", key)
        if key not in self.objects:
            raise StorageMissingError("read_range")
        return self.objects[key][start : start + length]

    async def delete(self, key: str) -> None:
        self._enter("delete", key)
        self.objects.pop(key, None)
        self.content_types.pop(key, None)

    def holds(self, key: str) -> bool:
        """True while storage has the object, or an unfinished upload for it."""
        return key in self.objects or any(k == key for k, _ in self.multiparts.values())


@dataclass
class SentEmail:
    to_email: str
    to_name: str
    subject: str
    text_body: str
    html_body: str | None
    attachments: list[EmailAttachment]


class FakeEmailSender:
    """Stands in for the mail service (app.state.email_sender). Keeps what it was given."""

    from_email = "no-reply@wingz.test"
    from_name = "WINGZ Academy"

    def __init__(self) -> None:
        self.sent: list[SentEmail] = []
        # The next N sends fail, as if the mail service were down.
        self.fail_next = 0
        self.closed = False

    async def send(
        self,
        to_email: str,
        to_name: str,
        subject: str,
        text_body: str,
        html_body: str | None,
        attachments: list[EmailAttachment],
    ) -> None:
        if self.fail_next > 0:
            self.fail_next -= 1
            raise EmailSendError("fake: HTTP 503")
        self.sent.append(SentEmail(to_email, to_name, subject, text_body, html_body, attachments))

    def to(self, email: str) -> list[SentEmail]:
        return [m for m in self.sent if m.to_email == email]

    async def aclose(self) -> None:
        self.closed = True


def make_settings(database: Database, **overrides: Any) -> Settings:
    values: dict[str, Any] = {
        "environment": "test",
        "database_url": database.api_dsn,
        "supabase_url": SUPABASE_URL,
        "supabase_secret_key": "test-secret-key",
        "supabase_jwt_secret": JWT_SECRET,
        "media_signing_key": "m" * 48,
        "web_origins": "http://localhost:3000",
        "rate_limit_ip_per_minute": 100_000,
        "rate_limit_user_per_minute": 100_000,
        "rate_limit_sensitive_per_minute": 100_000,
        "log_level": "WARNING",
    }
    values.update(overrides)
    return Settings(_env_file=None, **values)  # type: ignore[call-arg]


@pytest_asyncio.fixture(scope="session")
async def app(database: Database, admin_db: asyncpg.Pool[Any]) -> AsyncIterator[FastAPI]:
    application = create_app(make_settings(database))
    application.state.auth_admin = FakeAuthAdmin(admin_db)
    application.state.storage = FakeStorage()
    async with application.router.lifespan_context(application):
        yield application


@pytest_asyncio.fixture(scope="session")
async def client(app: FastAPI) -> AsyncIterator[httpx.AsyncClient]:
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://api.test") as c:
        yield c


@pytest.fixture(autouse=True)
def _reset_limits(app: FastAPI) -> None:
    for limiter in ("ip_limiter", "user_limiter", "sensitive_limiter"):
        getattr(app.state, limiter).reset()
    # The background sweep of abandoned uploads stays out of the way of tests
    # that count objects; the tests of the sweep itself make it due.
    app.state.upload_sweeper.mark_ran()


@pytest.fixture
def storage(app: FastAPI) -> FakeStorage:
    fake: FakeStorage = app.state.storage
    fake._fail.clear()
    return fake


@pytest.fixture
def email_sender(app: FastAPI) -> Iterator[FakeEmailSender]:
    """A mail service for this test. Without this fixture none is configured,
    which is how the API runs until email is set up."""
    previous = getattr(app.state, "email_sender", None)
    fake = FakeEmailSender()
    app.state.email_sender = fake
    try:
        yield fake
    finally:
        app.state.email_sender = previous


@pytest_asyncio.fixture
async def counselling_open(admin_db: asyncpg.Pool[Any]) -> AsyncIterator[None]:
    """Counselling is open to enrolled students for this test. Afterwards the
    feature's mode and every setting are put back, so other tests see the defaults."""
    mode = await admin_db.fetchval(
        "select mode::text from app.feature_access where feature_key = 'counselling'"
    )
    settings = await admin_db.fetch("select key, value from app.settings")
    await admin_db.execute(
        "update app.feature_access set mode = 'enrolled' where feature_key = 'counselling'"
    )
    try:
        yield
    finally:
        await admin_db.execute(
            "update app.feature_access set mode = $1::app.feature_mode "
            "where feature_key = 'counselling'",
            mode,
        )
        for row in settings:
            await admin_db.execute(
                "update app.settings set value = $2 where key = $1", row["key"], row["value"]
            )


@pytest.fixture
def auth_admin(app: FastAPI) -> FakeAuthAdmin:
    fake: FakeAuthAdmin = app.state.auth_admin
    return fake


def make_token(
    user_id: UUID,
    session_id: UUID,
    *,
    secret: str = JWT_SECRET,
    algorithm: str = "HS256",
    expires_in: int = 3600,
    audience: str = "authenticated",
    issuer: str = ISSUER,
    extra: dict[str, Any] | None = None,
) -> str:
    now = int(time.time())
    claims: dict[str, Any] = {
        "sub": str(user_id),
        "session_id": str(session_id),
        "aud": audience,
        "iss": issuer,
        "iat": now,
        "exp": now + expires_in,
        "role": "authenticated",
    }
    claims.update(extra or {})
    return jwt.encode(claims, secret, algorithm=algorithm)


@dataclass
class Actor:
    id: UUID
    session_id: UUID
    email: str
    token: str
    device_id: str

    @property
    def headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.token}", "X-Device-Id": self.device_id}


class World:
    """Builds test data directly in the database, as a superuser."""

    def __init__(self, db: asyncpg.Pool[Any]) -> None:
        self.db = db

    async def user(
        self,
        role: str = "user",
        *,
        status: str = "active",
        must_change_password: bool = False,
        full_name: str = "Test Person",
    ) -> Actor:
        email = f"{role}-{uuid.uuid4().hex[:12]}@example.com"
        user_id: UUID = await self.db.fetchval(
            "insert into auth.users (email, raw_user_meta_data) "
            "values ($1, jsonb_build_object('full_name', $2::text)) returning id",
            email,
            full_name,
        )
        await self.db.execute(
            "update app.profiles set role = $2::app.user_role, status = $3::app.account_status, "
            "must_change_password = $4 where id = $1",
            user_id,
            role,
            status,
            must_change_password,
        )
        session_id = await self.session(user_id)
        return Actor(
            id=user_id,
            session_id=session_id,
            email=email,
            token=make_token(user_id, session_id),
            device_id=uuid.uuid4().hex,
        )

    async def session(self, user_id: UUID) -> UUID:
        session_id: UUID = await self.db.fetchval(
            "insert into auth.sessions (user_id) values ($1) returning id", user_id
        )
        return session_id

    async def course_id(self, slug: str) -> UUID:
        course_id: UUID = await self.db.fetchval("select id from app.courses where slug = $1", slug)
        return course_id

    async def enroll(
        self,
        actor: Actor,
        slug: str,
        *,
        fee: int = 5000,
        starts_days_ago: int = 1,
        access_days: int | None = 90,
        status: str = "active",
    ) -> UUID:
        enrollment_id: UUID = await self.db.fetchval(
            """
            insert into app.enrollments (user_id, course_id, fee_amount, starts_on, access_until, status)
            values ($1, $2, $3, app.today() - $4::int,
                    case when $5::int is null then null else app.today() + $5::int end,
                    $6::app.enrollment_status)
            returning id
            """,
            actor.id,
            await self.course_id(slug),
            fee,
            # An enrollment that has already ended must also have started before it ended.
            abs(access_days) + 1
            if access_days is not None and access_days < 0
            else starts_days_ago,
            access_days,
            status,
        )
        return enrollment_id

    async def student(self, slug: str = "spoken-english", **enroll: Any) -> Actor:
        actor = await self.user("student")
        await self.enroll(actor, slug, **enroll)
        return actor

    async def register_device(self, client: httpx.AsyncClient, actor: Actor) -> str:
        response = await client.post("/api/v1/me/session", json={}, headers=actor.headers)
        assert response.status_code == 200, response.text
        device: str = response.json()["device"]
        return device

    async def lesson(
        self, slug: str, *, published: bool = True, with_file: bool = True
    ) -> dict[str, UUID]:
        module_id: UUID = await self.db.fetchval(
            "select m.id from app.course_modules m join app.courses c on c.id = m.course_id "
            "where c.slug = $1 order by m.sort_order limit 1",
            slug,
        )
        lesson_id: UUID = await self.db.fetchval(
            "insert into app.lessons (module_id, title, body, is_published) "
            "values ($1, 'Simple present', 'Use it for habits.', $2) returning id",
            module_id,
            published,
        )
        ids = {"lesson": lesson_id, "module": module_id}
        if with_file:
            ids["asset"] = await self.db.fetchval(
                "insert into app.lesson_assets (lesson_id, kind, title, storage_key, original_name) "
                "values ($1, 'pdf', 'Notes', $2, 'notes.pdf') returning id",
                lesson_id,
                f"lessons/{uuid.uuid4().hex}",
            )
        return ids

    async def quiz(
        self, slug: str, *, opens_in_minutes: int = -5, published: bool = True
    ) -> dict[str, UUID]:
        quiz_id: UUID = await self.db.fetchval(
            """
            insert into app.quizzes (course_id, title, starts_at, ends_at, duration_minutes, is_published)
            values ($1, 'Weekly quiz', now() + make_interval(mins => $2),
                    now() + make_interval(mins => $2 + 60), 20, $3)
            returning id
            """,
            await self.course_id(slug),
            opens_in_minutes,
            published,
        )
        question_id: UUID = await self.db.fetchval(
            "insert into app.quiz_questions (quiz_id, position, prompt, options) "
            "values ($1, 1, 'Pick the correct sentence.', $2::jsonb) returning id",
            quiz_id,
            '["She go.", "She goes.", "She going.", "She gone."]',
        )
        await self.db.execute(
            "insert into app.quiz_answer_keys (question_id, correct_index) values ($1, 1)",
            question_id,
        )
        return {"quiz": quiz_id, "question": question_id}


@pytest.fixture
def world(admin_db: asyncpg.Pool[Any]) -> World:
    return World(admin_db)


class AsApi:
    """Runs SQL as the API's database role, bound to one caller, like a request does."""

    def __init__(self, dsn: str) -> None:
        self._dsn = dsn

    async def run(self, actor: Actor | None, query: str, *args: Any) -> list[asyncpg.Record]:
        conn = await asyncpg.connect(self._dsn)
        try:
            async with conn.transaction():
                if actor is not None:
                    await conn.execute(
                        "select set_config('app.user_id', $1, true), "
                        "set_config('app.session_id', $2, true)",
                        str(actor.id),
                        str(actor.session_id),
                    )
                rows: list[asyncpg.Record] = await conn.fetch(query, *args)
                return rows
        finally:
            await conn.close()


@pytest.fixture
def as_api(database: Database) -> AsApi:
    return AsApi(database.api_dsn)


@dataclass
class RouteInfo:
    path: str
    methods: set[str]
    dependant: Any

    def example_path(self) -> str:
        """The path with every parameter filled in by a harmless value."""
        import re

        def fill(match: re.Match[str]) -> str:
            return "library" if "key" in match.group(1) else str(uuid.uuid4())

        return re.sub(r"\{(\w+)\}", fill, self.path)


def api_routes(application: FastAPI) -> list[RouteInfo]:
    """Every API route with its full path, including routes of included routers."""
    from fastapi.routing import APIRoute, iter_route_contexts

    found = [
        RouteInfo(path=c.path or "", methods=set(c.methods or ()), dependant=c.dependant)
        for c in iter_route_contexts(application.routes)
        if isinstance(c.route, APIRoute)
    ]
    assert len(found) >= 15, "route discovery is broken"
    return found


# --- Uploads ------------------------------------------------------------------
# Small real files: the first bytes are what the API looks at.

PDF_BYTES = b"%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< >>\n%%EOF\n"
MP4_BYTES = b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2" + b"\x00" * 200
MP3_BYTES = b"ID3\x03\x00\x00\x00\x00\x00\x0a" + b"\x00" * 64
PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
HTML_BYTES = b"<!doctype html><html><script>alert(document.cookie)</script></html>"
EXE_BYTES = b"MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00\xff\xff\x00\x00" + b"\x00" * 128


async def start_upload(
    client: httpx.AsyncClient, actor: Actor, data: bytes, **fields: Any
) -> httpx.Response:
    """POST /uploads for `data`. Pass purpose, filename, content_type, asset_kind, lesson_id."""
    body = {
        "size_bytes": len(data),
        **{k: str(v) if isinstance(v, UUID) else v for k, v in fields.items()},
    }
    return await client.post("/api/v1/uploads", json=body, headers=actor.headers)


async def send_parts(
    client: httpx.AsyncClient,
    storage: FakeStorage,
    actor: Actor,
    started: dict[str, Any],
    data: bytes,
    *,
    only: list[int] | None = None,
    enforce_size: bool = True,
) -> None:
    """Ask for part URLs and PUT the file's bytes to them, as the browser does."""
    numbers = only or list(range(1, started["part_count"] + 1))
    response = await client.post(
        f"/api/v1/uploads/{started['upload_id']}/parts",
        json={"part_numbers": numbers},
        headers=actor.headers,
    )
    assert response.status_code == 200, response.text
    for part in response.json()["parts"]:
        chunk = data[part["offset_bytes"] : part["offset_bytes"] + part["size_bytes"]]
        storage.put_part(part["url"], chunk, enforce_size=enforce_size)


async def upload_file(
    client: httpx.AsyncClient,
    storage: FakeStorage,
    actor: Actor,
    data: bytes,
    *,
    sent: bytes | None = None,
    **fields: Any,
) -> tuple[str, httpx.Response]:
    """Start, send and complete an upload. Returns (upload id, the complete response).

    `sent` is what really goes to storage when it differs from what was
    announced. A different size gets in only because the fake is then told not
    to enforce the signed part size (see FakeStorage.put_part).
    """
    started = await start_upload(client, actor, data, **fields)
    assert started.status_code == 201, started.text
    await send_parts(
        client,
        storage,
        actor,
        started.json(),
        data if sent is None else sent,
        enforce_size=sent is None or len(sent) == len(data),
    )
    upload_id: str = started.json()["upload_id"]
    done = await client.post(f"/api/v1/uploads/{upload_id}/complete", headers=actor.headers)
    return upload_id, done


async def build_course(
    client: httpx.AsyncClient, admin: Actor, *, published: bool = True, lessons: int = 1
) -> dict[str, Any]:
    """A new course with one module and some lessons, made through the admin API."""
    slug = f"course-{uuid.uuid4().hex[:10]}"
    course = await client.post(
        "/api/v1/admin/courses",
        json={"title": "Test course", "slug": slug, "is_published": published},
        headers=admin.headers,
    )
    assert course.status_code == 201, course.text
    module = await client.post(
        f"/api/v1/admin/courses/{course.json()['id']}/modules",
        json={"title": "Module one", "is_published": published},
        headers=admin.headers,
    )
    assert module.status_code == 201, module.text
    lesson_ids = []
    for number in range(lessons):
        lesson = await client.post(
            f"/api/v1/admin/modules/{module.json()['id']}/lessons",
            json={
                "title": f"Lesson {number + 1}",
                "body": "Secret paid notes.",
                "is_published": published,
            },
            headers=admin.headers,
        )
        assert lesson.status_code == 201, lesson.text
        lesson_ids.append(lesson.json()["id"])
    return {
        "slug": slug,
        "course": course.json()["id"],
        "module": module.json()["id"],
        "lessons": lesson_ids,
        "lesson": lesson_ids[0] if lesson_ids else None,
    }


async def add_file(
    client: httpx.AsyncClient,
    storage: FakeStorage,
    admin: Actor,
    lesson_id: str,
    data: bytes = MP4_BYTES,
    *,
    kind: str = "video",
    content_type: str = "video/mp4",
    filename: str = "lesson.mp4",
) -> dict[str, Any]:
    """Upload a file and attach it to a lesson. Returns the asset as the admin API shows it."""
    upload_id, done = await upload_file(
        client,
        storage,
        admin,
        data,
        purpose="lesson_asset",
        filename=filename,
        content_type=content_type,
        asset_kind=kind,
        lesson_id=lesson_id,
    )
    assert done.status_code == 200, done.text
    attached = await client.post(
        f"/api/v1/admin/lessons/{lesson_id}/assets/upload",
        json={"upload_id": upload_id, "title": "The file"},
        headers=admin.headers,
    )
    assert attached.status_code == 201, attached.text
    return {**attached.json(), "upload_id": upload_id}
