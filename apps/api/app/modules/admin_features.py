"""Admin: who can use each feature."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Path
from pydantic import Field, model_validator

from app.auth.context import AdminDep, Ctx
from app.core.errors import bad_request, error_responses, not_found
from app.core.schemas import RequestModel, ResponseModel
from app.modules.me import FeatureMode

router = APIRouter(prefix="/admin/features", tags=["admin: features"])

FeatureKey = Path(pattern=r"^[a-z][a-z0-9_]{1,40}$")


class FeatureSetting(ResponseModel):
    key: str
    title: str
    mode: FeatureMode
    course_ids: list[UUID]
    updated_at: datetime


class UpdateFeature(RequestModel):
    mode: FeatureMode
    course_ids: list[UUID] = Field(default_factory=list, max_length=50)

    @model_validator(mode="after")
    def _courses_match_mode(self) -> UpdateFeature:
        if self.mode == "courses" and not self.course_ids:
            raise ValueError("choose at least one course for the 'specific courses' setting")
        if self.mode != "courses" and self.course_ids:
            raise ValueError("courses can only be listed with the 'specific courses' setting")
        return self


_SELECT = """
    select f.feature_key as key, f.title, f.mode, f.updated_at,
           coalesce(array_agg(fc.course_id) filter (where fc.course_id is not null), '{}')
             as course_ids
    from app.feature_access f
    left join app.feature_access_courses fc on fc.feature_key = f.feature_key
"""


async def _one(ctx: Ctx, key: str) -> FeatureSetting:
    row = await ctx.db.fetchrow(_SELECT + " where f.feature_key = $1 group by f.feature_key", key)
    if row is None:
        raise not_found("Feature not found.")
    return FeatureSetting(**dict(row))


@router.get(
    "",
    response_model=list[FeatureSetting],
    responses=error_responses(401, 403),
    summary="All features and their access setting",
)
async def list_features(ctx: AdminDep) -> list[FeatureSetting]:
    rows = await ctx.db.fetch(_SELECT + " group by f.feature_key order by f.sort_order")
    return [FeatureSetting(**dict(r)) for r in rows]


@router.put(
    "/{feature_key}",
    response_model=FeatureSetting,
    responses=error_responses(400, 401, 403, 404, 422),
    summary="Change who can use a feature",
)
async def update_feature(
    body: UpdateFeature, ctx: AdminDep, feature_key: str = FeatureKey
) -> FeatureSetting:
    updated = await ctx.db.execute(
        "update app.feature_access set mode = $2::app.feature_mode, updated_by = $3 "
        "where feature_key = $1",
        feature_key,
        body.mode,
        ctx.principal.user_id,
    )
    if updated != "UPDATE 1":
        raise not_found("Feature not found.")
    await ctx.db.execute(
        "delete from app.feature_access_courses where feature_key = $1", feature_key
    )
    if body.course_ids:
        try:
            await ctx.db.executemany(
                "insert into app.feature_access_courses (feature_key, course_id) values ($1, $2)",
                [(feature_key, course_id) for course_id in set(body.course_ids)],
            )
        except asyncpg.ForeignKeyViolationError as exc:
            raise bad_request(
                "unknown_course", "One of the selected courses does not exist."
            ) from exc
    await ctx.audit(
        "feature.updated",
        details={"feature": feature_key, "mode": body.mode, "courses": len(body.course_ids)},
    )
    return await _one(ctx, feature_key)
