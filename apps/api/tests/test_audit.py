"""The audit log: every admin write is listed, and nothing can change it."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import asyncpg
import httpx
import pytest
from fastapi import FastAPI

from tests.conftest import AsApi, World, api_routes
from tests.helpers_people import API, record_payment

AUDIT = f"{API}/admin/audit"


async def test_audit_log_lists_the_writes_an_admin_made(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin", full_name="Audited Admin")
    student = await world.student()
    started = datetime.now(UTC) - timedelta(seconds=5)

    payment = (await record_payment(client, admin, student.id)).json()
    await client.post(
        f"{API}/admin/payments/{payment['id']}/void", json={"reason": "test"}, headers=admin.headers
    )
    await client.post(
        f"{API}/admin/students/{student.id}/block", json={"reason": "fees"}, headers=admin.headers
    )
    await client.post(f"{API}/admin/students/{student.id}/unblock", headers=admin.headers)
    await client.patch(
        f"{API}/admin/students/{student.id}", json={"full_name": "Renamed"}, headers=admin.headers
    )
    await client.delete(f"{API}/admin/students/{student.id}/devices", headers=admin.headers)

    response = await client.get(AUDIT, params={"actor_id": str(admin.id)}, headers=admin.headers)

    assert response.status_code == 200, response.text
    entries = response.json()["items"]
    # Newest first.
    assert [e["action"] for e in entries] == [
        "student.devices_reset",
        "student.updated",
        "student.unblocked",
        "student.blocked",
        "payment.voided",
        "payment.recorded",
    ]
    assert response.json()["next_cursor"] is None
    first = entries[-1]
    assert (first["actor_name"], first["actor_role"]) == ("Audited Admin", "admin")
    assert (first["entity_type"], first["entity_id"]) == ("payment", payment["id"])
    assert first["request_id"]
    assert first["details"]["student_id"] == str(student.id)
    # Names, reasons and other personal values are not in the log.
    assert "Renamed" not in response.text
    assert "fees" not in str([e["details"] for e in entries])

    async def actions(**params: Any) -> list[str]:
        page = await client.get(
            AUDIT, params={"actor_id": str(admin.id), **params}, headers=admin.headers
        )
        assert page.status_code == 200, page.text
        return [e["action"] for e in page.json()["items"]]

    assert await actions(action="payment.") == ["payment.voided", "payment.recorded"]
    assert await actions(action="student.blocked") == ["student.blocked"]
    assert await actions(action="student.devices_") == ["student.devices_reset"]
    # '_' in a filter is a plain character, not "any character".
    assert await actions(action="student_") == []
    assert await actions(entity_type="payment", entity_id=payment["id"]) == [
        "payment.voided",
        "payment.recorded",
    ]
    assert len(await actions(entity_type="profile", entity_id=str(student.id))) == 4
    assert len(await actions(**{"from": started.isoformat()})) == 6
    assert await actions(to=started.isoformat()) == []
    assert await actions(**{"from": (started + timedelta(hours=1)).isoformat()}) == []

    for bad in (
        {"action": "Payment%"},
        {"action": "a'; drop table x"},
        {"actor_id": "me"},
        {"limit": 101},
        {"cursor": "not-a-cursor"},
        {"from": "yesterday"},
    ):
        assert (await client.get(AUDIT, params=bad, headers=admin.headers)).status_code == 422, bad


async def test_audit_log_pages_by_cursor_without_gaps_or_repeats(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    student = await world.student()
    for _ in range(5):
        await client.delete(f"{API}/admin/students/{student.id}/devices", headers=admin.headers)

    seen: list[str] = []
    cursor: str | None = None
    for _ in range(10):
        params: dict[str, Any] = {"actor_id": str(admin.id), "limit": 2}
        if cursor:
            params["cursor"] = cursor
        page = (await client.get(AUDIT, params=params, headers=admin.headers)).json()
        seen += [e["id"] for e in page["items"]]
        cursor = page["next_cursor"]
        if cursor is None:
            break

    assert len(seen) == 5
    assert len(set(seen)) == 5
    everything = (
        await client.get(AUDIT, params={"actor_id": str(admin.id)}, headers=admin.headers)
    ).json()
    assert [e["id"] for e in everything["items"]] == seen


async def test_audit_log_is_admin_only(client: httpx.AsyncClient, world: World) -> None:
    for role in ("user", "student", "trainer"):
        actor = await world.user(role)
        response = await client.get(
            AUDIT, params={"actor_id": str(actor.id)}, headers=actor.headers
        )
        assert response.status_code == 403, role
        assert "items" not in response.json()


async def test_audit_log_cannot_be_written_or_altered_through_the_api(
    app: FastAPI,
    client: httpx.AsyncClient,
    world: World,
    admin_db: asyncpg.Pool[Any],
    as_api: AsApi,
) -> None:
    admin = await world.user("admin")
    student = await world.student()
    await client.delete(f"{API}/admin/students/{student.id}/devices", headers=admin.headers)
    entry = await admin_db.fetchrow("select * from app.audit_log where actor_id = $1", admin.id)
    assert entry is not None

    # The only audit routes are reads.
    audit_routes = [r for r in api_routes(app) if "/audit" in r.path]
    assert audit_routes
    assert {m for r in audit_routes for m in r.methods} == {"GET"}

    forged = {
        "action": "student.created",
        "actor_id": str(student.id),
        "at": "2020-01-01T00:00:00Z",
    }
    for method in ("POST", "PUT", "PATCH", "DELETE"):
        for path in (AUDIT, f"{AUDIT}/{entry['id']}"):
            response = await client.request(method, path, json=forged, headers=admin.headers)
            assert response.status_code in (404, 405), f"{method} {path}"

    # The API's database role cannot change or remove an entry, even for an admin.
    for query in (
        "update app.audit_log set action = 'nothing.happened' where id = $1",
        "delete from app.audit_log where id = $1",
    ):
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await as_api.run(admin, query, entry["id"])
    # An entry cannot be written in someone else's name, or back-dated.
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(
            admin,
            "insert into app.audit_log (actor_id, actor_role, action) values ($1, 'admin', 'forged.entry')",
            student.id,
        )
    await as_api.run(
        admin,
        "insert into app.audit_log (actor_id, actor_role, action, at) "
        "values ($1, 'student', 'backdated.entry', '2020-01-01')",
        admin.id,
    )
    stamped = await admin_db.fetchrow(
        "select at, actor_role::text as actor_role from app.audit_log "
        "where actor_id = $1 and action = 'backdated.entry'",
        admin.id,
    )
    assert stamped is not None
    assert stamped["actor_role"] == "admin"
    assert stamped["at"] > datetime.now(UTC) - timedelta(minutes=5)

    after = await admin_db.fetchrow("select * from app.audit_log where id = $1", entry["id"])
    assert after == entry
    assert uuid.UUID(str(entry["id"]))
