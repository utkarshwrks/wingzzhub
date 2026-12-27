"""Admin: courses, modules, lessons and assets (the content manager).

Everything here is admin only and every write is recorded in the audit log.

Files are never written by these routes. A file reaches a lesson in two
steps: it is uploaded and verified through `/uploads`, then attached here.
When a lesson, a module, a course or a single asset is deleted, the database
marks the files they owned as discarded and this module removes them from
storage in the same request, so nothing is left behind.
"""

from __future__ import annotations

import re
import secrets
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse
from pydantic import Field, field_validator

from app.auth.context import AdminDep, Ctx
from app.core.errors import (
    DATABASE_RULES,
    AppError,
    conflict,
    error_json,
    error_responses,
    not_found,
)
from app.core.schemas import RequestModel, ResponseModel
from app.integrations.storage import purge_discarded_uploads

router = APIRouter(prefix="/admin", tags=["Admin: courses, modules, lessons and assets"])

Level = Literal["basic", "intermediate", "advanced"]
AssetKind = Literal["video", "audio", "pdf", "file", "link"]

_SLUG_PATTERN = r"^[a-z0-9]+(-[a-z0-9]+)*$"
Slug = Annotated[str, Field(min_length=1, max_length=80, pattern=_SLUG_PATTERN)]
Title = Annotated[str, Field(min_length=1, max_length=120)]
LessonTitle = Annotated[str, Field(min_length=1, max_length=200)]
Description = Annotated[str, Field(max_length=2000)]
Icon = Annotated[str, Field(max_length=16)]
Corner = Literal["none", "cat", "mba"]
Seconds = Annotated[int, Field(ge=0, le=864_000)]
# Shown as a link and opened by the student's browser; never fetched by the API.
HttpsUrl = Annotated[str, Field(min_length=12, max_length=2000, pattern=r"^https://[^\s<>\"']+$")]


def slugify(title: str) -> str:
    """A URL-safe name from a title. Titles with no Latin letters get a random one."""
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:60].strip("-")
    return slug or f"item-{secrets.token_hex(4)}"


# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------


class _Blankable(RequestModel):
    @field_validator("icon", mode="after", check_fields=False)
    @classmethod
    def _blank_icon(cls, value: str | None) -> str | None:
        return value or None


class CourseIn(_Blankable):
    title: Title
    # Left out: made from the title.
    slug: Slug | None = None
    description: Description = ""
    icon: Icon | None = None
    is_published: bool = False
    # Which preparation corner lists this course.
    corner: Corner = "none"


class CoursePatch(_Blankable):
    title: Title | None = None
    slug: Slug | None = None
    description: Description | None = None
    icon: Icon | None = None
    is_published: bool | None = None
    corner: Corner | None = None


class ModuleIn(_Blankable):
    title: Title
    # Left out: made from the title.
    slug: Slug | None = None
    description: Description = ""
    icon: Icon | None = None
    is_published: bool = False


class ModulePatch(_Blankable):
    title: Title | None = None
    slug: Slug | None = None
    description: Description | None = None
    icon: Icon | None = None
    is_published: bool | None = None


class LessonIn(RequestModel):
    title: LessonTitle
    level: Level = "basic"
    summary: str = Field(default="", max_length=1000)
    # The lesson's notes. Plain text with light markup; never rendered as raw HTML.
    body: str = Field(default="", max_length=100_000)
    duration_seconds: Seconds | None = None
    is_published: bool = False


class LessonPatch(RequestModel):
    title: LessonTitle | None = None
    level: Level | None = None
    summary: str | None = Field(default=None, max_length=1000)
    body: str | None = Field(default=None, max_length=100_000)
    duration_seconds: Seconds | None = None
    is_published: bool | None = None


class Reorder(RequestModel):
    # The complete wanted order of the parent's children.
    ids: list[UUID] = Field(min_length=1, max_length=1000)


class LinkAssetIn(RequestModel):
    title: LessonTitle
    url: HttpsUrl


class AttachUpload(RequestModel):
    upload_id: UUID
    title: LessonTitle
    duration_seconds: Seconds | None = None


