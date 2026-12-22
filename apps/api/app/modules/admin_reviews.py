"""Resume and LinkedIn review, the staff side (trainers and admins).

The queue lives under /staff because trainers use it; everything under /admin
is for admins only. Deleting a submission is the one admin-only action.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import Field

from app.auth.context import AdminDep, Ctx, StaffDep, log_denied
from app.core.errors import (
    bad_request,
    conflict,
    error_responses,
    forbidden,
    not_found,
    unavailable,
)
from app.core.media_tokens import MediaTokenError
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel
from app.integrations.storage import purge_discarded_uploads
from app.modules.reviews import ReviewKind, SubmissionStatus

router = APIRouter(tags=["staff: reviews"])


class QueueItem(ResponseModel):
    id: UUID
    kind: ReviewKind
    status: SubmissionStatus
    student_id: UUID
    student_name: str
    student_email: str
    course_id: UUID | None
    course_title: str | None
    # Resume: the file's name, type and size. Open it with the file-link route.
    file_name: str | None
    content_type: str | None
    size_bytes: int | None
    # LinkedIn: the profile link.
    url: str | None
    feedback: str | None
    # Who picked it up (in review) or finished it (reviewed).
    reviewer_id: UUID | None
    reviewer_name: str | None
    reviewed_at: datetime | None
    created_at: datetime
    updated_at: datetime


class QueuePage(ResponseModel):
    items: list[QueueItem]
    page: PageMeta


class WriteReview(RequestModel):
    feedback: str = Field(min_length=1, max_length=10_000)


class FileLink(ResponseModel):
    url: str
    expires_at: datetime


_SELECT = """
    select s.id, s.kind, s.status, s.user_id as student_id,
           p.full_name as student_name, p.email as student_email,
           s.course_id, c.title as course_title,
           s.original_name as file_name, s.content_type, s.size_bytes, s.url,
           s.feedback, s.reviewed_by as reviewer_id, r.full_name as reviewer_name,
           s.reviewed_at, s.created_at, s.updated_at
    from app.submissions s
    join app.profiles p on p.id = s.user_id
    left join app.courses c on c.id = s.course_id
    left join app.profiles r on r.id = s.reviewed_by
"""

_COUNT = "select count(*) from app.submissions s"

_FILTER = """
    where s.kind in ('resume', 'linkedin')
      and ($1::app.submission_kind is null or s.kind = $1::app.submission_kind)
      and ($2::app.submission_status is null or s.status = $2::app.submission_status)
      and ($3::uuid is null or s.course_id = $3)
      and ($4::uuid is null or s.user_id = $4)
