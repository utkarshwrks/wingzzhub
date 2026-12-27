"""Referral codes: admins manage them, a sign-up claims one, an enrolment uses it."""

from __future__ import annotations

import asyncio
import json
import uuid
from typing import Any

import asyncpg
import httpx
from fastapi import FastAPI

from app.core.ratelimit import RateLimiter
from tests.conftest import Actor, AsApi, World
from tests.helpers_people import API, audit_actions

CODES = f"{API}/admin/referral-codes"
CHECK = f"{API}/referral-codes/check"


def new_code() -> str:
    return f"T{uuid.uuid4().hex[:11].upper()}"


async def create(client: httpx.AsyncClient, admin: Actor, **overrides: Any) -> httpx.Response:
    body: dict[str, Any] = {"code": new_code(), "discount_type": "percent", "discount_value": "10"}
    body.update(overrides)
    return await client.post(CODES, json=body, headers=admin.headers)


async def made(client: httpx.AsyncClient, admin: Actor, **overrides: Any) -> dict[str, Any]:
    response = await create(client, admin, **overrides)
    assert response.status_code == 201, response.text
    code: dict[str, Any] = response.json()
    return code


async def sign_in(client: httpx.AsyncClient, actor: Actor, code: str | None) -> dict[str, Any]:
    response = await client.post(
        f"{API}/me/session", json={"referral_code": code}, headers=actor.headers
    )
    assert response.status_code == 200, response.text
    started: dict[str, Any] = response.json()
    # The field is left out when no code was claimed or refused.
    started.setdefault("referral", None)
    return started


async def enrol(
    client: httpx.AsyncClient, world: World, admin: Actor, user: Actor, *fees: tuple[str, str]
) -> dict[str, Any]:
    """Enrols `user` in each (course slug, fee) and returns the student."""
    response = await client.post(
        f"{API}/admin/users/{user.id}/enrollments",
        json={
            "enrollments": [
                {"course_id": str(await world.course_id(slug)), "fee_amount": fee}
                for slug, fee in fees
            ]
        },
        headers=admin.headers,
    )
    assert response.status_code == 201, response.text
    student: dict[str, Any] = response.json()
    return student


async def course_slugs(world: World, count: int) -> list[str]:
    rows = await world.db.fetch("select slug from app.courses order by sort_order limit $1", count)
    assert len(rows) == count
    return [r["slug"] for r in rows]


# --- Admin: managing codes -------------------------------------------------------