class AssetPatch(RequestModel):
    title: LessonTitle | None = None
    duration_seconds: Seconds | None = None
    # Link assets only.
    url: HttpsUrl | None = None


class Reordered(ResponseModel):
    count: int


class AdminAsset(ResponseModel):
    """Never includes where the file is stored."""

    id: UUID
    lesson_id: UUID
    kind: AssetKind
    title: str
    filename: str | None
    content_type: str | None
    size_bytes: int | None
    duration_seconds: int | None
    external_url: str | None
    sort_order: int


class AdminLesson(ResponseModel):
    id: UUID
    module_id: UUID
    title: str
    level: Level
    summary: str
    duration_seconds: int | None
    sort_order: int
    is_published: bool
    updated_at: datetime
    assets: list[AdminAsset]


class AdminLessonDetail(AdminLesson):
    course_id: UUID
    body: str


class AdminModule(ResponseModel):
    id: UUID
    course_id: UUID
    slug: str
    title: str
    description: str
    icon: str | None
    sort_order: int
    is_published: bool
    updated_at: datetime


class AdminModuleNode(AdminModule):
    lessons: list[AdminLesson]


class AdminCourse(ResponseModel):
    id: UUID
    slug: str
    title: str
    description: str
    icon: str | None
    sort_order: int
    is_published: bool
    corner: Corner
    updated_at: datetime


class AdminCourseCard(AdminCourse):
    module_count: int
    lesson_count: int
    published_lesson_count: int


class AdminCourseTree(AdminCourse):
    modules: list[AdminModuleNode]


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

_COURSE_SQL = """
    select id, slug, title, description, icon, sort_order, is_published, corner, updated_at
    from app.courses
"""
_MODULE_SQL = """
    select id, course_id, slug, title, description, icon, sort_order, is_published, updated_at
    from app.course_modules
"""
_ASSET_SQL = """
    select id, lesson_id, kind, title, original_name as filename, content_type, size_bytes,
           duration_seconds, external_url, sort_order
    from app.lesson_assets
"""


def _slug_taken() -> AppError:
    return conflict("slug_taken", "That short name is already in use. Choose another.")


async def _purge(request: Request, ctx: Ctx) -> int:
    """Remove from storage the files of whatever was just deleted."""
    return await purge_discarded_uploads(ctx.db, request.app.state.storage)


async def _course(ctx: Ctx, course_id: UUID) -> AdminCourse:
    row = await ctx.db.fetchrow(_COURSE_SQL + " where id = $1", course_id)
    if row is None:
        raise not_found("Course not found.")
    return AdminCourse(**dict(row))


async def _module(ctx: Ctx, module_id: UUID) -> AdminModule:
    row = await ctx.db.fetchrow(_MODULE_SQL + " where id = $1", module_id)
    if row is None:
        raise not_found("Module not found.")
    return AdminModule(**dict(row))


async def _assets_of(ctx: Ctx, lesson_ids: list[UUID]) -> dict[UUID, list[AdminAsset]]:
    rows = await ctx.db.fetch(
        _ASSET_SQL + " where lesson_id = any ($1::uuid[]) order by sort_order, created_at",
        lesson_ids,
    )
    grouped: dict[UUID, list[AdminAsset]] = {}
    for row in rows:
        grouped.setdefault(row["lesson_id"], []).append(AdminAsset(**dict(row)))
    return grouped


async def _asset(ctx: Ctx, asset_id: UUID) -> AdminAsset:
    row = await ctx.db.fetchrow(_ASSET_SQL + " where id = $1", asset_id)
    if row is None:
        raise not_found("File not found.")
    return AdminAsset(**dict(row))


async def _lesson_detail(ctx: Ctx, lesson_id: UUID) -> AdminLessonDetail:
    row = await ctx.db.fetchrow(
        """
        select l.id, l.module_id, l.title, l.level, l.summary, l.body, l.duration_seconds,
               l.sort_order, l.is_published, l.updated_at, m.course_id
        from app.lessons l
        join app.course_modules m on m.id = l.module_id
        where l.id = $1
        """,
        lesson_id,
    )
    if row is None:
        raise not_found("Lesson not found.")
    assets = await _assets_of(ctx, [lesson_id])
    return AdminLessonDetail(**dict(row), assets=assets.get(lesson_id, []))


