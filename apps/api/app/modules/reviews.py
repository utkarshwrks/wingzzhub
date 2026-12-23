"""Resume and LinkedIn review, the student's side.

A resume arrives as a finished upload (the upload routes own the file); this
module turns it into a submission. A LinkedIn profile is just a link.
"""

from __future__ import annotations

import logging
import re
from datetime import datetime
from typing import Literal
from urllib.parse import urlsplit
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import Field, field_validator

from app.auth.context import Ctx, CtxDep, FeatureDep
from app.core.errors import (
    DATABASE_RULES,
    bad_request,
    error_json,
    error_responses,
    forbidden,
)
from app.core.schemas import RequestModel, ResponseModel
from app.integrations.storage import purge_discarded_uploads

router = APIRouter(prefix="/reviews", tags=["reviews"])
logger = logging.getLogger("wingz.reviews")

SubmissionStatus = Literal["pending", "in_review", "reviewed"]
ReviewKind = Literal["resume", "linkedin"]


class SubmitResume(RequestModel):
    upload_id: UUID
    course_id: UUID | None = None


class SubmitLinkedIn(RequestModel):
    url: str = Field(min_length=1, max_length=500)
    course_id: UUID | None = None

    @field_validator("url")
    @classmethod
    def _linkedin_profile(cls, value: str) -> str:
        return linkedin_url(value)


_HOST_RE = re.compile(r"[a-z0-9.-]+")
# "/in/<handle>" with an optional final slash: a person's profile. A handle is
# letters, digits, hyphens and underscores; other alphabets arrive percent-encoded. Company,
# school, post and feed links are not profiles. The web form has the same rule
# (`isLinkedInProfileUrl` in `apps/web/src/lib/linkedin-url.ts`).
_PROFILE_PATH_RE = re.compile(r"/in/((?:[A-Za-z0-9_-]|%[0-9A-Fa-f]{2}){1,200})/?")
_ONLY_ENCODED_DOTS_RE = re.compile(r"(?:%2e)+", re.IGNORECASE)


def linkedin_url(value: str) -> str:
    """An https link to a profile (/in/<handle>) on linkedin.com, and nothing cleverer."""
    message = "Enter your LinkedIn profile link, like https://www.linkedin.com/in/your-name"
    # No whitespace, control characters or backslashes anywhere: browsers read
    # "\\" as "/", so "https://evil.example\\.linkedin.com/" is not LinkedIn.
    if any(c.isspace() or ord(c) < 32 or ord(c) == 127 or c == "\\" for c in value):
        raise ValueError(message)
    try:
        parts = urlsplit(value)
        host = (parts.hostname or "").lower()
        has_port = parts.port is not None
    except ValueError as exc:
        raise ValueError(message) from exc
    on_linkedin = host == "linkedin.com" or host.endswith(".linkedin.com")
    if (
        parts.scheme.lower() != "https"
        or _HOST_RE.fullmatch(host) is None
        or not on_linkedin
        or parts.username is not None
        or parts.password is not None
        or has_port
        or len(parts.path) < 2
    ):
        raise ValueError(message)
    profile = _PROFILE_PATH_RE.fullmatch(parts.path)
    # "%2e%2e" is ".." to a browser, which would open the level above.
    if profile is None or _ONLY_ENCODED_DOTS_RE.fullmatch(profile.group(1)):
        raise ValueError(message)
    # Stored in one canonical form, which is also what the database check expects.
    rest = value[value.index("://") + 3 :]
    return "https://" + host + rest[rest.index("/") :]


class MySubmission(ResponseModel):
    id: UUID
    kind: ReviewKind
    status: SubmissionStatus
    course_id: UUID | None
    course_title: str | None
    # A resume has a file name; a LinkedIn submission has a link.
    file_name: str | None
    url: str | None
    # Present once the review is finished.
    feedback: str | None
    reviewed_at: datetime | None
    created_at: datetime


_MY_SELECT = """
    select s.id, s.kind, s.status, s.course_id, c.title as course_title,
           s.original_name as file_name, s.url,
           case when s.status = 'reviewed' then s.feedback end as feedback,
           case when s.status = 'reviewed' then s.reviewed_at end as reviewed_at,
           s.created_at
    from app.submissions s
    left join app.courses c on c.id = s.course_id
"""


async def _mine(ctx: Ctx, kind: ReviewKind) -> list[MySubmission]:
    rows = await ctx.db.fetch(
        _MY_SELECT
        + " where s.user_id = $1 and s.kind = $2::app.submission_kind"
        + " order by s.created_at desc limit 100",
        ctx.principal.user_id,
        kind,
    )
    return [MySubmission(**dict(r)) for r in rows]


