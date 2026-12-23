"""Fees and payments: recording, cancelling, totals, exports, and who may see what."""

from __future__ import annotations

import csv
import io
import uuid
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

import asyncpg
import httpx
import pytest
from fastapi import FastAPI

from tests.conftest import AsApi, World, api_routes
from tests.helpers_people import API, idem, record_payment

FEES = f"{API}/admin/fees"


async def test_admin_records_a_payment_and_totals_follow(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin", full_name="Fee Admin")
    student = await world.user("student")
    enrollment_id = await world.enroll(student, "spoken-english", fee=5000)

    response = await record_payment(
        client,
        admin,
        student.id,
        amount="1500.50",
        enrollment_id=str(enrollment_id),
        mode="bank_transfer",
        reference="UTR123",
        note="First instalment",
    )

    assert response.status_code == 201, response.text
    payment = response.json()
    assert payment["amount"] == "1500.50"
    assert payment["course_title"] is not None
    assert payment["recorded_by_name"] == "Fee Admin"
    assert payment["voided"] is False
    row = await admin_db.fetchrow(
        "select * from app.payments where id = $1", uuid.UUID(payment["id"])
    )
    assert row is not None
    assert row["recorded_by"] == admin.id
    assert row["paid_on"] == await admin_db.fetchval("select app.today()")

    detail = (await client.get(f"{API}/admin/students/{student.id}", headers=admin.headers)).json()
    assert (detail["total_paid"], detail["total_due"]) == ("1500.50", "3499.50")
    audit = await admin_db.fetchrow(
        "select * from app.audit_log where entity_id = $1 and action = 'payment.recorded'",
        uuid.UUID(payment["id"]),
    )
    assert audit is not None
    assert audit["actor_id"] == admin.id


async def test_same_idempotency_key_never_records_a_second_payment(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    """A double tap on a slow phone."""
    admin = await world.user("admin")
    student = await world.student()
    url = f"{API}/admin/students/{student.id}/payments"
    headers = {**admin.headers, **idem()}
    body = {"amount": "2000", "mode": "cash"}

    first = await client.post(url, json=body, headers=headers)
    second = await client.post(url, json=body, headers=headers)
    third = await client.post(url, json={"amount": "2001", "mode": "cash"}, headers=headers)

    assert first.status_code == 201
    assert second.status_code == 200
    assert second.json()["id"] == first.json()["id"]
    assert second.json()["replayed"] is True
    assert third.status_code == 409
    assert third.json()["error"]["code"] == "idempotency_key_reused"
    assert (
        await admin_db.fetchval("select count(*) from app.payments where user_id = $1", student.id)
        == 1
    )
    missing_key = await client.post(url, json=body, headers=admin.headers)
    assert missing_key.status_code == 422


async def test_payment_validation(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    student = await world.student()
    other = await world.user("student")
    other_enrollment = await world.enroll(other, "spoken-english")
    tomorrow = (await admin_db.fetchval("select app.today()")) + timedelta(days=1)

    invalid: list[dict[str, Any]] = [
        {"amount": "0"},
        {"amount": "-5"},
        {"amount": "10.999"},
        {"amount": "12345678901234"},
        {"amount": "abc"},
        {"mode": "card"},  # not offered
        {"mode": "bitcoin"},
        {"note": "x" * 501},
        {"user_id": str(other.id)},
        {"recorded_by": str(other.id)},
        {"voided_at": "2026-01-01T00:00:00Z"},
    ]
    for extra in invalid:
        response = await record_payment(client, admin, student.id, **extra)
        assert response.status_code == 422, extra

    future = await record_payment(client, admin, student.id, paid_on=tomorrow.isoformat())
    assert future.status_code == 400
    assert future.json()["error"]["code"] == "paid_on_in_future"

    # An enrolment of a different student cannot be paid into.
    crossed = await record_payment(client, admin, student.id, enrollment_id=str(other_enrollment))
    assert crossed.status_code == 400
    assert crossed.json()["error"]["code"] == "unknown_enrollment"

    for not_a_student in (await world.user("user"), await world.user("trainer")):
        response = await record_payment(client, admin, not_a_student.id)
        assert response.status_code == 404
    assert (await record_payment(client, admin, uuid.uuid4())).status_code == 404

    assert (
        await admin_db.fetchval("select count(*) from app.payments where user_id = $1", student.id)
        == 0
    )

    backdated = await record_payment(
        client, admin, student.id, paid_on=date(2026, 1, 5).isoformat()
    )
    assert backdated.status_code == 201


async def test_voided_payment_is_kept_marked_and_drops_out_of_totals(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin", full_name="Void Admin")
    student = await world.user("student")
    enrollment_id = await world.enroll(student, "spoken-english", fee=5000)
    keep = (
        await record_payment(
            client, admin, student.id, amount="1000", enrollment_id=str(enrollment_id)
        )
    ).json()
    wrong = (
        await record_payment(
            client, admin, student.id, amount="4000", enrollment_id=str(enrollment_id)
        )
    ).json()
    await world.register_device(client, student)

    my_fees = (await client.get(f"{API}/me/fees", headers=student.headers)).json()
    assert (my_fees["total_paid"], my_fees["state"]) == ("5000.00", "cleared")

    no_reason = await client.post(
        f"{API}/admin/payments/{wrong['id']}/void", json={"reason": "  "}, headers=admin.headers
    )
    assert no_reason.status_code == 422
    voided = await client.post(
        f"{API}/admin/payments/{wrong['id']}/void",
        json={"reason": "Entered twice"},
        headers=admin.headers,
    )
    assert voided.status_code == 200, voided.text
    assert voided.json()["voided"] is True
    assert voided.json()["void_reason"] == "Entered twice"
    assert voided.json()["voided_by_name"] == "Void Admin"

    again = await client.post(
        f"{API}/admin/payments/{wrong['id']}/void", json={"reason": "Again"}, headers=admin.headers
    )
    assert again.status_code == 409
    assert again.json()["error"]["code"] == "payment_already_voided"
    missing = await client.post(
        f"{API}/admin/payments/{uuid.uuid4()}/void", json={"reason": "x"}, headers=admin.headers
    )
    assert missing.status_code == 404

    # The row is still there, for the admin, marked.
    listed = (
        await client.get(f"{API}/admin/students/{student.id}/payments", headers=admin.headers)
    ).json()
    assert listed["page"]["total"] == 2
    assert {p["id"]: p["voided"] for p in listed["items"]} == {keep["id"]: False, wrong["id"]: True}
    assert (
        await admin_db.fetchval("select count(*) from app.payments where user_id = $1", student.id)
        == 2
    )

    # It counts nowhere.
    detail = (await client.get(f"{API}/admin/students/{student.id}", headers=admin.headers)).json()
    assert (detail["total_paid"], detail["total_due"]) == ("1000.00", "4000.00")
    assert detail["enrollments"][0]["paid_amount"] == "1000.00"
    my_fees = (await client.get(f"{API}/me/fees", headers=student.headers)).json()
    assert (my_fees["total_paid"], my_fees["total_due"], my_fees["state"]) == (
        "1000.00",
        "4000.00",
        "partly_paid",
    )
    assert my_fees["courses"][0]["state"] == "partly_paid"
    mine = (await client.get(f"{API}/me/payments", headers=student.headers)).json()
    assert [p["id"] for p in mine["items"]] == [keep["id"]]
    assert "Entered twice" not in str(mine)

    only_live = await client.get(
        f"{API}/admin/payments",
        params={"student_id": str(student.id), "include_voided": "false"},
        headers=admin.headers,
    )
    assert [p["id"] for p in only_live.json()["items"]] == [keep["id"]]
    english = str(await world.course_id("spoken-english"))
    report = (await client.get(f"{FEES}/courses", headers=admin.headers)).json()
    course_row = next(c for c in report if c["course_id"] == english)
    assert course_row["enrollments"] >= 1


async def test_fee_status_labels_come_from_the_server(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    student = await world.user("student")
    free = await world.enroll(student, "communication", fee=0)
    unpaid = await world.enroll(student, "spoken-english", fee=3000)
    part = await world.enroll(student, "verbal-ability", fee=3000)
    full = await world.enroll(student, "ielts-preparation", fee=3000)
    await record_payment(client, admin, student.id, amount="1", enrollment_id=str(part))
    await record_payment(client, admin, student.id, amount="3000", enrollment_id=str(full))

    response = await client.get(f"{API}/me/fees", headers=student.headers)

    assert response.status_code == 200, response.text
    states = {c["enrollment_id"]: c["state"] for c in response.json()["courses"]}
    assert states == {
        str(free): "no_fee",
        str(unpaid): "not_paid",
        str(part): "partly_paid",
        str(full): "cleared",
    }
    assert response.json()["total_due"] == "5999.00"


async def test_student_sees_only_their_own_fees_and_payments(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    alice = await world.student(fee=5000)
    bob = await world.student(fee=7000)
    bob_payment = (
        await record_payment(client, admin, bob.id, amount="700", note="private note")
    ).json()

    spoof = {"user_id": str(bob.id), "student_id": str(bob.id)}
    fees = await client.get(f"{API}/me/fees", params=spoof, headers=alice.headers)
    payments = await client.get(f"{API}/me/payments", params=spoof, headers=alice.headers)

    assert fees.json()["total_fee"] == "5000.00"
    assert fees.json()["total_paid"] == "0.00"
    assert payments.json() == {"items": [], "page": {"total": 0, "limit": 50, "offset": 0}}

    for method, path in (
        ("GET", f"{API}/admin/students/{bob.id}/payments"),
        ("GET", f"{API}/admin/students/{bob.id}"),
        ("GET", f"{API}/admin/payments"),
        ("GET", f"{API}/admin/fees"),
        ("GET", f"{API}/admin/fees/export.csv"),
        ("GET", f"{API}/admin/payments/export.csv"),
    ):
        assert (await client.request(method, path, headers=alice.headers)).status_code == 403, path

    # Bob sees his payment, without the admin's internal note.
    own = (await client.get(f"{API}/me/payments", headers=bob.headers)).json()
    assert [p["id"] for p in own["items"]] == [bob_payment["id"]]
    assert "private note" not in str(own)
    assert set(own["items"][0]) == {
        "id",
        "course_title",
        "amount",
        "mode",
        "paid_on",
        "reference",
        "created_at",
    }


async def test_student_cannot_record_or_void_a_payment(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any], as_api: AsApi
) -> None:
    admin = await world.user("admin")
    student = await world.student(fee=5000)
    payment = (await record_payment(client, admin, student.id, amount="100")).json()

    for actor in (student, await world.user("trainer"), await world.user("user")):
        recorded = await record_payment(client, actor, student.id, amount="5000")
        assert recorded.status_code == 403
        voided = await client.post(
            f"{API}/admin/payments/{payment['id']}/void",
            json={"reason": "mine"},
            headers=actor.headers,
        )
        assert voided.status_code == 403

    # Straight at the database, as the API's own role, it is refused as well.
    for query in (
        "insert into app.payments (user_id, amount, mode, recorded_by) values ($1, 5000, 'cash', $1)",
        "select app.void_payment((select id from app.payments where user_id = $1 limit 1), 'mine')",
    ):
        try:
            await as_api.run(student, query, student.id)
        except asyncpg.InsufficientPrivilegeError:
            pass
        else:
            raise AssertionError(query)

    row = await admin_db.fetchrow(
        "select count(*) as n, sum(amount) as total, count(voided_at) as voided "
        "from app.payments where user_id = $1",
        student.id,
    )
    assert row is not None
    assert (row["n"], row["total"], row["voided"]) == (1, 100, 0)


async def test_payments_cannot_be_edited_or_deleted_by_any_route(
    app: FastAPI,
    client: httpx.AsyncClient,
    world: World,
    admin_db: asyncpg.Pool[Any],
    as_api: AsApi,
) -> None:
    admin = await world.user("admin")
    student = await world.student()
    payment = (await record_payment(client, admin, student.id, amount="250")).json()

    # No route about payments changes or removes one: only record and void exist.
    payment_routes = [r for r in api_routes(app) if "payment" in r.path]
    assert len(payment_routes) >= 6
    writes = sorted(
        (m, r.path.removeprefix(API)) for r in payment_routes for m in r.methods if m != "GET"
    )
    assert writes == [
        ("POST", "/admin/payments/{payment_id}/void"),
        ("POST", "/admin/students/{student_id}/payments"),
    ]

    for method in ("DELETE", "PUT", "PATCH"):
        for path in (
            f"{API}/admin/payments/{payment['id']}",
            f"{API}/admin/students/{student.id}/payments/{payment['id']}",
            f"{API}/admin/students/{student.id}/payments",
            f"{API}/admin/payments",
        ):
            response = await client.request(
                method, path, json={"amount": "1"}, headers=admin.headers
            )
            assert response.status_code in (404, 405), f"{method} {path}"

    # Even an admin's own database statements are refused: the API's database
    # role has no right to update or delete a payment at all.
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(
            admin, "update app.payments set amount = 1 where id = $1", uuid.UUID(payment["id"])
        )
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await as_api.run(admin, "delete from app.payments where id = $1", uuid.UUID(payment["id"]))
    row = await admin_db.fetchrow(
        "select amount from app.payments where id = $1", uuid.UUID(payment["id"])
    )
    assert row is not None
    assert row["amount"] == 250


async def test_fees_table_filters_totals_and_pages(client: httpx.AsyncClient, world: World) -> None:
    admin = await world.user("admin")
    marker = f"Fee{uuid.uuid4().hex[:8]}"
    owing = await world.user("student", full_name=f"{marker} A")
    await world.enroll(owing, "spoken-english", fee=5000)
    await record_payment(client, admin, owing.id, amount="1000")
    cleared = await world.user("student", full_name=f"{marker} B")
    await world.enroll(cleared, "ielts-preparation", fee=2000)
    await record_payment(client, admin, cleared.id, amount="2000")

    everyone = (await client.get(FEES, params={"q": marker}, headers=admin.headers)).json()
    assert everyone["page"]["total"] == 2
    assert everyone["totals"] == {
        "total_fee": "7000.00",
        "total_paid": "3000.00",
        "total_due": "4000.00",
    }
    # Largest due first.
    assert [(i["full_name"], i["state"]) for i in everyone["items"]] == [
        (f"{marker} A", "partly_paid"),
        (f"{marker} B", "cleared"),
    ]
    assert len(everyone["items"][0]["courses"]) == 1

    due = (
        await client.get(FEES, params={"q": marker, "state": "due"}, headers=admin.headers)
    ).json()
    assert [i["student_id"] for i in due["items"]] == [str(owing.id)]
    by_course = (
        await client.get(
            FEES,
            params={"q": marker, "course_id": str(await world.course_id("ielts-preparation"))},
            headers=admin.headers,
        )
    ).json()
    assert [i["student_id"] for i in by_course["items"]] == [str(cleared.id)]
    paged = (
        await client.get(FEES, params={"q": marker, "limit": 1, "offset": 1}, headers=admin.headers)
    ).json()
    assert len(paged["items"]) == 1
    assert paged["page"] == {"total": 2, "limit": 1, "offset": 1}
    assert (await client.get(FEES, params={"limit": 101}, headers=admin.headers)).status_code == 422
    assert (await client.get(FEES, params={"state": "x"}, headers=admin.headers)).status_code == 422

    dues = (
        await client.get(f"{FEES}/top-dues", params={"limit": 100}, headers=admin.headers)
    ).json()
    listed = [d["student_id"] for d in dues]
    # The list is capped, and other tests add students with dues to the same
    # database: the student must be listed unless the cap is already full.
    assert str(owing.id) in listed or len(listed) == 100
    assert str(cleared.id) not in listed
    amounts = [Decimal(d["total_due"]) for d in dues]
    assert amounts == sorted(amounts, reverse=True)


async def test_expiring_access_report(client: httpx.AsyncClient, world: World) -> None:
    admin = await world.user("admin")
    soon = await world.user("student")
    await world.enroll(soon, "spoken-english", access_days=2)
    later = await world.user("student")
    await world.enroll(later, "spoken-english", access_days=20)

    week = (await client.get(f"{FEES}/expiring", headers=admin.headers)).json()
    month = (
        await client.get(f"{FEES}/expiring", params={"days": 30}, headers=admin.headers)
    ).json()

    assert str(soon.id) in [e["student_id"] for e in week]
    assert str(later.id) not in [e["student_id"] for e in week]
    assert str(later.id) in [e["student_id"] for e in month]
    assert next(e for e in week if e["student_id"] == str(soon.id))["days_left"] == 2
    assert (
        await client.get(f"{FEES}/expiring", params={"days": 999}, headers=admin.headers)
    ).status_code == 422


def _parse(response: httpx.Response) -> list[list[str]]:
    return list(csv.reader(io.StringIO(response.text)))


async def test_csv_exports_neutralise_formulas_and_are_admin_only(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    marker = uuid.uuid4().hex[:8]
    evil_name = f'=HYPERLINK("http://evil.test/{marker}","Click")'
    student = await world.user("student", full_name=evil_name)
    await admin_db.execute(
        "update app.profiles set phone = '+91 99999 00000' where id = $1", student.id
    )
    await world.enroll(student, "spoken-english", fee=5000)
    await record_payment(client, admin, student.id, amount="500", reference="@SUM(A1)", note="-2+3")
    tabbed = (
        await record_payment(client, admin, student.id, amount="600", note="plain, with comma")
    ).json()
    # Request bodies are trimmed, so a leading tab can only already be in the data.
    await admin_db.execute(
        "update app.payments set reference = $2 where id = $1", uuid.UUID(tabbed["id"]), "\tcmd"
    )

    fees = await client.get(
        f"{API}/admin/fees/export.csv", params={"q": marker}, headers=admin.headers
    )
    payments = await client.get(
        f"{API}/admin/payments/export.csv",
        params={"student_id": str(student.id)},
        headers=admin.headers,
    )

    for response in (fees, payments):
        assert response.status_code == 200, response.text
        assert response.headers["content-type"] == "text/csv; charset=utf-8"
        assert response.headers["content-disposition"].startswith("attachment; filename=")
        assert response.headers["cache-control"] == "no-store"
        for row in _parse(response)[1:]:
            for cell in row:
                assert not cell.startswith(("=", "+", "-", "@", "\t", "\r")), cell

    fee_rows = _parse(fees)
    assert fee_rows[0][:3] == ["Name", "Email", "Phone"]
    assert len(fee_rows) == 2
    assert fee_rows[1][0] == "'" + evil_name
    assert fee_rows[1][2] == "'+91 99999 00000"
    assert fee_rows[1][4:8] == ["5000.00", "1100.00", "3900.00", "Partly paid"]

    payment_rows = _parse(payments)
    assert len(payment_rows) == 3
    # The method is written as people say it, not as the stored code.
    mode_column = payment_rows[0].index("Mode")
    assert {row[mode_column] for row in payment_rows[1:]} == {"UPI"}
    cells = {cell for row in payment_rows[1:] for cell in row}
    assert {"'@SUM(A1)", "'-2+3", "'\tcmd", "plain, with comma", "'" + evil_name} <= cells

    for role in ("user", "student", "trainer"):
        actor = await world.user(role)
        for path in ("fees/export.csv", "payments/export.csv"):
            denied = await client.get(f"{API}/admin/{path}", headers=actor.headers)
            assert denied.status_code == 403, f"{role} {path}"
            assert "text/csv" not in denied.headers["content-type"]

    exported = await admin_db.fetchval(
        "select count(*) from app.audit_log where actor_id = $1 and action like '%.exported'",
        admin.id,
    )
    assert exported == 2


async def test_general_user_has_no_fees_page(client: httpx.AsyncClient, world: World) -> None:
    user = await world.user("user")
    for path in ("fees", "payments"):
        response = await client.get(f"{API}/me/{path}", headers=user.headers)
        assert response.status_code == 403
        assert response.json()["error"]["code"] == "feature_not_available"


def test_csv_payment_methods_and_times_are_written_for_people() -> None:
    from datetime import UTC, datetime
    from typing import get_args

    from app.modules.admin_fees import PAYMENT_MODE_LABELS, PaymentMode, csv_time_ist

    # Every method a payment can have has a label.
    assert set(PAYMENT_MODE_LABELS) == set(get_args(PaymentMode))
    assert PAYMENT_MODE_LABELS["upi"] == "UPI"
    assert PAYMENT_MODE_LABELS["bank_transfer"] == "Bank transfer"
    assert PAYMENT_MODE_LABELS["cash"] == "Cash"
    # 18:45 UTC is 00:15 the next day in India.
    assert csv_time_ist(datetime(2026, 12, 23, 18, 45, 7, tzinfo=UTC)) == "2026-12-24 00:15:07"
    assert csv_time_ist(None) is None