def _changed(body: RequestModel) -> list[str]:
    return sorted(body.model_fields_set)


# ---------------------------------------------------------------------------
# Courses
# ---------------------------------------------------------------------------


@router.get(
    "/courses",
    response_model=list[AdminCourseCard],
    responses=error_responses(401, 403),
    summary="Every course, drafts included",
)
async def admin_list_courses(ctx: AdminDep) -> list[AdminCourseCard]:
    rows = await ctx.db.fetch(
        """
        select c.id, c.slug, c.title, c.description, c.icon, c.sort_order, c.is_published,
               c.corner, c.updated_at,
               (select count(*) from app.course_modules m where m.course_id = c.id)
                 as module_count,
               (select count(*) from app.lessons l
                  join app.course_modules m on m.id = l.module_id
                 where m.course_id = c.id) as lesson_count,
               (select count(*) from app.lessons l
                  join app.course_modules m on m.id = l.module_id
                 where m.course_id = c.id and l.is_published and m.is_published)
                 as published_lesson_count
        from app.courses c
        order by c.sort_order, c.title
        """
    )
    return [AdminCourseCard(**dict(r)) for r in rows]


@router.post(
    "/courses",
    response_model=AdminCourse,
    status_code=201,
    responses=error_responses(401, 403, 409, 422),
    summary="Create a course (a draft unless published)",
)
async def create_course(body: CourseIn, ctx: AdminDep) -> AdminCourse:
    try:
        course_id: UUID = await ctx.db.fetchval(
            """
            insert into app.courses
              (slug, title, description, icon, is_published, corner, sort_order)
            values ($1, $2, $3, $4, $5, $6::app.course_corner,
                    coalesce((select max(sort_order) from app.courses), 0) + 10)
            returning id
            """,
            body.slug or slugify(body.title),
            body.title,
            body.description,
            body.icon,
            body.is_published,
            body.corner,
        )
    except asyncpg.UniqueViolationError as exc:
        raise _slug_taken() from exc
    await ctx.audit(
        "course.created",
        entity_type="course",
        entity_id=course_id,
        details={"is_published": body.is_published},
    )
    return await _course(ctx, course_id)


@router.post(
    "/courses/reorder",
    response_model=Reordered,
    responses=error_responses(401, 403, 422),
    summary="Set the order of courses",
)
async def reorder_courses(body: Reorder, ctx: AdminDep) -> Reordered:
    count: int = await ctx.db.fetchval("select app.reorder_courses($1::uuid[])", body.ids)
    await ctx.audit("course.reordered", entity_type="course", details={"count": count})
    return Reordered(count=count)


@router.get(
    "/courses/{course_id}",
    response_model=AdminCourseTree,
    responses=error_responses(401, 403, 404, 422),
    summary="A course with all its modules, lessons and files, for the editor",
)
async def get_course_tree(course_id: UUID, ctx: AdminDep) -> AdminCourseTree:
    """Lessons of every level, drafts included. Lesson notes are in the lesson itself."""
    course = await _course(ctx, course_id)
    modules = await ctx.db.fetch(
        _MODULE_SQL + " where course_id = $1 order by sort_order, title", course_id
    )
    lessons = await ctx.db.fetch(
        """
        select l.id, l.module_id, l.title, l.level, l.summary, l.duration_seconds, l.sort_order,
               l.is_published, l.updated_at
        from app.lessons l
        join app.course_modules m on m.id = l.module_id
        where m.course_id = $1
        order by l.level, l.sort_order, l.created_at
        """,
        course_id,
    )
    assets = await _assets_of(ctx, [lesson["id"] for lesson in lessons])
    by_module: dict[UUID, list[AdminLesson]] = {}
    for lesson in lessons:
        by_module.setdefault(lesson["module_id"], []).append(
            AdminLesson(**dict(lesson), assets=assets.get(lesson["id"], []))
        )
    return AdminCourseTree(
        **course.model_dump(),
        modules=[AdminModuleNode(**dict(m), lessons=by_module.get(m["id"], [])) for m in modules],
    )


