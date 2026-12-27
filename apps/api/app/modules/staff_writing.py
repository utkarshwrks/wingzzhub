"""Staff: writing prompts (essay, story, PPDT).

A prompt has two halves. What students read (title, instructions, word range,
time limit, level, picture) is in `app.writing_prompts`. The reviewer notes
and the model answer are in `app.writing_prompt_notes`, which students have
no policy on: the notes go to staff and the AI reviewer only, and the model
answer reaches a student from the database after they submit.

A picture is attached through an upload (`prompt_image`: JPEG, PNG or WebP
decided from the file's bytes, 1 MB). A PPDT prompt cannot be published
without one.

Staff see how many attempts and reviews a prompt has and the average score.
They never see a student's text or review: the database has no policy that
would return them.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Literal, Self
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Query, Request, Response
from pydantic import Field, model_validator

from app.auth.context import AdminDep, Ctx, StaffDep
from app.core.content import Level, PlainText, SingleLine, like_pattern
from app.core.errors import conflict, error_responses, not_found
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel

router = APIRouter(prefix="/staff/writing", tags=["staff: writing prompts"])

Kind = Literal["essay", "story", "ppdt"]
Title = Annotated[str, Field(min_length=1, max_length=200), SingleLine]
Instructions = Annotated[str, Field(min_length=1, max_length=2000), PlainText]
ReviewerNotes = Annotated[str, Field(min_length=0, max_length=4000), PlainText]
ModelAnswer = Annotated[str, Field(min_length=0, max_length=6000), PlainText]
Words = Annotated[int, Field(ge=1, le=1500, strict=True)]
Minutes = Annotated[int, Field(ge=1, le=180, strict=True)]


class CreateWritingPrompt(RequestModel):
    kind: Kind
    title: Title
    instructions: Instructions
    min_words: Words = 150
    max_words: Words = 300
    # essay and story only
    time_limit_minutes: Minutes | None = None
    level: Level = "basic"
    reviewer_notes: ReviewerNotes = ""
    model_answer: ModelAnswer = ""

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        if self.min_words > self.max_words:
            raise ValueError("the smallest word count cannot be above the largest")
        if self.kind == "ppdt" and self.time_limit_minutes is not None:
            raise ValueError("a PPDT has a fixed clock and takes no time limit")
        return self


class UpdateWritingPrompt(RequestModel):
    """Only the fields that are sent change. The kind cannot change once there are attempts."""

    kind: Kind | None = None
    title: Title | None = None
    instructions: Instructions | None = None
    min_words: Words | None = None
    max_words: Words | None = None
    time_limit_minutes: Minutes | None = None
    level: Level | None = None
    reviewer_notes: ReviewerNotes | None = None
    model_answer: ModelAnswer | None = None
    is_published: bool | None = None


class AttachWritingPicture(RequestModel):
    upload_id: UUID


class StaffWritingPrompt(ResponseModel):
    id: UUID
    kind: Kind
    title: str
    instructions: str
    min_words: int
    max_words: int
    time_limit_minutes: int | None
    level: Level
    # for staff and the AI reviewer: never sent to students
    reviewer_notes: str
    # shown to a student after they submit
    model_answer: str
    has_picture: bool
    picture_name: str | None
    is_published: bool
    # counts only: staff never see a student's text or review
    attempts: int
    submitted: int
    reviews: int
    average_score: float | None
    created_at: datetime
    updated_at: datetime


class StaffWritingPromptPage(ResponseModel):
    items: list[StaffWritingPrompt]
    page: PageMeta


class StaffWritingPictureLink(ResponseModel):
    url: str
    expires_at: datetime


_SELECT = """
    select p.id, p.kind::text as kind, p.title, p.instructions, p.min_words, p.max_words,
           p.time_limit_minutes, p.level::text as level,
           coalesce(n.reviewer_notes, '') as reviewer_notes,
           coalesce(n.model_answer, '') as model_answer,
           p.image_key is not null as has_picture, p.image_name as picture_name,
           p.is_published,
           coalesce(c.attempts, 0) as attempts, coalesce(c.submitted, 0) as submitted,
           coalesce(c.reviews, 0) as reviews, c.average_score,
           p.created_at, greatest(p.updated_at, n.updated_at) as updated_at
    from app.writing_prompts p
    left join app.writing_prompt_notes n on n.prompt_id = p.id
    left join app.writing_prompt_counts() c on c.prompt_id = p.id