async def test_admin_creates_edits_and_deletes_a_code(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    text = new_code()

    created = await create(client, admin, code=text.lower(), note="Spring fair", max_redemptions=50)

    assert created.status_code == 201, created.text
    code = created.json()
    assert code["code"] == text  # stored in capitals
    assert (code["status"], code["redemptions"], code["applied"]) == ("active", 0, 0)
    assert (code["discount_type"], code["discount_value"]) == ("percent", "10.00")

    edited = await client.patch(
        f"{CODES}/{code['id']}",
        json={"discount_type": "amount", "discount_value": "750", "note": None},
        headers=admin.headers,
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["discount_value"] == "750.00"
    assert edited.json()["note"] is None
    assert edited.json()["max_redemptions"] == 50  # not sent, so not changed

    listed = await client.get(CODES, params={"q": text[:6].lower()}, headers=admin.headers)
    assert [c["id"] for c in listed.json()] == [code["id"]]

    deleted = await client.delete(f"{CODES}/{code['id']}", headers=admin.headers)
    assert deleted.status_code == 204
    assert (await client.delete(f"{CODES}/{code['id']}", headers=admin.headers)).status_code == 404
    assert await audit_actions(world, admin) == [
        "referral_code.created",
        "referral_code.updated",
        "referral_code.deleted",
    ]


async def test_a_code_left_out_is_generated(client: httpx.AsyncClient, world: World) -> None:
    admin = await world.user("admin")

    first = await made(client, admin, code=None)
    second = await made(client, admin, code=None)

    assert first["code"] != second["code"]
    for code in (first["code"], second["code"]):
        assert len(code) == 8
        # No look-alike characters: 0/O, 1/I.
        assert set(code) <= set("ABCDEFGHJKLMNPQRSTUVWXYZ23456789")


async def test_code_rules_are_enforced(client: httpx.AsyncClient, world: World) -> None:
    admin = await world.user("admin")
    code = await made(client, admin)

    again = await create(client, admin, code=code["code"].lower())
    assert (again.status_code, again.json()["error"]["code"]) == (409, "code_exists")

    for body in (
        {"discount_value": "101"},  # more than 100 per cent
        {"discount_value": "0"},
        {"discount_value": "-5", "discount_type": "amount"},
        {"code": "AB"},  # too short
        {"code": "HAS SPACE"},
        {"max_redemptions": 0},
        {"starts_on": "2030-02-01", "expires_on": "2030-01-01"},
    ):
        response = await create(client, admin, **body)
        assert response.status_code == 422, (body, response.text)

    # The same rules hold when only one of the two fields is edited.
    too_much = await client.patch(
        f"{CODES}/{code['id']}", json={"discount_value": "150"}, headers=admin.headers
    )
    assert too_much.status_code == 422
    assert too_much.json()["error"]["details"][0]["field"] == "discount_value"
    as_rupees = await client.patch(
        f"{CODES}/{code['id']}",
        json={"discount_type": "amount", "discount_value": "150"},
        headers=admin.headers,
    )
    assert as_rupees.status_code == 200, as_rupees.text


async def test_only_admins_manage_codes(client: httpx.AsyncClient, world: World) -> None:
    admin = await world.user("admin")
    code = await made(client, admin)
    for role in ("user", "student", "trainer"):
        actor = await world.user(role)
        for response in (
            await client.get(CODES, headers=actor.headers),
            await create(client, actor),
            await client.patch(
                f"{CODES}/{code['id']}", json={"is_active": False}, headers=actor.headers
            ),
            await client.delete(f"{CODES}/{code['id']}", headers=actor.headers),
            await client.get(f"{CODES}/{code['id']}/redemptions", headers=actor.headers),
        ):
            assert response.status_code == 403, role


# --- The sign-up check -----------------------------------------------------------


async def test_sign_up_check_needs_no_sign_in_and_says_only_usable_or_not(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    good = await made(client, admin, discount_type="amount", discount_value="500")
    off = await made(client, admin, is_active=False)
    over = await made(client, admin, expires_on="2020-01-01")
    later = await made(client, admin, starts_on="2099-01-01")

    async def check(text: str) -> dict[str, Any]:
        response = await client.post(CHECK, json={"code": text})
        assert response.status_code == 200, response.text
        answer: dict[str, Any] = response.json()
        return answer

    # However it is typed: small letters, spaces, hyphens.
    typed = good["code"].lower()
    assert await check(f" {typed[:4]}-{typed[4:]} ") == {
        "valid": True,
        "discount_type": "amount",
        "discount_value": "500.00",
    }
    nothing = {"valid": False, "discount_type": None, "discount_value": None}
    for code in (off, over, later):
        assert await check(code["code"]) == nothing
    assert await check("NOSUCHCODE") == nothing

    assert (await client.post(CHECK, json={"code": "x' or 1=1 --"})).status_code == 422


async def test_sign_up_check_is_rate_limited_per_address(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    original = app.state.sensitive_limiter
    app.state.sensitive_limiter = RateLimiter(3)
    try:
        statuses = [
            (await client.post(CHECK, json={"code": "GUESS123"})).status_code for _ in range(5)
        ]
    finally:
        app.state.sensitive_limiter = original
    assert statuses == [200, 200, 200, 429, 429]


# --- Claiming at the first sign-in -----------------------------------------------


async def test_first_sign_in_claims_the_code_once(client: httpx.AsyncClient, world: World) -> None:
    admin = await world.user("admin")
    code = await made(client, admin)
    other = await made(client, admin)
    user = await world.user("user")

    assert (await sign_in(client, user, code["code"].lower()))["referral"] == "claimed"
    # Later sign-ins send it again; another code cannot replace it.
    assert (await sign_in(client, user, code["code"]))["referral"] == "already"
    assert (await sign_in(client, user, other["code"]))["referral"] == "already"

    listed = await client.get(CODES, headers=admin.headers)
    by_id = {c["id"]: c for c in listed.json()}
    assert by_id[code["id"]]["redemptions"] == 1
    assert by_id[other["id"]]["redemptions"] == 0
    signed_in = await world.db.fetch(
        "select details from app.audit_log where actor_id = $1 and action = 'auth.sign_in' "
        "order by at, id",
        user.id,
    )
    assert [json.loads(r["details"]).get("referral") for r in signed_in] == ["claimed", None, None]


async def test_a_bad_code_never_stops_a_sign_in(client: httpx.AsyncClient, world: World) -> None:
    admin = await world.user("admin")
    off = await made(client, admin, is_active=False)
    good = await made(client, admin)
    user = await world.user("user")

    assert (await sign_in(client, user, "NOSUCHCODE"))["referral"] == "invalid"
    assert (await sign_in(client, user, off["code"]))["referral"] == "invalid"
    # Not even text a person could have typed: ignored without asking the database.
    for junk in ("<script>", "x" * 200, "   ", ""):
        assert (await sign_in(client, user, junk))["referral"] is None
    assert (await sign_in(client, user, None))["referral"] is None

    # Students and staff cannot claim: a code is for a new sign-up.
    student = await world.student()
    assert (await sign_in(client, student, good["code"]))["referral"] is None
    assert (await sign_in(client, admin, good["code"]))["referral"] is None
    count = await world.db.fetchval("select count(*) from app.referral_redemptions")
    listed = await client.get(CODES, headers=admin.headers)
    assert sum(c["redemptions"] for c in listed.json()) == count
    assert {c["id"]: c["redemptions"] for c in listed.json()}[good["id"]] == 0


async def test_a_limit_is_never_exceeded_even_at_the_same_moment(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    code = await made(client, admin, max_redemptions=2)
    users = [await world.user("user") for _ in range(5)]

    results = await asyncio.gather(*(sign_in(client, u, code["code"]) for u in users))

    assert sorted(r["referral"] for r in results) == ["claimed"] * 2 + ["invalid"] * 3
    listed = await client.get(CODES, params={"q": code["code"]}, headers=admin.headers)
    assert (listed.json()[0]["redemptions"], listed.json()[0]["status"]) == (2, "used_up")
    assert (await client.post(CHECK, json={"code": code["code"]})).json()["valid"] is False


# --- The discount ----------------------------------------------------------------


async def test_enrolling_takes_the_discount_off_the_largest_fee(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    code = await made(client, admin, discount_value="12.5")
    user = await world.user("user")
    await sign_in(client, user, code["code"])
    small, large = await course_slugs(world, 2)

    waiting = await client.get(f"{API}/admin/users", headers=admin.headers)
    mine = next(u for u in waiting.json()["items"] if u["id"] == str(user.id))
    assert mine["referral"]["code"] == code["code"]
    assert mine["referral"]["applied"] is False

    student = await enrol(client, world, admin, user, (small, "4000"), (large, "9999.99"))

    fees = {e["course_title"]: e["fee_amount"] for e in student["enrollments"]}
    assert sorted(fees.values()) == ["4000.00", "8749.99"]  # 9999.99 less 12.5%, to the paisa
    referral = student["referral"]
    assert referral["applied"] is True
    assert (referral["list_fee"], referral["discount_amount"]) == ("9999.99", "1250.00")
    assert fees[referral["course_title"]] == "8749.99"
    assert student["total_fee"] == "12749.99"
    assert "referral.applied" in await audit_actions(world, admin)

    # Once only: a course added later is charged in full.
    third = (await course_slugs(world, 3))[2]
    more = await client.patch(
        f"{API}/admin/students/{user.id}",
        json={
            "enrollments": [{"course_id": str(await world.course_id(third)), "fee_amount": "20000"}]
        },
        headers=admin.headers,
    )
    assert more.status_code == 200, more.text
    assert more.json()["total_fee"] == "32749.99"
    assert more.json()["referral"]["discount_amount"] == "1250.00"

    # The student sees it with their fees.
    my_fees = await client.get(f"{API}/me/fees", headers=user.headers)
    assert my_fees.status_code == 200, my_fees.text
    assert my_fees.json()["referral"]["code"] == code["code"]
    assert my_fees.json()["referral"]["discount_amount"] == "1250.00"


async def test_a_fixed_discount_never_takes_a_fee_below_zero(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    code = await made(client, admin, discount_type="amount", discount_value="5000")
    user = await world.user("user")
    await sign_in(client, user, code["code"])
    (slug,) = await course_slugs(world, 1)

    student = await enrol(client, world, admin, user, (slug, "3000"))

    assert student["enrollments"][0]["fee_amount"] == "0.00"
    assert student["referral"]["discount_amount"] == "3000.00"


async def test_a_claim_keeps_the_discount_it_was_made_with(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    code = await made(client, admin, discount_value="20")
    user = await world.user("user")
    await sign_in(client, user, code["code"])
    # After the claim the code is made smaller and then switched off.
    changed = await client.patch(
        f"{CODES}/{code['id']}",
        json={"discount_value": "5", "is_active": False},
        headers=admin.headers,
    )
    assert changed.status_code == 200, changed.text
    (slug,) = await course_slugs(world, 1)

    student = await enrol(client, world, admin, user, (slug, "10000"))

    assert student["enrollments"][0]["fee_amount"] == "8000.00"


async def test_the_discount_waits_for_the_first_fee(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    code = await made(client, admin, discount_value="10")
    user = await world.user("user")
    await sign_in(client, user, code["code"])
    (slug,) = await course_slugs(world, 1)

    free = await enrol(client, world, admin, user, (slug, "0"))
    assert free["referral"]["applied"] is False

    priced = await client.patch(
        f"{API}/admin/students/{user.id}",
        json={
            "enrollments": [{"course_id": str(await world.course_id(slug)), "fee_amount": "6000"}]
        },
        headers=admin.headers,
    )
    assert priced.status_code == 200, priced.text
    assert priced.json()["enrollments"][0]["fee_amount"] == "5400.00"
    assert priced.json()["referral"]["applied"] is True


async def test_enrolling_someone_without_a_code_changes_nothing(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    user = await world.user("user")
    (slug,) = await course_slugs(world, 1)

    student = await enrol(client, world, admin, user, (slug, "7000"))

    assert student["enrollments"][0]["fee_amount"] == "7000.00"
    assert student["referral"] is None
    assert "referral.applied" not in await audit_actions(world, admin)


async def test_a_claimed_code_cannot_be_deleted_and_lists_who_used_it(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    code = await made(client, admin)
    first = await world.user("user", full_name="Asha Rao")
    second = await world.user("user", full_name="Vikram Shah")
    for user in (first, second):
        await sign_in(client, user, code["code"])
    (slug,) = await course_slugs(world, 1)
    await enrol(client, world, admin, first, (slug, "2000"))

    refused = await client.delete(f"{CODES}/{code['id']}", headers=admin.headers)
    assert (refused.status_code, refused.json()["error"]["code"]) == (409, "code_in_use")

    page = await client.get(f"{CODES}/{code['id']}/redemptions", headers=admin.headers)
    assert page.status_code == 200, page.text
    assert page.json()["page"]["total"] == 2
    people = {p["full_name"]: p for p in page.json()["items"]}
    assert people["Asha Rao"]["applied"] is True
    assert people["Asha Rao"]["discount_amount"] == "200.00"
    assert people["Asha Rao"]["role"] == "student"
    assert people["Vikram Shah"]["applied"] is False
    assert people["Vikram Shah"]["discount_amount"] is None

    past_the_end = await client.get(
        f"{CODES}/{code['id']}/redemptions", params={"offset": 50}, headers=admin.headers
    )
    assert (past_the_end.json()["items"], past_the_end.json()["page"]["total"]) == ([], 2)
    missing = await client.get(f"{CODES}/{uuid.uuid4()}/redemptions", headers=admin.headers)
    assert missing.status_code == 404


# --- At the database -------------------------------------------------------------


async def test_codes_and_claims_are_closed_at_the_database(
    client: httpx.AsyncClient, world: World, as_api: AsApi
) -> None:
    admin = await world.user("admin")
    code = await made(client, admin)
    alice = await world.user("user")
    bob = await world.user("user")
    for user in (alice, bob):
        await sign_in(client, user, code["code"])

    # A non-admin cannot read the codes, and sees only their own claim.
    assert await as_api.run(alice, "select 1 from app.referral_codes") == []
    rows = await as_api.run(alice, "select user_id from app.referral_redemptions")
    assert [r["user_id"] for r in rows] == [alice.id]
    assert await as_api.run(None, "select 1 from app.referral_redemptions") == []

    # Nobody writes a claim directly, and only an admin applies a discount.
    for actor, statement in (
        (alice, "update app.referral_redemptions set discount_value = 100"),
        (alice, "delete from app.referral_redemptions"),
        (admin, "update app.referral_redemptions set discount_value = 100"),
        (alice, f"select app.apply_referral_discount('{alice.id}')"),
        (
            alice,
            "insert into app.referral_codes (code, discount_type, discount_value) "
            "values ('FREEFORME', 'percent', 100)",
        ),
    ):
        try:
            await as_api.run(actor, statement)
        except asyncpg.PostgresError as exc:
            assert getattr(exc, "sqlstate", None) == "42501", statement
        else:
            raise AssertionError(f"not refused: {statement}")
