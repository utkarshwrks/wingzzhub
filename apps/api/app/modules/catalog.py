"""Courses, lessons, media links and progress: the student side of content.

Every route that shows paid content checks the feature, the enrolment and the
device, and logs the open. Files are never linked directly: the browser gets
a short-lived link to this API, which checks access again and only then
redirects to storage (docs/DECISIONS.md, decision 27).
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query, Request
from fastapi.responses import RedirectResponse
from pydantic import Field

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
from app.core.schemas import RequestModel, ResponseModel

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
    # My progress. Null when I am not enrolled in the course.
    total_lessons: int | None
    completed_lessons: int | None
    progress_percent: int | None


class Progress(ResponseModel):
    total_lessons: int
    completed_lessons: int
    # Rounded down, so 100 means every lesson is completed.
    percent: int


class LevelProgress(ResponseModel):
    level: Level
    total_lessons: int
    completed_lessons: int


class LessonLink(ResponseModel):
    id: UUID
    title: str
    level: Level
    summary: str
    duration_seconds: int | None
    started: bool
    completed: bool


class ModuleOutline(ResponseModel):
    id: UUID
    slug: str
    title: str
    description: str
    icon: str | None
    # Published lessons per level, whatever level filter was asked for.
    levels: list[LevelProgress]
    lessons: list[LessonLink]


class CourseOutline(ResponseModel):
    id: UUID
    slug: str
    title: str
    description: str
    icon: str | None
    progress: Progress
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
    # Where I stopped (video and audio). Null if never played.
    position_seconds: int | None


class LessonDetail(ResponseModel):
    id: UUID
    course_id: UUID
    module_id: UUID
    title: str
    level: Level
    summary: str
    body: str
    duration_seconds: int | None
    started: bool
    completed: bool
    assets: list[AssetInfo]


class MediaLink(ResponseModel):
    url: str
    expires_at: datetime


class SavePosition(RequestModel):
    position_seconds: int = Field(ge=0, le=864_000)


class SavedPosition(ResponseModel):
    asset_id: UUID
    position_seconds: int


class RecordProgress(RequestModel):
    # False marks the lesson started; true marks it completed. Completed is never undone.
    completed: bool = False


class LessonProgress(ResponseModel):
    lesson_id: UUID
    status: Literal["started", "completed"]
    course_id: UUID
    course: Progress


def _progress(total: int, done: int) -> Progress:
    return Progress(
        total_lessons=total,
        completed_lessons=done,
        percent=0 if total == 0 else done * 100 // total,
    )


async def _course_progress(ctx: Ctx, course_id: UUID) -> Progress:
    row = await ctx.db.fetchrow(
        """
        select coalesce(sum(total_lessons), 0)::integer as total,
               coalesce(sum(completed_lessons), 0)::integer as done
        from app.module_progress($1)
        """,
        course_id,
    )
    assert row is not None
    return _progress(row["total"], row["done"])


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
               app.has_course_access(c.id) as has_access,
               cp.total_lessons, cp.completed_lessons, cp.percent as progress_percent
        from app.courses c
        left join app.course_progress() cp on cp.course_id = c.id
        where c.is_published
        order by c.sort_order
        """
    )
    return [CourseCard(**dict(r)) for r in rows]


