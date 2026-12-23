"""The signed-in user's devices.

A student may register two devices and use one at a time. The web app asks
`GET /me/device` every 45 seconds and when the window regains focus; when the
answer is "not current" the account was opened somewhere else and this
browser signs out.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Header

from app.auth.context import BaseCtxDep, device_is_current, hash_device_id
from app.core.errors import error_responses
from app.core.schemas import ResponseModel

router = APIRouter(prefix="/me", tags=["devices"])


class DeviceCheck(ResponseModel):
    # False: this account is now active on another device. Sign out here.
    current: bool


class MyDevice(ResponseModel):
    id: UUID
    label: str
    is_current: bool
    is_this_device: bool
    first_seen_at: datetime
    last_seen_at: datetime


DeviceId = Annotated[str | None, Header(min_length=16, max_length=128)]


@router.get(
    "/device",
    response_model=DeviceCheck,
    responses=error_responses(401, 403, 422),
    summary="Is this still the device my account is active on?",
)
async def check_my_device(ctx: BaseCtxDep, x_device_id: DeviceId = None) -> DeviceCheck:
    """The same rule that guards paid content (`DeviceDep`), with no query of its own.

    The answer comes from the database in the statement that loads the caller
    at the start of every request (`app.request_context`). Only students are
    bound to a device: everyone else is always current. A signed-out or
    blocked account gets 401 or 403 from the shared sign-in check before this
    runs, so the web app can treat those the same way.
    """
    return DeviceCheck(current=device_is_current(ctx, x_device_id))


@router.get(
    "/devices",
    response_model=list[MyDevice],
    responses=error_responses(401, 403, 422),
    summary="The devices registered to my account",
)
async def list_my_devices(ctx: BaseCtxDep, x_device_id: DeviceId = None) -> list[MyDevice]:
    rows = await ctx.db.fetch(
        """
        select id, label, is_current, device_hash = $2 as is_this_device,
               first_seen_at, last_seen_at
        from app.user_devices
        where user_id = $1
        order by is_current desc, last_seen_at desc
        """,
        ctx.principal.user_id,
        hash_device_id(x_device_id) if x_device_id else "",
    )
    return [MyDevice(**dict(r)) for r in rows]