async def _one(ctx: Ctx, submission_id: UUID) -> MySubmission:
    row = await ctx.db.fetchrow(
        _MY_SELECT + " where s.id = $1 and s.user_id = $2", submission_id, ctx.principal.user_id
    )
    assert row is not None
    return MySubmission(**dict(row))


def _refusal(request: Request, exc: asyncpg.PostgresError) -> JSONResponse:
    """The same answer the global handlers give for a database refusal.

    Built here because the resume route must answer without raising: raising
    would roll back the request's transaction, and with it the mark that gets
    the uploaded file deleted.
    """
    request_id = getattr(request.state, "request_id", None)
    state = getattr(exc, "sqlstate", None) or ""
    if state in DATABASE_RULES:
        status, code, message = DATABASE_RULES[state]
        return error_json(status, code, message, request_id)
    if state == "42501":
        return error_json(403, "forbidden", "You do not have access to this.", request_id)
    if state == "P0002":
        return error_json(404, "not_found", "Upload not found.", request_id)
    return error_json(422, "invalid_request", "This resume cannot be submitted.", request_id)


# What submit_resume itself refuses with. Anything else is a real fault and is
# left to the global handler (the stale-upload sweep then removes the file).
_SUBMIT_REFUSALS = ("WZ103", "WZ401", "42501", "P0002", "22023", "23505", "23514", "23503")
# Refusals after which the upload is not ours to throw away: it belongs to
# somebody else, or is not in the "completed" state (still uploading, already
# attached to a submission, already discarded).
_KEEP_UPLOAD = ("P0002", "WZ103")


@router.post(
    "/resume",
    response_model=MySubmission,
    status_code=201,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Submit an uploaded resume for review",
    dependencies=[FeatureDep("resume_review")],
)
async def submit_resume(
    body: SubmitResume, request: Request, ctx: CtxDep
) -> MySubmission | JSONResponse:
    """`upload_id` is a finished resume upload of the caller's own.

    If the submission is refused, the upload is marked as discarded in the same
    request, so the file is removed from storage instead of being left behind.
    """
    try:
        # A savepoint: a refusal undoes only this step, not the whole request.
        async with ctx.db.transaction():
            submission_id: UUID = await ctx.db.fetchval(
                "select app.submit_resume($1, $2)", body.upload_id, body.course_id
            )
    except asyncpg.PostgresError as exc:
        state = getattr(exc, "sqlstate", None) or ""
        if state not in _SUBMIT_REFUSALS:
            raise
        if state not in _KEEP_UPLOAD:
            await _discard_upload(ctx, body.upload_id)
            await purge_discarded_uploads(ctx.db, request.app.state.storage, only=body.upload_id)
        # Returned, not raised, so the discard above is committed.
        return _refusal(request, exc)
    return await _one(ctx, submission_id)


async def _discard_upload(ctx: Ctx, upload_id: UUID) -> None:
    try:
        async with ctx.db.transaction():
            await ctx.db.execute("select app.discard_upload($1, 'submission_failed')", upload_id)
    except asyncpg.PostgresError:
        # Not discardable by this caller. The stale-upload sweep is the backstop.
        logger.warning(
            "upload_discard_failed",
            extra={"event": "upload_discard_failed", "upload_id": str(upload_id)},
        )


@router.get(
    "/resume",
    response_model=list[MySubmission],
    responses=error_responses(401, 403),
    summary="My resume submissions and their feedback",
    dependencies=[FeatureDep("resume_review")],
)
async def list_my_resumes(ctx: CtxDep) -> list[MySubmission]:
    return await _mine(ctx, "resume")


@router.post(
    "/linkedin",
    response_model=MySubmission,
    status_code=201,
    responses=error_responses(401, 403, 409, 422),
    summary="Submit my LinkedIn profile link for review",
    dependencies=[FeatureDep("linkedin_review")],
)
async def submit_linkedin(body: SubmitLinkedIn, ctx: CtxDep) -> MySubmission:
    if body.course_id is not None and not await ctx.db.fetchval(
        "select app.has_course_access($1)", body.course_id
    ):
        raise forbidden("not_enrolled", "You are not enrolled in this course.")
    try:
        submission_id: UUID = await ctx.db.fetchval(
            """
            insert into app.submissions (user_id, kind, course_id, url)
            values ($1, 'linkedin', $2, $3)
            returning id
            """,
            ctx.principal.user_id,
            body.course_id,
            body.url,
        )
    except asyncpg.ForeignKeyViolationError as exc:
        raise bad_request("unknown_course", "That course does not exist.") from exc
    return await _one(ctx, submission_id)


@router.get(
    "/linkedin",
    response_model=list[MySubmission],
    responses=error_responses(401, 403),
    summary="My LinkedIn submissions and their feedback",
    dependencies=[FeatureDep("linkedin_review")],
)
async def list_my_linkedin(ctx: CtxDep) -> list[MySubmission]:
    return await _mine(ctx, "linkedin")