@router.patch(
    "/courses/{course_id}",
    response_model=AdminCourse,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Edit a course, or publish / unpublish it",
)
async def update_course(course_id: UUID, body: CoursePatch, ctx: AdminDep) -> AdminCourse:
    try:
        published = await ctx.db.fetchval(
            """
            update app.courses set
              title = coalesce($2, title),
              slug = coalesce($3, slug),
              description = coalesce($4, description),
              icon = case when $5::boolean then $6::text else icon end,
              is_published = coalesce($7, is_published),
              corner = coalesce($8::app.course_corner, corner)
            where id = $1
            returning is_published
            """,
            course_id,
            body.title,
            body.slug,
            body.description,
            "icon" in body.model_fields_set,
            body.icon,
            body.is_published,
            body.corner,
        )
    except asyncpg.UniqueViolationError as exc:
        raise _slug_taken() from exc
    if published is None:
        raise not_found("Course not found.")
    await ctx.audit(
        "course.updated",
        entity_type="course",
        entity_id=course_id,
        details={"fields": _changed(body), "is_published": published},
    )
    return await _course(ctx, course_id)


@router.delete(
    "/courses/{course_id}",
    status_code=204,
    response_class=Response,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Delete a course with everything in it",
)
async def delete_course(course_id: UUID, request: Request, ctx: AdminDep) -> Response:
    """Refused (409) while students are enrolled or quizzes belong to it."""
    try:
        deleted = await ctx.db.fetchval(
            "delete from app.courses where id = $1 returning id", course_id
        )
    except asyncpg.ForeignKeyViolationError as exc:
        raise conflict(
            "course_in_use",
            "This course has enrolments or other records. Unpublish it instead of deleting it.",
        ) from exc
    if deleted is None:
        raise not_found("Course not found.")
    await ctx.audit("course.deleted", entity_type="course", entity_id=course_id)
    await _purge(request, ctx)
    return Response(status_code=204)


# ---------------------------------------------------------------------------
# Modules
# ---------------------------------------------------------------------------


@router.post(
    "/courses/{course_id}/modules",
    response_model=AdminModule,
    status_code=201,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Add a module to a course",
)
async def create_module(course_id: UUID, body: ModuleIn, ctx: AdminDep) -> AdminModule:
    if not await ctx.db.fetchval("select true from app.courses where id = $1", course_id):
        raise not_found("Course not found.")
    try:
        module_id: UUID = await ctx.db.fetchval(
            """
            insert into app.course_modules
              (course_id, slug, title, description, icon, is_published, sort_order)
            values ($1, $2, $3, $4, $5, $6,
                    coalesce((select max(sort_order) from app.course_modules
                              where course_id = $1), 0) + 10)
            returning id
            """,
            course_id,
            body.slug or slugify(body.title),
            body.title,
            body.description,
            body.icon,
            body.is_published,
        )
    except asyncpg.UniqueViolationError as exc:
        raise _slug_taken() from exc
    await ctx.audit(
        "module.created",
        entity_type="module",
        entity_id=module_id,
        details={"course_id": str(course_id), "is_published": body.is_published},
    )
    return await _module(ctx, module_id)


@router.post(
    "/courses/{course_id}/modules/reorder",
    response_model=Reordered,
    responses=error_responses(401, 403, 422),
    summary="Set the order of a course's modules",
)
async def reorder_modules(course_id: UUID, body: Reorder, ctx: AdminDep) -> Reordered:
    count: int = await ctx.db.fetchval(
        "select app.reorder_modules($1, $2::uuid[])", course_id, body.ids
    )
    await ctx.audit(
        "module.reordered", entity_type="course", entity_id=course_id, details={"count": count}
    )
    return Reordered(count=count)