"""


async def _one(ctx: Ctx, prompt_id: UUID) -> StaffWritingPrompt:
    row = await ctx.db.fetchrow(_SELECT + " where p.id = $1", prompt_id)
    if row is None:
        raise not_found("Writing prompt not found.")
    return StaffWritingPrompt(**dict(row))


@router.get(
    "/prompts",
    response_model=StaffWritingPromptPage,
    responses=error_responses(401, 403, 422),
    summary="Writing prompts, drafts included, newest first, with attempt counts",
)
async def staff_list_prompts(
    ctx: StaffDep,
    q: Annotated[str | None, Query(max_length=100)] = None,
    kind: Annotated[Kind | None, Query()] = None,
    published: Annotated[bool | None, Query()] = None,
    limit: LimitParam = 25,
    offset: OffsetParam = 0,
) -> StaffWritingPromptPage:
    where = """
        where ($1::text is null or p.title ilike $1)
          and ($2::text is null or p.kind::text = $2)
          and ($3::boolean is null or p.is_published = $3)
    """
    args = (like_pattern(q), kind, published)
    rows = await ctx.db.fetch(
        _SELECT + where + " order by p.created_at desc, p.id limit $4 offset $5",
        *args,
        limit,
        offset,
    )
    total = await ctx.db.fetchval(
        "select count(*) from app.writing_prompts p " + where,  # noqa: S608
        *args,
    )
    return StaffWritingPromptPage(
        items=[StaffWritingPrompt(**dict(r)) for r in rows],
        page=PageMeta(total=total, limit=limit, offset=offset),
    )


@router.post(
    "/prompts",
    response_model=StaffWritingPrompt,
    status_code=201,
    responses=error_responses(401, 403, 422),
    summary="Add a writing prompt (as a draft)",
)
async def staff_create_prompt(body: CreateWritingPrompt, ctx: StaffDep) -> StaffWritingPrompt:
    """A prompt starts as a draft: add the picture, then publish it."""
    prompt_id: UUID = await ctx.db.fetchval(
        """
        insert into app.writing_prompts
          (kind, title, instructions, min_words, max_words, time_limit_minutes, level, created_by)
        values ($1::app.writing_kind, $2, $3, $4, $5, $6, $7::app.level, $8)
        returning id
        """,
        body.kind,
        body.title,
        body.instructions,
        body.min_words,
        body.max_words,
        body.time_limit_minutes,
        body.level,
        ctx.principal.user_id,
    )
    await ctx.db.execute(
        "insert into app.writing_prompt_notes (prompt_id, reviewer_notes, model_answer) "
        "values ($1, $2, $3)",
        prompt_id,
        body.reviewer_notes,
        body.model_answer,
    )
    await ctx.audit(
        "writing_prompt.created",
        entity_type="writing_prompt",
        entity_id=prompt_id,
        details={"kind": body.kind},
    )
    return await _one(ctx, prompt_id)


@router.get(
    "/prompts/{prompt_id}",
    response_model=StaffWritingPrompt,
    responses=error_responses(401, 403, 404, 422),
    summary="One writing prompt with its reviewer notes",
)
async def staff_get_prompt(prompt_id: UUID, ctx: StaffDep) -> StaffWritingPrompt:
    return await _one(ctx, prompt_id)


@router.patch(
    "/prompts/{prompt_id}",
    response_model=StaffWritingPrompt,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Edit, publish or hide a writing prompt",
)
async def staff_update_prompt(
    prompt_id: UUID, body: UpdateWritingPrompt, ctx: StaffDep
) -> StaffWritingPrompt:
    """Errors: 409 `writing_prompt_needs_picture` (a PPDT is published only
    with a picture); 422 when the word range or the time limit does not fit."""
    sent = body.model_fields_set
    try:
        updated = await ctx.db.execute(
            """
            update app.writing_prompts
            set kind = coalesce($2::app.writing_kind, kind),
                title = coalesce($3, title),
                instructions = coalesce($4, instructions),
                min_words = coalesce($5, min_words),
                max_words = coalesce($6, max_words),
                time_limit_minutes = case when $7 then $8 else time_limit_minutes end,
                level = coalesce($9::app.level, level),
                is_published = coalesce($10, is_published)
            where id = $1
            """,
            prompt_id,
            body.kind,
            body.title,
            body.instructions,
            body.min_words,
            body.max_words,
            "time_limit_minutes" in sent,
            body.time_limit_minutes,
            body.level,
            body.is_published,
        )
    except asyncpg.CheckViolationError as exc:
        raise conflict(
            "writing_prompt_invalid",
            "Check the word range (smallest first, at most 1,500), and that a PPDT has "
            "no time limit.",
        ) from exc
    if updated != "UPDATE 1":
        raise not_found("Writing prompt not found.")
    if sent & {"reviewer_notes", "model_answer"}:
        await ctx.db.execute(
            """
            insert into app.writing_prompt_notes as n (prompt_id, reviewer_notes, model_answer)
            values ($1, coalesce($2, ''), coalesce($3, ''))
            on conflict (prompt_id) do update
              set reviewer_notes = coalesce($2, n.reviewer_notes),
                  model_answer = coalesce($3, n.model_answer)
            """,
            prompt_id,
            body.reviewer_notes,
            body.model_answer,
        )
    await ctx.audit(
        "writing_prompt.updated",
        entity_type="writing_prompt",
        entity_id=prompt_id,
        details={"fields": sorted(sent)},
    )
    return await _one(ctx, prompt_id)


@router.delete(
    "/prompts/{prompt_id}",
    status_code=204,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Delete a writing prompt (admins only)",
)
async def admin_delete_prompt(prompt_id: UUID, ctx: AdminDep) -> Response:
    """409 `writing_prompt_in_use` once a student has started it: unpublish it instead."""
    try:
        deleted = await ctx.db.fetchval(
            "delete from app.writing_prompts where id = $1 returning id", prompt_id
        )
    except asyncpg.ForeignKeyViolationError as exc:
        raise conflict(
            "writing_prompt_in_use",
            "Students have written for this prompt. Unpublish it instead of deleting it.",
        ) from exc
    if deleted is None:
        raise not_found("Writing prompt not found.")
    await ctx.audit("writing_prompt.deleted", entity_type="writing_prompt", entity_id=prompt_id)
    return Response(status_code=204)


@router.put(
    "/prompts/{prompt_id}/picture",
    response_model=StaffWritingPrompt,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Put an uploaded picture on a prompt, replacing the one it had",
)
async def staff_attach_picture(
    prompt_id: UUID, body: AttachWritingPicture, ctx: StaffDep
) -> StaffWritingPrompt:
    """The upload must be a completed `prompt_image` upload of the caller's."""
    await ctx.db.execute("select app.attach_prompt_image($1, $2)", body.upload_id, prompt_id)
    await ctx.audit(
        "writing_prompt.picture_attached",
        entity_type="writing_prompt",
        entity_id=prompt_id,
        details={"upload_id": str(body.upload_id)},
    )
    return await _one(ctx, prompt_id)