@router.get(
    "/courses/{course_id}",
    response_model=CourseOutline,
    responses=error_responses(401, 403, 404, 422),
    summary="A course's modules and lessons, with my progress (enrolled students only)",
    dependencies=[FeatureDep("courses")],
)
async def get_course(
    course_id: UUID,
    request: Request,
    ctx: CtxDep,
    level: Annotated[Level | None, Query(description="Only lessons of this level")] = None,
) -> CourseOutline:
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
        select l.id, l.module_id, l.title, l.level, l.summary, l.duration_seconds,
               lp.user_id is not null as started,
               coalesce(lp.status = 'completed', false) as completed
        from app.lessons l
        join app.course_modules m on m.id = l.module_id
        left join app.lesson_progress lp
          on lp.lesson_id = l.id and lp.user_id = app.current_user_id()
        where m.course_id = $1 and ($2::app.level is null or l.level = $2::app.level)
        order by l.level, l.sort_order, l.created_at
        """,
        course_id,
        level,
    )
    counts = await ctx.db.fetch(
        "select module_id, level, total_lessons, completed_lessons from app.module_progress($1)",
        course_id,
    )
    by_module: dict[UUID, list[LessonLink]] = {}
    for lesson in lessons:
        by_module.setdefault(lesson["module_id"], []).append(LessonLink(**dict(lesson)))
    levels: dict[UUID, list[LevelProgress]] = {}
    for count in counts:
        levels.setdefault(count["module_id"], []).append(
            LevelProgress(
                level=count["level"],
                total_lessons=count["total_lessons"],
                completed_lessons=count["completed_lessons"],
            )
        )
    return CourseOutline(
        **dict(course),
        progress=_progress(
            sum(c["total_lessons"] for c in counts), sum(c["completed_lessons"] for c in counts)
        ),
        modules=[
            ModuleOutline(
                **dict(m), levels=levels.get(m["id"], []), lessons=by_module.get(m["id"], [])
            )
            for m in modules
        ],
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
        """
        select l.id, l.module_id, l.title, l.level, l.summary, l.body, l.duration_seconds,
               lp.user_id is not null as started,
               coalesce(lp.status = 'completed', false) as completed
        from app.lessons l
        left join app.lesson_progress lp
          on lp.lesson_id = l.id and lp.user_id = app.current_user_id()
        where l.id = $1
        """,
        lesson_id,
    )
    if lesson is None:  # exists but is not published for this caller
        raise not_found("Lesson not found.")
    assets = await ctx.db.fetch(
        """
        select a.id, a.kind, a.title, a.content_type, a.size_bytes, a.duration_seconds,
               a.external_url, ap.position_seconds
        from app.lesson_assets a
        left join app.asset_progress ap
          on ap.asset_id = a.id and ap.user_id = app.current_user_id()
        where a.lesson_id = $1
        order by a.sort_order, a.created_at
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
        purpose="lesson",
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
    """Checks the link again, then redirects to storage with a URL that lasts about a minute.

    Seeking works: a player's range request (the `Range` header) follows the
    redirect, and storage answers it with just those bytes.
    """
    state = request.app.state
    try:
        grant = state.media_signer.decode(token, purpose="lesson")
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
        "select lesson_id, storage_key, original_name, content_type "
        "from app.lesson_assets where id = $1",
        grant.asset_id,
    )
    if asset is None or asset["storage_key"] is None:
        raise not_found("File not found.")
    await ensure_course_access(request, ctx, await _lesson_course(ctx, asset["lesson_id"]))

    if state.storage is None:
        raise unavailable("storage_not_configured", "File storage is not set up yet.")
    url = state.storage.presign_get(
        asset["storage_key"],
        state.settings.storage_url_ttl_seconds,
        asset["original_name"],
        asset["content_type"],
    )
    return RedirectResponse(url, status_code=307, headers={"Cache-Control": "no-store"})


@router.put(
    "/lesson-assets/{asset_id}/position",
    response_model=SavedPosition,
    responses=error_responses(401, 403, 404, 422),
    summary="Remember where I stopped in a video or audio file",
    dependencies=[FeatureDep("courses"), DeviceDep],
)
async def save_position(
    asset_id: UUID, body: SavePosition, request: Request, ctx: CtxDep
) -> SavedPosition:
    """Also marks the lesson as started."""
    # Row-level security hides assets of lessons the caller cannot open.
    lesson_id = await ctx.db.fetchval(
        "select lesson_id from app.lesson_assets where id = $1", asset_id
    )
    if lesson_id is None:
        raise not_found("File not found.")
    await ensure_course_access(request, ctx, await _lesson_course(ctx, lesson_id))
    await ctx.db.execute("select app.save_asset_position($1, $2)", asset_id, body.position_seconds)
    return SavedPosition(asset_id=asset_id, position_seconds=body.position_seconds)


@router.post(
    "/lessons/{lesson_id}/progress",
    response_model=LessonProgress,
    responses=error_responses(401, 403, 404, 422),
    summary="Mark a lesson started or completed",
    dependencies=[FeatureDep("courses"), DeviceDep],
)
async def record_progress(
    lesson_id: UUID, body: RecordProgress, request: Request, ctx: CtxDep
) -> LessonProgress:
    """Returns the course's completion so the screen can update without another call."""
    course_id = await _lesson_course(ctx, lesson_id)
    await ensure_course_access(request, ctx, course_id)
    if not await ctx.db.fetchval("select true from app.lessons where id = $1", lesson_id):
        raise not_found("Lesson not found.")  # a draft, for this caller
    status = await ctx.db.fetchval(
        "select app.record_lesson_progress($1, $2)", lesson_id, body.completed
    )
    return LessonProgress(
        lesson_id=lesson_id,
        status=status,
        course_id=course_id,
        course=await _course_progress(ctx, course_id),
    )