@router.patch(
    "/modules/{module_id}",
    response_model=AdminModule,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Edit a module, or publish / unpublish it",
)
async def update_module(module_id: UUID, body: ModulePatch, ctx: AdminDep) -> AdminModule:
    try:
        published = await ctx.db.fetchval(
            """
            update app.course_modules set
              title = coalesce($2, title),
              slug = coalesce($3, slug),
              description = coalesce($4, description),
              icon = case when $5::boolean then $6::text else icon end,
              is_published = coalesce($7, is_published)
            where id = $1
            returning is_published
            """,
            module_id,
            body.title,
            body.slug,
            body.description,
            "icon" in body.model_fields_set,
            body.icon,
            body.is_published,
        )
    except asyncpg.UniqueViolationError as exc:
        raise _slug_taken() from exc
    if published is None:
        raise not_found("Module not found.")
    await ctx.audit(
        "module.updated",
        entity_type="module",
        entity_id=module_id,
        details={"fields": _changed(body), "is_published": published},
    )
    return await _module(ctx, module_id)


@router.delete(
    "/modules/{module_id}",
    status_code=204,
    response_class=Response,
    responses=error_responses(401, 403, 404, 422),
    summary="Delete a module with its lessons and their files",
)
async def delete_module(module_id: UUID, request: Request, ctx: AdminDep) -> Response:
    deleted = await ctx.db.fetchval(
        "delete from app.course_modules where id = $1 returning id", module_id
    )
    if deleted is None:
        raise not_found("Module not found.")
    await ctx.audit("module.deleted", entity_type="module", entity_id=module_id)
    await _purge(request, ctx)
    return Response(status_code=204)


# ---------------------------------------------------------------------------
# Lessons
# ---------------------------------------------------------------------------


@router.post(
    "/modules/{module_id}/lessons",
    response_model=AdminLessonDetail,
    status_code=201,
    responses=error_responses(401, 403, 404, 422),
    summary="Add a lesson to a module",
)
async def create_lesson(module_id: UUID, body: LessonIn, ctx: AdminDep) -> AdminLessonDetail:
    if not await ctx.db.fetchval("select true from app.course_modules where id = $1", module_id):
        raise not_found("Module not found.")
    lesson_id: UUID = await ctx.db.fetchval(
        """
        insert into app.lessons
          (module_id, level, title, summary, body, duration_seconds, is_published, created_by,
           sort_order)
        values ($1, $2::app.level, $3, $4, $5, $6, $7, $8,
                coalesce((select max(sort_order) from app.lessons
                          where module_id = $1 and level = $2::app.level), 0) + 10)
        returning id
        """,
        module_id,
        body.level,
        body.title,
        body.summary,
        body.body,
        body.duration_seconds,
        body.is_published,
        ctx.principal.user_id,
    )
    await ctx.audit(
        "lesson.created",
        entity_type="lesson",
        entity_id=lesson_id,
        details={
            "module_id": str(module_id),
            "level": body.level,
            "is_published": body.is_published,
        },
    )
    return await _lesson_detail(ctx, lesson_id)


@router.post(
    "/modules/{module_id}/lessons/reorder",
    response_model=Reordered,
    responses=error_responses(401, 403, 422),
    summary="Set the order of a module's lessons (normally the lessons of one level)",
)
async def reorder_lessons(module_id: UUID, body: Reorder, ctx: AdminDep) -> Reordered:
    count: int = await ctx.db.fetchval(
        "select app.reorder_lessons($1, $2::uuid[])", module_id, body.ids
    )
    await ctx.audit(
        "lesson.reordered", entity_type="module", entity_id=module_id, details={"count": count}
    )
    return Reordered(count=count)


@router.get(
    "/lessons/{lesson_id}",
    response_model=AdminLessonDetail,
    responses=error_responses(401, 403, 404, 422),
    summary="A lesson with its notes and files, for the editor",
)
async def admin_get_lesson(lesson_id: UUID, ctx: AdminDep) -> AdminLessonDetail:
    return await _lesson_detail(ctx, lesson_id)


