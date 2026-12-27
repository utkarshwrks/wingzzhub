"""Authentication: who is calling, and is their session still good."""

from __future__ import annotations

from typing import Any

import asyncpg
import httpx
import jwt
import pytest
from fastapi import FastAPI

from tests.conftest import FakeAuthAdmin, World, api_routes, make_token

ME = "/api/v1/me"


async def test_valid_token_returns_my_account(client: httpx.AsyncClient, world: World) -> None:
    user = await world.user("user", full_name="Asha Rao")
    response = await client.get(ME, headers=user.headers)
    assert response.status_code == 200
    body = response.json()
    assert body["id"] == str(user.id)
    assert body["role"] == "user"
    assert body["full_name"] == "Asha Rao"
    assert body["enrollments"] == []


async def test_missing_token_is_rejected(client: httpx.AsyncClient) -> None:
    response = await client.get(ME)
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "unauthorized"


@pytest.mark.parametrize(
    "overrides",
    [
        {"secret": "a-different-secret-entirely-000000000000"},
        {"expires_in": -120},
        {"audience": "anon"},
        {"issuer": "https://evil.example/auth/v1"},
        {"extra": {"role": "anon"}},
        {"extra": {"role": "service_role"}},
        {"extra": {"is_anonymous": True}},
        {"extra": {"session_id": "not-a-uuid"}},
    ],
    ids=[
        "wrong-signature",
        "expired",
        "wrong-audience",
        "wrong-issuer",
        "anon-role",
        "service-role",
        "anonymous-user",
        "bad-session-id",
    ],
)
async def test_bad_tokens_are_rejected(
    client: httpx.AsyncClient, world: World, overrides: dict[str, Any]
) -> None:
    user = await world.user()
    token = make_token(user.id, user.session_id, **overrides)
    response = await client.get(ME, headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "invalid_token"


async def test_unsigned_token_is_rejected(client: httpx.AsyncClient, world: World) -> None:
    user = await world.user("admin")
    claims = jwt.decode(user.token, options={"verify_signature": False})
    unsigned = jwt.encode(claims, key="", algorithm="none")
    response = await client.get(ME, headers={"Authorization": f"Bearer {unsigned}"})
    assert response.status_code == 401


async def test_token_for_a_user_without_a_profile_is_rejected(client: httpx.AsyncClient) -> None:
    import uuid

    token = make_token(uuid.uuid4(), uuid.uuid4())
    response = await client.get(ME, headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "profile_missing"


async def test_logout_ends_access_immediately(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    """Supabase deletes the session on logout. The token is still signed and
    unexpired, but the API must refuse it from that moment."""
    user = await world.user()
    assert (await client.get(ME, headers=user.headers)).status_code == 200

    await admin_db.execute("delete from auth.sessions where id = $1", user.session_id)

    response = await client.get(ME, headers=user.headers)
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "session_revoked"


async def test_session_of_another_user_is_not_accepted(
    client: httpx.AsyncClient, world: World
) -> None:
    alice = await world.user()
    bob = await world.user()
    token = make_token(alice.id, bob.session_id)
    response = await client.get(ME, headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 401


async def test_role_claims_in_the_token_are_ignored(
    client: httpx.AsyncClient, world: World
) -> None:
    """A user can edit their own Supabase user_metadata. It must grant nothing."""
    user = await world.user("user")
    token = make_token(
        user.id,
        user.session_id,
        extra={
            "user_metadata": {"role": "admin", "is_admin": True},
            "app_metadata": {"role": "admin"},
            "user_role": "admin",
        },
    )
    headers = {"Authorization": f"Bearer {token}"}
    assert (await client.get(ME, headers=headers)).json()["role"] == "user"
    assert (await client.get("/api/v1/admin/overview", headers=headers)).status_code == 403


async def test_forced_password_change_blocks_everything_else(
    client: httpx.AsyncClient, world: World, auth_admin: FakeAuthAdmin
) -> None:
    student = await world.user("student", must_change_password=True)

    # They can see who they are, so the app can show the change-password screen...
    me = await client.get(ME, headers=student.headers)
    assert me.status_code == 200
    assert me.json()["must_change_password"] is True

    # ...but nothing else works until the password is changed.
    blocked = await client.get("/api/v1/courses", headers=student.headers)
    assert blocked.status_code == 403
    assert blocked.json()["error"]["code"] == "password_change_required"

    changed = await client.post(
        f"{ME}/password", json={"new_password": "a-much-better-pass-9"}, headers=student.headers
    )
    assert changed.status_code == 200
    assert auth_admin.passwords[student.id] == "a-much-better-pass-9"

    assert (await client.get("/api/v1/courses", headers=student.headers)).status_code == 200
    assert (await client.get(ME, headers=student.headers)).json()["must_change_password"] is False


async def test_short_password_is_rejected(client: httpx.AsyncClient, world: World) -> None:
    user = await world.user()
    response = await client.post(
        f"{ME}/password", json={"new_password": "short"}, headers=user.headers
    )
    assert response.status_code == 422
    # The submitted value is never echoed back.
    assert "short" not in response.text


async def test_user_cannot_change_their_own_role_through_profile_update(
    client: httpx.AsyncClient, world: World
) -> None:
    user = await world.user()
    response = await client.patch(
        ME, json={"full_name": "New Name", "role": "admin"}, headers=user.headers
    )
    assert response.status_code == 422  # unknown fields are rejected outright

    ok = await client.patch(ME, json={"full_name": "New Name"}, headers=user.headers)
    assert ok.status_code == 200
    assert ok.json()["full_name"] == "New Name"
    assert ok.json()["role"] == "user"


async def test_sign_in_is_recorded_in_the_audit_log(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    user = await world.user()
    await world.register_device(client, user)
    count = await admin_db.fetchval(
        "select count(*) from app.audit_log where actor_id = $1 and action = 'auth.sign_in'",
        user.id,
    )
    assert count == 1


# The only routes that answer without a sign-in. The referral check is asked by
# the sign-up form, before the person has an account; it says "usable or not"
# and is rate limited (tests/test_referrals.py).
PUBLIC_ROUTES = ["/api/v1/health", "/api/v1/health/ready", "/api/v1/referral-codes/check"]


def test_every_route_except_health_requires_authentication(app: FastAPI) -> None:
    """Structural proof: no route can be added without the shared auth dependency."""
    from app.auth.context import _base_ctx

    def uses_auth(dependant: Any) -> bool:
        return dependant.call is _base_ctx or any(uses_auth(d) for d in dependant.dependencies)

    unprotected = [r.path for r in api_routes(app) if not uses_auth(r.dependant)]
    assert sorted(unprotected) == PUBLIC_ROUTES


async def test_every_route_rejects_a_request_without_a_token(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    checked = 0
    for route in api_routes(app):
        if route.path in PUBLIC_ROUTES:
            continue
        for method in route.methods:
            response = await client.request(method, route.example_path(), json={})
            assert response.status_code == 401, f"{method} {route.path} -> {response.status_code}"
            checked += 1
    assert checked >= 15
