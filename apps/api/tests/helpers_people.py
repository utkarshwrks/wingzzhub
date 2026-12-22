"""Shared helpers for the people-side tests (students, fees, reviews, team, audit)."""

from __future__ import annotations

import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import replace
from typing import Any
from uuid import UUID

import asyncpg
import httpx
from fastapi import FastAPI

from tests.conftest import Actor, FakeAuthAdmin, RouteInfo, World, api_routes

API = "/api/v1"

PEOPLE_MODULES = {
    f"app.modules.{name}"
    for name in (
        "admin_students",
        "admin_team",
        "admin_fees",
        "fees",
        "reviews",
        "admin_reviews",
        "library",
        "admin_library",
        "admin_audit",
        "devices",
    )
}


def idem() -> dict[str, str]:
    return {"Idempotency-Key": uuid.uuid4().hex}


def people_routes(app: FastAPI) -> list[RouteInfo]:
    """Every route defined by the modules these tests cover."""
    found = [r for r in api_routes(app) if r.dependant.call.__module__ in PEOPLE_MODULES]
    assert len(found) >= 40, "route discovery is broken"
    return found


class SessionEndingAuthAdmin(FakeAuthAdmin):
    """Behaves like Supabase Auth: an admin password change signs the user out everywhere."""

    async def set_password(self, user_id: UUID, password: str) -> None:
        await super().set_password(user_id, password)
        await self._db.execute("delete from auth.sessions where user_id = $1", user_id)


@contextmanager
def session_ending_auth(app: FastAPI, admin_db: asyncpg.Pool[Any]) -> Iterator[FakeAuthAdmin]:
    original = app.state.auth_admin
    fake = SessionEndingAuthAdmin(admin_db)
    app.state.auth_admin = fake
    try:
        yield fake
    finally:
        app.state.auth_admin = original


def on_other_device(actor: Actor) -> Actor:
    """The same account and session token, seen from a different browser."""
    return replace(actor, device_id=uuid.uuid4().hex)


async def record_payment(
    client: httpx.AsyncClient, admin: Actor, student_id: UUID, **body: Any
) -> httpx.Response:
    payload: dict[str, Any] = {"amount": "1000.00", "mode": "upi"}
    payload.update(body)
    return await client.post(
        f"{API}/admin/students/{student_id}/payments",
        json=payload,
        headers={**admin.headers, **idem()},
    )


async def completed_resume_upload(world: World, owner: Actor, *, status: str = "completed") -> UUID:
    """A resume upload that has passed its checks, as the upload routes leave it."""
    upload_id: UUID = await world.db.fetchval(
        """
        insert into app.uploads
          (owner_id, purpose, storage_key, original_name, declared_content_type,
           declared_size_bytes, content_type, size_bytes, status, completed_at)
        values ($1, 'resume', $2, 'my-resume.pdf', 'application/pdf', 2048,
                'application/pdf', 2048, $3::app.upload_status, now())
        returning id
        """,
        owner.id,
        f"resumes/{uuid.uuid4().hex}{uuid.uuid4().hex}",
        status,
    )
    return upload_id


async def upload_status(world: World, upload_id: UUID) -> str:
    status: str = await world.db.fetchval(
        "select status::text from app.uploads where id = $1", upload_id
    )
    return status


async def review_student(world: World) -> Actor:
    """A student of the course that resume and LinkedIn review are open to."""
    return await world.student("campus-placement")


async def audit_actions(world: World, actor: Actor) -> list[str]:
    rows = await world.db.fetch(
        "select action from app.audit_log where actor_id = $1 order by at, id", actor.id
    )
    return [r["action"] for r in rows]
