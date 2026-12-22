"""Who may call what, checked by walking the routes instead of listing them by hand."""

from __future__ import annotations

import uuid

import httpx
from fastapi import FastAPI

from tests.conftest import World
from tests.helpers_people import API, people_routes


async def test_people_admin_routes_reject_users_students_and_trainers(
    app: FastAPI, client: httpx.AsyncClient, world: World
) -> None:
    admin_routes = [r for r in people_routes(app) if r.path.startswith(f"{API}/admin")]
    assert len(admin_routes) >= 30

    for role in ("user", "student", "trainer"):
        actor = await world.student() if role == "student" else await world.user(role)
        for route in admin_routes:
            for method in route.methods:
                response = await client.request(
                    method,
                    route.example_path(),
                    json={},
                    headers={**actor.headers, "Idempotency-Key": uuid.uuid4().hex},
                )
                assert response.status_code == 403, f"{role} {method} {route.path}"
                assert response.json()["error"]["code"] == "forbidden"


async def test_staff_routes_reject_users_and_students_and_admit_trainers(
    app: FastAPI, client: httpx.AsyncClient, world: World
) -> None:
    staff_routes = [r for r in people_routes(app) if r.path.startswith(f"{API}/staff")]
    assert len(staff_routes) >= 6

    for role in ("user", "student"):
        actor = (
            await world.student("campus-placement") if role == "student" else await world.user(role)
        )
        for route in staff_routes:
            for method in route.methods:
                response = await client.request(
                    method, route.example_path(), json={}, headers=actor.headers
                )
                assert response.status_code == 403, f"{role} {method} {route.path}"
                assert response.json()["error"]["code"] == "forbidden"

    for role in ("trainer", "admin"):
        actor = await world.user(role)
        for route in staff_routes:
            for method in route.methods:
                response = await client.request(
                    method, route.example_path(), json={}, headers=actor.headers
                )
                # Let in: the answer is about the (made-up) submission, not about permission.
                assert response.status_code in (200, 404, 422), f"{role} {method} {route.path}"


async def test_trainer_reviews_but_touches_nothing_else(
    app: FastAPI, client: httpx.AsyncClient, world: World
) -> None:
    trainer = await world.user("trainer")
    assert (
        await client.get(f"{API}/staff/submissions", headers=trainer.headers)
    ).status_code == 200

    closed = [
        r
        for r in people_routes(app)
        if any(
            r.path.startswith(f"{API}/admin/{area}")
            for area in (
                "students",
                "users",
                "overview",
                "fees",
                "payments",
                "team",
                "audit",
                "library",
                "submissions",
            )
        )
    ]
    assert len(closed) >= 30
    for route in closed:
        for method in route.methods:
            response = await client.request(
                method,
                route.example_path(),
                json={},
                headers={**trainer.headers, "Idempotency-Key": uuid.uuid4().hex},
            )
            assert response.status_code == 403, f"{method} {route.path}"


async def test_every_people_route_needs_a_session_and_a_finished_password_change(
    app: FastAPI, client: httpx.AsyncClient, world: World
) -> None:
    # /me/device and /me/devices stay reachable during a forced password change,
    # like the rest of /me, so the device check does not sign a new student out.
    open_during_change = {f"{API}/me/device", f"{API}/me/devices"}
    newcomer = await world.user("admin", must_change_password=True)
    for route in people_routes(app):
        for method in route.methods:
            anonymous = await client.request(method, route.example_path(), json={})
            assert anonymous.status_code == 401, f"{method} {route.path}"
            if route.path in open_during_change:
                continue
            response = await client.request(
                method,
                route.example_path(),
                json={},
                headers={**newcomer.headers, "Idempotency-Key": uuid.uuid4().hex},
            )
            assert response.status_code == 403, f"{method} {route.path}"
            assert response.json()["error"]["code"] == "password_change_required"