@router.delete(
    "/prompts/{prompt_id}/picture",
    response_model=StaffWritingPrompt,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Take the picture off a prompt",
)
async def staff_remove_picture(prompt_id: UUID, ctx: StaffDep) -> StaffWritingPrompt:
    """409 `writing_prompt_needs_picture` for a published PPDT: unpublish it first."""
    removed = await ctx.db.fetchval("select app.remove_prompt_image($1)", prompt_id)
    if removed:
        await ctx.audit(
            "writing_prompt.picture_removed", entity_type="writing_prompt", entity_id=prompt_id
        )
    return await _one(ctx, prompt_id)


@router.post(
    "/prompts/{prompt_id}/picture-link",
    response_model=StaffWritingPictureLink,
    responses=error_responses(401, 403, 404, 422),
    summary="Get a short-lived link to preview a prompt's picture",
)
async def staff_picture_link(
    prompt_id: UUID, request: Request, ctx: StaffDep
) -> StaffWritingPictureLink:
    """Opens through the same checked media route students use."""
    has_picture = await ctx.db.fetchval(
        "select image_key is not null from app.writing_prompts where id = $1", prompt_id
    )
    if not has_picture:
        raise not_found("Picture not found.")
    state = request.app.state
    grant = state.media_signer.issue(
        prompt_id,
        ctx.principal.user_id,
        ctx.principal.session_id,
        state.settings.media_token_ttl_seconds,
        purpose="writing",
    )
    return StaffWritingPictureLink(
        url=f"/api/v1/writing/media?token={state.media_signer.encode(grant)}",
        expires_at=datetime.fromtimestamp(grant.expires_at, UTC),
    )
