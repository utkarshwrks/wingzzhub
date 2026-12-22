"""Admin: settings and the email outbox.

Settings are the few numbers an admin may tune (booking limits, AI practice
limits). Each has a range stored with it; the database refuses a value outside
it by any path. Other parts of the API read them through database functions.

The outbox holds the booking emails waiting to be sent. An admin can see what
is waiting or failed (never the content of a mail) and can ask for the due
ones to be sent now.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Path, Query, Request
from pydantic import Field

from app.auth.context import AdminDep
from app.core import outbox
from app.core.errors import error_responses, not_found
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel
from app.integrations.email import EmailSender

router = APIRouter(prefix="/admin", tags=["Admin: settings"])

SettingKey = Annotated[str, Path(pattern=r"^[a-z][a-z0-9_]{2,60}$")]
OutboxStatus = Literal["pending", "sending", "sent", "failed"]
OutboxKind = Literal["booking_confirmed", "booking_cancelled", "booking_rescheduled"]
# A request waits for the mail server, so it sends a few at a time.
SEND_NOW_MAX = 20


# --- Settings ------------------------------------------------------------------


class Setting(ResponseModel):
    key: str
    value: int
    min_value: int
    max_value: int
    unit: str
    description: str
    updated_at: datetime
    updated_by_name: str | None


class SettingList(ResponseModel):
    items: list[Setting]


class UpdateSetting(RequestModel):
    # strict: "5" or 5.0 is not a whole number here.
    value: int = Field(strict=True)


_SETTING_SELECT = """
    select s.key, s.value, s.min_value, s.max_value, s.unit, s.description, s.updated_at,
           p.full_name as updated_by_name
    from app.settings s
    left join app.profiles p on p.id = s.updated_by
"""


@router.get(
    "/settings",
    response_model=SettingList,
    responses=error_responses(401, 403),
    summary="The numbers an admin may tune",
)
async def admin_list_settings(ctx: AdminDep) -> SettingList:
    rows = await ctx.db.fetch(_SETTING_SELECT + " order by s.key")
    return SettingList(items=[Setting(**dict(r)) for r in rows])


@router.put(
    "/settings/{key}",
    response_model=Setting,
    responses=error_responses(401, 403, 404, 422),
    summary="Change one setting",
)
async def admin_update_setting(key: SettingKey, body: UpdateSetting, ctx: AdminDep) -> Setting:
    """Takes effect at once: the next booking or practice session uses it. A
    value outside the setting's range is refused with the range in the message."""
    old: int | None = await ctx.db.fetchval("select value from app.settings where key = $1", key)
    if old is None:
        raise not_found("Setting not found.")
    new: int = await ctx.db.fetchval("select app.set_setting($1, $2)", key, body.value)
    await ctx.audit("setting.updated", details={"key": key, "old": old, "new": new})
    row = await ctx.db.fetchrow(_SETTING_SELECT + " where s.key = $1", key)
    assert row is not None
    return Setting(**dict(row))


# --- Email outbox ------------------------------------------------------------------


class OutboxMail(ResponseModel):
    id: UUID
    kind: OutboxKind
    status: OutboxStatus
    attempts: int
    last_error: str | None
    to_user_id: UUID
    to_name: str
    created_at: datetime
    next_attempt_at: datetime
    claimed_at: datetime | None
    sent_at: datetime | None


class OutboxCounts(ResponseModel):
    pending: int = 0
    sending: int = 0
    sent: int = 0
    failed: int = 0


class OutboxPage(ResponseModel):
    items: list[OutboxMail]
    page: PageMeta
    counts: OutboxCounts
    # False: no email service is set up, so mail waits here.
    sender_configured: bool


class SendOutbox(RequestModel):
    limit: int = Field(default=10, ge=1, le=SEND_NOW_MAX)


class SendOutboxResult(ResponseModel):
    # False: no email service is set up; nothing was sent and mail stays pending.
    configured: bool
    claimed: int
    sent: int
    retry_later: int
    gave_up: int
    unmarked: int


def _sender(request: Request) -> EmailSender | None:
    sender: EmailSender | None = getattr(request.app.state, "email_sender", None)
    return sender


@router.get(
    "/outbox",
    response_model=OutboxPage,
    tags=["Admin: email outbox"],
    responses=error_responses(401, 403, 422),
    summary="Booking emails: waiting, sent and failed (never their content)",
)
async def admin_list_outbox(
    request: Request,
    ctx: AdminDep,
    limit: LimitParam = 25,
    offset: OffsetParam = 0,
    status: Annotated[OutboxStatus | None, Query()] = None,
) -> OutboxPage:
    rows = await ctx.db.fetch(
        """
        select o.id, o.kind, o.status::text as status, o.attempts, o.last_error,
               o.to_user_id, p.full_name as to_name, o.created_at, o.next_attempt_at,
               o.claimed_at, o.sent_at
        from app.email_outbox o
        join app.profiles p on p.id = o.to_user_id
        where ($1::app.outbox_status is null or o.status = $1::app.outbox_status)
        order by o.created_at desc, o.id desc
        limit $2 offset $3
        """,
        status,
        limit,
        offset,
    )
    by_status = await ctx.db.fetch(
        "select status::text as status, count(*) as n from app.email_outbox group by status"
    )
    counts = OutboxCounts(**{r["status"]: r["n"] for r in by_status})
    total = getattr(counts, status) if status else sum(counts.model_dump().values())
    return OutboxPage(
        items=[OutboxMail(**dict(r)) for r in rows],
        page=PageMeta(total=total, limit=limit, offset=offset),
        counts=counts,
        sender_configured=_sender(request) is not None,
    )


@router.post(
    "/outbox/send",
    response_model=SendOutboxResult,
    tags=["Admin: email outbox"],
    responses=error_responses(401, 403, 422),
    summary="Send the emails that are due, now",
)
async def admin_send_outbox(
    request: Request, ctx: AdminDep, body: SendOutbox | None = None
) -> SendOutboxResult:
    """Sends up to `limit` due mails and answers with numbers only. With no
    email service set up, nothing is sent and `configured` is false.

    The sending runs in its own short transactions (not this request's), so a
    mail that went out stays marked as sent whatever happens afterwards.
    """
    limit = body.limit if body else 10
    result = await outbox.send_pending(
        request.app.state.pool,
        _sender(request),
        limit=limit,
        actor=outbox.OutboxActor(ctx.principal.user_id, ctx.principal.session_id),
    )
    await ctx.audit("outbox.send_requested", details=result.as_dict())
    return SendOutboxResult(**result.as_dict())
