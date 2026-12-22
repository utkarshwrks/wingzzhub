"""Admin: the audit log. Read-only; nothing here writes, edits or deletes an entry."""

from __future__ import annotations

import base64
import binascii
from datetime import UTC, datetime
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Query

from app.auth.context import AdminDep
from app.core.errors import AppError, error_responses
from app.core.schemas import LimitParam, ResponseModel

router = APIRouter(prefix="/admin/audit", tags=["admin: audit"])


class AuditEntry(ResponseModel):
    id: UUID
    at: datetime
    actor_id: UUID | None
    actor_name: str | None
    actor_role: str | None
    action: str
    entity_type: str | None
    entity_id: UUID | None
    request_id: str | None
    ip: str | None
    details: dict[str, Any]


class AuditPage(ResponseModel):
    items: list[AuditEntry]
    # Send this back as `cursor` for the next (older) page. Null on the last page.
    next_cursor: str | None


def _encode_cursor(at: datetime, entry_id: UUID) -> str:
    return base64.urlsafe_b64encode(f"{at.isoformat()}|{entry_id}".encode()).decode().rstrip("=")


def _decode_cursor(cursor: str) -> tuple[datetime, UUID]:
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)).decode()
        at, entry_id = raw.split("|")
        return datetime.fromisoformat(at), UUID(entry_id)
    except (ValueError, binascii.Error, UnicodeDecodeError) as exc:
        raise AppError(422, "invalid_cursor", "This page link is not valid. Start again.") from exc


@router.get(
    "",
    response_model=AuditPage,
    responses=error_responses(401, 403, 422),
    summary="Who did what, newest first",
)
async def admin_list_audit_log(
    ctx: AdminDep,
    limit: LimitParam = 50,
    cursor: Annotated[str | None, Query(min_length=8, max_length=200)] = None,
    actor_id: Annotated[UUID | None, Query()] = None,
    action: Annotated[
        str | None,
        Query(
            min_length=1,
            max_length=60,
            pattern=r"^[a-z][a-z0-9_.]*$",
            description="An action or the start of one, e.g. 'payment.' or 'student.blocked'",
        ),
    ] = None,
    entity_type: Annotated[str | None, Query(min_length=1, max_length=60)] = None,
    entity_id: Annotated[UUID | None, Query()] = None,
    at_from: Annotated[datetime | None, Query(alias="from", description="At or after")] = None,
    at_to: Annotated[datetime | None, Query(alias="to", description="Before")] = None,
) -> AuditPage:
    """Paged by position, not by offset, so pages stay stable while new entries arrive."""
    before_at, before_id = _decode_cursor(cursor) if cursor else (None, None)
    # A time sent without a zone is read as UTC.
    if at_from is not None and at_from.tzinfo is None:
        at_from = at_from.replace(tzinfo=UTC)
    if at_to is not None and at_to.tzinfo is None:
        at_to = at_to.replace(tzinfo=UTC)
    # '_' is a wildcard in LIKE and is common in action names.
    prefix = action.replace("_", "\\_") + "%" if action else None
    rows = await ctx.db.fetch(
        """
        select a.id, a.at, a.actor_id, p.full_name as actor_name, a.actor_role::text as actor_role,
               a.action, a.entity_type, a.entity_id, a.request_id, host(a.ip) as ip, a.details
        from app.audit_log a
        left join app.profiles p on p.id = a.actor_id
        where ($1::uuid is null or a.actor_id = $1)
          and ($2::text is null or a.action like $2)
          and ($3::text is null or a.entity_type = $3)
          and ($4::uuid is null or a.entity_id = $4)
          and ($5::timestamptz is null or a.at >= $5)
          and ($6::timestamptz is null or a.at < $6)
          and ($7::timestamptz is null or (a.at, a.id) < ($7::timestamptz, $8::uuid))
        order by a.at desc, a.id desc
        limit $9
        """,
        actor_id,
        prefix,
        entity_type,
        entity_id,
        at_from,
        at_to,
        before_at,
        before_id,
        limit + 1,
    )
    more = len(rows) > limit
    items = [AuditEntry(**dict(r)) for r in rows[:limit]]
    return AuditPage(
        items=items,
        next_cursor=_encode_cursor(items[-1].at, items[-1].id) if more and items else None,
    )