@router.patch(
    "/lessons/{lesson_id}",
    response_model=AdminLessonDetail,
    responses=error_responses(401, 403, 404, 422),
    summary="Edit a lesson, or publish / unpublish it",
)
async def update_lesson(lesson_id: UUID, body: LessonPatch, ctx: AdminDep) -> AdminLessonDetail:
    updated = await ctx.db.fetchrow(
        """
        update app.lessons set
          title = coalesce($2, title),
          level = coalesce($3::app.level, level),
          summary = coalesce($4, summary),
          body = coalesce($5, body),
          duration_seconds = case when $6::boolean then $7::integer else duration_seconds end,
          is_published = coalesce($8, is_published)
        where id = $1
        returning is_published
        """,
        lesson_id,
        body.title,
        body.level,
        body.summary,
        body.body,
        "duration_seconds" in body.model_fields_set,
        body.duration_seconds,
        body.is_published,
    )
    if updated is None:
        raise not_found("Lesson not found.")
    await ctx.audit(
        "lesson.updated",
        entity_type="lesson",
        entity_id=lesson_id,
        details={"fields": _changed(body), "is_published": updated["is_published"]},
    )
    return await _lesson_detail(ctx, lesson_id)


@router.delete(
    "/lessons/{lesson_id}",
    status_code=204,
    response_class=Response,
    responses=error_responses(401, 403, 404, 422),
    summary="Delete a lesson and its files",
)
async def delete_lesson(lesson_id: UUID, request: Request, ctx: AdminDep) -> Response:
    deleted = await ctx.db.fetchval("delete from app.lessons where id = $1 returning id", lesson_id)
    if deleted is None:
        raise not_found("Lesson not found.")
    await ctx.audit("lesson.deleted", entity_type="lesson", entity_id=lesson_id)
    await _purge(request, ctx)
    return Response(status_code=204)


# ---------------------------------------------------------------------------
# Assets
# ---------------------------------------------------------------------------


async def _require_lesson(ctx: Ctx, lesson_id: UUID) -> None:
    if not await ctx.db.fetchval("select true from app.lessons where id = $1", lesson_id):
        raise not_found("Lesson not found.")


@router.post(
    "/lessons/{lesson_id}/assets/link",
    response_model=AdminAsset,
    status_code=201,
    responses=error_responses(401, 403, 404, 422),
    summary="Add a link (https only) to a lesson",
)
async def add_link_asset(lesson_id: UUID, body: LinkAssetIn, ctx: AdminDep) -> AdminAsset:
    await _require_lesson(ctx, lesson_id)
    asset_id: UUID = await ctx.db.fetchval(
        """
        insert into app.lesson_assets (lesson_id, kind, title, external_url, sort_order)
        values ($1, 'link', $2, $3,
                coalesce((select max(sort_order) from app.lesson_assets
                          where lesson_id = $1), 0) + 10)
        returning id
        """,
        lesson_id,
        body.title,
        body.url,
    )
    await ctx.audit(
        "asset.created",
        entity_type="lesson_asset",
        entity_id=asset_id,
        details={"lesson_id": str(lesson_id), "kind": "link"},
    )
    return await _asset(ctx, asset_id)


# Database refusals of an attach that are safe to answer after cleaning up.
_ATTACH_ERRORS: dict[str, tuple[int, str, str]] = {
    **DATABASE_RULES,
    "P0002": (404, "not_found", "Not found."),
    "22023": (422, "invalid_request", "The file could not be added to the lesson."),
}