"""


async def _one(ctx: Ctx, submission_id: UUID, *, lock: bool = False) -> QueueItem:
    row = await ctx.db.fetchrow(
        _SELECT
        + " where s.id = $1 and s.kind in ('resume', 'linkedin')"
        + (" for update of s" if lock else ""),
        submission_id,
    )
    if row is None:
        raise not_found("Submission not found.")
    return QueueItem(**dict(row))


@router.get(
    "/staff/submissions",
    response_model=QueuePage,
    responses=error_responses(401, 403, 422),
    summary="The review queue, oldest waiting first",
)
async def staff_list_submissions(
    ctx: StaffDep,
    limit: LimitParam = 25,
    offset: OffsetParam = 0,
    kind: Annotated[ReviewKind | None, Query()] = None,
    status: Annotated[SubmissionStatus | None, Query()] = None,
    course_id: Annotated[UUID | None, Query()] = None,
    student_id: Annotated[UUID | None, Query()] = None,
) -> QueuePage:
    """Waiting and in-review submissions come first (oldest first), then the
    finished ones (newest first)."""
    args = (kind, status, course_id, student_id)
    rows = await ctx.db.fetch(
        _SELECT
        + _FILTER
        + """
        order by (s.status = 'reviewed'),
                 case when s.status = 'reviewed' then null else s.created_at end,
                 s.created_at desc, s.id
        limit $5 offset $6
        """,
        *args,
        limit,
        offset,
    )
    total: int = await ctx.db.fetchval(_COUNT + _FILTER, *args)
    return QueuePage(
        items=[QueueItem(**dict(r)) for r in rows],
        page=PageMeta(total=total, limit=limit, offset=offset),
    )


@router.get(
    "/staff/submissions/{submission_id}",
    response_model=QueueItem,
    responses=error_responses(401, 403, 404, 422),
    summary="One submission",
)
async def staff_get_submission(submission_id: UUID, ctx: StaffDep) -> QueueItem:
    return await _one(ctx, submission_id)


@router.post(
    "/staff/submissions/{submission_id}/start",
    response_model=QueueItem,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Mark a submission as being reviewed by me",
)
async def staff_start_review(submission_id: UUID, ctx: StaffDep) -> QueueItem:
    current = await _one(ctx, submission_id, lock=True)
    if current.status == "reviewed":
        raise conflict("already_reviewed", "This submission has already been reviewed.")
    await ctx.db.execute(
        "update app.submissions set status = 'in_review' where id = $1", submission_id
    )
    await ctx.audit("submission.review_started", entity_type="submission", entity_id=submission_id)
    return await _one(ctx, submission_id)


@router.post(
    "/staff/submissions/{submission_id}/review",
    response_model=QueueItem,
    responses=error_responses(401, 403, 404, 422),
    summary="Write feedback and mark the submission as reviewed",
)
async def staff_write_review(submission_id: UUID, body: WriteReview, ctx: StaffDep) -> QueueItem:
    """The database records who reviewed it and when. Sending this again for a
    reviewed submission replaces the feedback (and the reviewer)."""
    await _one(ctx, submission_id, lock=True)
    await ctx.db.execute(
        "update app.submissions set status = 'reviewed', feedback = $2 where id = $1",
        submission_id,
        body.feedback,
    )
    # The feedback itself stays out of the audit log.
    await ctx.audit("submission.reviewed", entity_type="submission", entity_id=submission_id)
    return await _one(ctx, submission_id)


def _ip(ctx: Ctx) -> str | None:
    return ctx.ip if ctx.ip and ctx.ip != "unknown" else None


@router.post(
    "/staff/submissions/{submission_id}/file-link",
    response_model=FileLink,
    responses=error_responses(400, 401, 403, 404, 422),
    summary="Get a short-lived link to a submitted resume",
)
async def staff_create_submission_file_link(
    submission_id: UUID, request: Request, ctx: StaffDep
) -> FileLink:
    """The link works only for this staff member, in this session, for a few
    minutes. Where the file is stored is never sent to the browser."""
    has_file = await ctx.db.fetchval(
        "select storage_key is not null from app.submissions where id = $1", submission_id
    )
    if has_file is None:
        raise not_found("Submission not found.")
    if not has_file:
        raise bad_request("no_file", "This submission is a link, not a file.")
    state = request.app.state
    grant = state.media_signer.issue(
        submission_id,
        ctx.principal.user_id,
        ctx.principal.session_id,
        state.settings.media_token_ttl_seconds,
        purpose="submission",
    )
    await ctx.db.execute(
        "select app.log_access('submission_file', $1, $2::inet)", submission_id, _ip(ctx)
    )
    return FileLink(
        url=f"/api/v1/staff/submission-files?token={state.media_signer.encode(grant)}",
        expires_at=datetime.fromtimestamp(grant.expires_at, UTC),
    )


@router.get(
    "/staff/submission-files",
    status_code=307,
    response_class=RedirectResponse,
    responses=error_responses(401, 403, 404, 422, 503),
    summary="Open a submitted resume from a file link",
)
async def staff_open_submission_file(
    request: Request,
    ctx: StaffDep,
    token: Annotated[str, Query(min_length=20, max_length=600)],
) -> RedirectResponse:
    """Checks the link again, then redirects to storage with a URL that lasts about a minute."""
    state = request.app.state
    try:
        grant = state.media_signer.decode(token, purpose="submission")
    except MediaTokenError as exc:
        log_denied(request, f"media_token:{exc}", ctx.principal.user_id)
        raise forbidden(
            "media_link_invalid", "This link has expired. Open the file again."
        ) from exc
    if grant.user_id != ctx.principal.user_id or grant.session_id != ctx.principal.session_id:
        log_denied(request, "media_token:other_session", ctx.principal.user_id)
        raise forbidden("media_link_invalid", "This link has expired. Open the file again.")

    # The link was issued for a submission (a link to a lesson file is
    # refused above), so its id names a submission.
    row = await ctx.db.fetchrow(
        "select storage_key, original_name, content_type from app.submissions where id = $1",
        grant.asset_id,
    )
    if row is None or row["storage_key"] is None:
        raise not_found("File not found.")
    if state.storage is None:
        raise unavailable("storage_not_configured", "File storage is not set up yet.")
    # A file a student sent us is always downloaded, never shown inside the
    # browser: whatever it contains, it does not run in a page.
    url = state.storage.presign_get(
        row["storage_key"],
        state.settings.storage_url_ttl_seconds,
        row["original_name"],
        row["content_type"],
        disposition="attachment",
    )
    return RedirectResponse(url, status_code=307, headers={"Cache-Control": "no-store"})


@router.delete(
    "/admin/submissions/{submission_id}",
    status_code=204,
    responses=error_responses(401, 403, 404, 422),
    summary="Delete a submission (admins only). Its file is removed from storage.",
)
async def admin_delete_submission(submission_id: UUID, request: Request, ctx: AdminDep) -> Response:
    deleted = await ctx.db.execute("delete from app.submissions where id = $1", submission_id)
    if deleted != "DELETE 1":
        raise not_found("Submission not found.")
    # The database marked the resume's upload as discarded; remove the file now.
    await purge_discarded_uploads(ctx.db, request.app.state.storage)
    await ctx.audit("submission.deleted", entity_type="submission", entity_id=submission_id)
    return Response(status_code=204)
