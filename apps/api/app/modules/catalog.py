"""Courses, lessons and media links.

Read-only in this phase. These routes exist now so that the access rules for
paid content (enrollment, device, signed links, access log) are in place and
tested before any lesson screen is built on them.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query, Request
from fastapi.responses import RedirectResponse

from app.auth.context import (
    Ctx,
    CtxDep,
    DeviceDep,
    FeatureDep,
    ensure_course_access,
    log_denied,
)
from app.core.errors import error_responses, forbidden, not_found, unavailable
from app.core.media_tokens import MediaTokenError
from app.core.schemas import ResponseModel

router = APIRouter(tags=["catalog"])

Level = Literal["basic", "intermediate", "advanced"]
AssetKind = Literal["video", "audio", "pdf", "file", "link"]


class CourseCard(ResponseModel):
    id: UUID
    slug: str
    title: str
    description: str
    icon: str | None
    module_count: int
    has_access: bool


class LessonLink(ResponseModel):
    id: UUID
    title: str
    level: Level
    duration_seconds: int | None


class ModuleOutline(ResponseModel):
    id: UUID
    slug: str
    title: str
    description: str
    icon: str | None
    lessons: list[LessonLink]


class CourseOutline(ResponseModel):
    id: UUID
    slug: str
    title: str
    description: str
    icon: str | None
    modules: list[ModuleOutline]


class AssetInfo(ResponseModel):
    """Never includes where the file is stored."""

    id: UUID
    kind: AssetKind
    title: str
    content_type: str | None
    size_bytes: int | None
    duration_seconds: int | None
    external_url: str | None


class LessonDetail(ResponseModel):
    id: UUID
    course_id: UUID
    module_id: UUID
    title: str
    level: Level
    summary: str
    body: str
    assets: list[AssetInfo]


class MediaLink(ResponseModel):
    url: str
    expires_at: datetime


@router.get(
    "/courses",
    response_model=list[CourseCard],
    responses=error_responses(401, 403),
    summary="Published courses, marked with whether I can open them",
)
async def list_courses(ctx: CtxDep) -> list[CourseCard]:
    rows = await ctx.db.fetch(
        """
        select c.id, c.slug, c.title, c.description, c.icon,
               (select count(*) from app.course_modules m
                 where m.course_id = c.id and m.is_published) as module_count,
               app.has_course_access(c.id) as has_access
        from app.courses c
        where c.is_published
        order by c.sort_order
        """
    )
    return [CourseCard(**dict(r)) for r in rows]


@router.get(
    "/courses/{course_id}",
    response_model=CourseOutline,
    responses=error_responses(401, 403, 404, 422),
    summary="A course's modules and lesson titles (enrolled students only)",
    dependencies=[FeatureDep("courses")],
)
async def get_course(course_id: UUID, request: Request, ctx: CtxDep) -> CourseOutline:
    course = await ctx.db.fetchrow(
        "select id, slug, title, description, icon from app.courses where id = $1", course_id
    )
    if course is None:
        raise not_found("Course not found.")
    await ensure_course_access(request, ctx, course_id)

    modules = await ctx.db.fetch(
        """
        select id, slug, title, description, icon
        from app.course_modules
        where course_id = $1 and (is_published or app.is_staff())
        order by sort_order
        """,
        course_id,
    )
    lessons = await ctx.db.fetch(
        """
        select l.id, l.module_id, l.title, l.level, l.duration_seconds
        from app.lessons l
        join app.course_modules m on m.id = l.module_id
        where m.course_id = $1
        order by l.level, l.sort_order
        """,
        course_id,
    )
    by_module: dict[UUID, list[LessonLink]] = {}
    for lesson in lessons:
        by_module.setdefault(lesson["module_id"], []).append(LessonLink(**dict(lesson)))
    return CourseOutline(
        **dict(course),
        modules=[ModuleOutline(**dict(m), lessons=by_module.get(m["id"], [])) for m in modules],
    )


async def _lesson_course(ctx: Ctx, lesson_id: UUID) -> UUID:
    course_id: UUID | None = await ctx.db.fetchval("select app.lesson_course_id($1)", lesson_id)
    if course_id is None:
        raise not_found("Lesson not found.")
    return course_id


@router.get(
    "/lessons/{lesson_id}",
    response_model=LessonDetail,
    responses=error_responses(401, 403, 404, 422),
    summary="One lesson with its files (enrolled students only). Every open is logged.",
    dependencies=[FeatureDep("courses"), DeviceDep],
)
async def get_lesson(lesson_id: UUID, request: Request, ctx: CtxDep) -> LessonDetail:
    course_id = await _lesson_course(ctx, lesson_id)
    await ensure_course_access(request, ctx, course_id)

    lesson = await ctx.db.fetchrow(
        "select id, module_id, title, level, summary, body from app.lessons where id = $1",
        lesson_id,
    )
    if lesson is None:  # exists but is not published for this caller
        raise not_found("Lesson not found.")
    assets = await ctx.db.fetch(
        """
        select id, kind, title, content_type, size_bytes, duration_seconds, external_url
        from app.lesson_assets
        where lesson_id = $1
        order by sort_order
        """,
        lesson_id,
    )
    await ctx.db.execute("select app.log_access('lesson', $1, $2::inet)", lesson_id, _ip(ctx))
    return LessonDetail(
        **dict(lesson), course_id=course_id, assets=[AssetInfo(**dict(a)) for a in assets]
    )


def _ip(ctx: Ctx) -> str | None:
    return ctx.ip if ctx.ip and ctx.ip != "unknown" else None


@router.post(
    "/lesson-assets/{asset_id}/link",
    response_model=MediaLink,
    responses=error_responses(401, 403, 404, 422),
    summary="Get a short-lived link to a lesson file",
    dependencies=[FeatureDep("courses"), DeviceDep],
)
async def create_media_link(asset_id: UUID, request: Request, ctx: CtxDep) -> MediaLink:
    """The link works only for this user, in this session, for a few minutes."""
    asset = await ctx.db.fetchrow(
        "select id, lesson_id, kind from app.lesson_assets where id = $1", asset_id
    )
    if asset is None or asset["kind"] == "link":
        # Row-level security hides assets of courses the caller cannot open.
        raise not_found("File not found.")
    await ensure_course_access(request, ctx, await _lesson_course(ctx, asset["lesson_id"]))

    state = request.app.state
    grant = state.media_signer.issue(
        asset_id,
        ctx.principal.user_id,
        ctx.principal.session_id,
        state.settings.media_token_ttl_seconds,
    )
    await ctx.db.execute("select app.log_access('asset', $1, $2::inet)", asset_id, _ip(ctx))
    return MediaLink(
        url=f"/api/v1/media?token={state.media_signer.encode(grant)}",
        expires_at=datetime.fromtimestamp(grant.expires_at, UTC),
    )


@router.get(
    "/media",
    status_code=307,
    response_class=RedirectResponse,
    responses=error_responses(401, 403, 404, 422, 503),
    summary="Open a file from a media link",
    dependencies=[FeatureDep("courses"), DeviceDep],
)
async def open_media(
    request: Request,
    ctx: CtxDep,
    token: Annotated[str, Query(min_length=20, max_length=600)],
) -> RedirectResponse:
    """Checks the link again, then redirects to storage with a URL that lasts about a minute."""
    state = request.app.state
    try:
        grant = state.media_signer.decode(token)
    except MediaTokenError as exc:
        log_denied(request, f"media_token:{exc}", ctx.principal.user_id)
        raise forbidden(
            "media_link_invalid", "This link has expired. Open the file again."
        ) from exc
    if grant.user_id != ctx.principal.user_id or grant.session_id != ctx.principal.session_id:
        log_denied(request, "media_token:other_session", ctx.principal.user_id)
        raise forbidden("media_link_invalid", "This link has expired. Open the file again.")

    # Access may have been removed since the link was issued, so check again.
    asset = await ctx.db.fetchrow(
        "select lesson_id, storage_key, original_name from app.lesson_assets where id = $1",
        grant.asset_id,
    )
    if asset is None or asset["storage_key"] is None:
        raise not_found("File not found.")
    await ensure_course_access(request, ctx, await _lesson_course(ctx, asset["lesson_id"]))

    if state.storage is None:
        raise unavailable("storage_not_configured", "File storage is not set up yet.")
    url = state.storage.presign_get(
        asset["storage_key"], state.settings.storage_url_ttl_seconds, asset["original_name"]
    )
    return RedirectResponse(url, status_code=307, headers={"Cache-Control": "no-store"})