@router.post(
    "/lessons/{lesson_id}/assets/upload",
    response_model=AdminAsset,
    status_code=201,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Add an uploaded file to a lesson",
)
async def attach_upload_asset(
    lesson_id: UUID, body: AttachUpload, request: Request, ctx: AdminDep
) -> AdminAsset | JSONResponse:
    """The upload must have been completed (verified) and started for this lesson.

    If the file cannot be saved to the lesson, it is removed from storage
    before the error is returned: a failed save leaves nothing behind.
    """
    upload = await ctx.db.fetchrow(
        "select lesson_id, status from app.uploads where id = $1 and purpose = 'lesson_asset'",
        body.upload_id,
    )
    if upload is None:
        raise not_found("Upload not found.")
    if upload["status"] != "completed" or (
        upload["lesson_id"] is not None and upload["lesson_id"] != lesson_id
    ):
        raise conflict("upload_state", "This upload cannot be used. Please upload the file again.")

    failure: tuple[int, str, str] | None = None
    asset_id: UUID | None = None
    try:
        # A savepoint: if the database refuses, the request carries on to clean up.
        async with ctx.db.transaction():
            asset_id = await ctx.db.fetchval(
                "select app.attach_lesson_upload($1, $2, $3)",
                body.upload_id,
                body.title,
                body.duration_seconds,
            )
    except asyncpg.PostgresError as exc:
        failure = _ATTACH_ERRORS.get(getattr(exc, "sqlstate", None) or "")
        if failure is None:
            raise

    if failure is not None or asset_id is None:
        await ctx.db.execute("select app.discard_upload($1, 'attach_failed')", body.upload_id)
        await purge_discarded_uploads(ctx.db, request.app.state.storage, only=body.upload_id)
        await ctx.audit(
            "asset.attach_failed",
            entity_type="upload",
            entity_id=body.upload_id,
            details={"lesson_id": str(lesson_id)},
        )
        status, code, message = failure or _ATTACH_ERRORS["P0002"]
        # Returned, not raised, so the clean-up above is committed.
        return error_json(status, code, message, ctx.request_id)

    await ctx.audit(
        "asset.created",
        entity_type="lesson_asset",
        entity_id=asset_id,
        details={"lesson_id": str(lesson_id), "upload_id": str(body.upload_id)},
    )
    return await _asset(ctx, asset_id)


@router.post(
    "/lessons/{lesson_id}/assets/reorder",
    response_model=Reordered,
    responses=error_responses(401, 403, 422),
    summary="Set the order of a lesson's files and links",
)
async def reorder_assets(lesson_id: UUID, body: Reorder, ctx: AdminDep) -> Reordered:
    count: int = await ctx.db.fetchval(
        "select app.reorder_assets($1, $2::uuid[])", lesson_id, body.ids
    )
    await ctx.audit(
        "asset.reordered", entity_type="lesson", entity_id=lesson_id, details={"count": count}
    )
    return Reordered(count=count)


@router.patch(
    "/lesson-assets/{asset_id}",
    response_model=AdminAsset,
    responses=error_responses(401, 403, 404, 422),
    summary="Rename a file or link, set its duration, or change a link's address",
)
async def update_asset(asset_id: UUID, body: AssetPatch, ctx: AdminDep) -> AdminAsset:
    current = await _asset(ctx, asset_id)
    if body.url is not None and current.kind != "link":
        raise AppError(422, "invalid_request", "Only a link has an address to change.")
    await ctx.db.execute(
        """
        update app.lesson_assets set
          title = coalesce($2, title),
          duration_seconds = case when $3::boolean then $4::integer else duration_seconds end,
          external_url = coalesce($5, external_url)
        where id = $1
        """,
        asset_id,
        body.title,
        "duration_seconds" in body.model_fields_set,
        body.duration_seconds,
        body.url,
    )
    await ctx.audit(
        "asset.updated",
        entity_type="lesson_asset",
        entity_id=asset_id,
        details={"fields": _changed(body)},
    )
    return await _asset(ctx, asset_id)


@router.delete(
    "/lesson-assets/{asset_id}",
    status_code=204,
    response_class=Response,
    responses=error_responses(401, 403, 404, 422),
    summary="Remove a file or link from a lesson (the file is deleted from storage)",
)
async def delete_asset(asset_id: UUID, request: Request, ctx: AdminDep) -> Response:
    deleted = await ctx.db.fetchval(
        "delete from app.lesson_assets where id = $1 returning id", asset_id
    )
    if deleted is None:
        raise not_found("File not found.")
    await ctx.audit("asset.deleted", entity_type="lesson_asset", entity_id=asset_id)
    await _purge(request, ctx)
    return Response(status_code=204)
