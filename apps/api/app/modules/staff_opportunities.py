"""The academy's own openings: internships and jobs that staff post by hand.

The outside source lists remote roles only, so this is how local internships
and jobs reach students. An opening is a row in the same table as every
other listing, with the source "academy": it is matched, filtered and shown
the same way. Trainers and admins add, edit, close and reopen openings; only
admins delete. Every write goes to the audit log.

An opening needs a closing date, and an `https` apply link or an email
address (or both). The link is validated here and again by the database; it
is shown to students as a link and never fetched. Staff cannot write a
listing that came from an outside source: the database policy allows the
academy's rows only.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Query, Response
from pydantic import AfterValidator, AwareDatetime, Field, model_validator

from app.auth.context import AdminDep, Ctx, StaffDep
from app.core.content import HttpsUrl, PlainText, SingleLine, like_pattern
from app.core.errors import AppError, error_responses, not_found
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel

router = APIRouter(prefix="/staff/opportunities", tags=["staff: academy openings"])

JobKind = Literal["internship", "full_time", "part_time", "contract"]
Seniority = Literal["intern", "entry", "junior", "mid", "senior", "lead"]


def _trimmed(value: str) -> str:
    text = value.strip()
    if not text:
        raise ValueError("this field cannot be empty")
    return text


Trimmed = AfterValidator(_trimmed)
Title = Annotated[str, Field(min_length=1, max_length=200), SingleLine, Trimmed]
Location = Annotated[str, Field(min_length=1, max_length=200), SingleLine, Trimmed]
SalaryText = Annotated[str, Field(max_length=200), SingleLine]
Skill = Annotated[str, Field(min_length=1, max_length=40), SingleLine]
Description = Annotated[str, Field(min_length=1, max_length=12000), PlainText]


def _email(value: str) -> str:
    text = value.strip()
    local, _, domain = text.partition("@")
    if (
        not local
        or "." not in domain
        or len(text) > 254
        or any(c.isspace() or c in '<>"\\,;:' for c in text)
    ):
        raise ValueError("Enter one email address.")
    return text


Email = Annotated[str, Field(min_length=3, max_length=254), AfterValidator(_email)]


class OpeningFields(RequestModel):
    title: Title
    company: Title
    kind: JobKind
    location: Location
    is_remote: bool = False
    # shown as written, for example "Rs 15,000 a month"
    salary_text: SalaryText = ""
    skills: list[Skill] = Field(default_factory=list, max_length=40)
    seniority: list[Seniority] = Field(default_factory=list, max_length=6)
    description: Description
    apply_url: HttpsUrl | None = None
    apply_email: Email | None = None
    closes_at: AwareDatetime
    is_published: bool = False


class CreateOpening(OpeningFields):
    @model_validator(mode="after")
    def _checks(self) -> CreateOpening:
        if self.apply_url is None and self.apply_email is None:
            raise ValueError("Give an https apply link or an email address.")
        return self


class UpdateOpening(RequestModel):
    title: Title | None = None
    company: Title | None = None
    kind: JobKind | None = None
    location: Location | None = None
    is_remote: bool | None = None
    salary_text: SalaryText | None = None
    skills: list[Skill] | None = Field(default=None, max_length=40)
    seniority: list[Seniority] | None = Field(default=None, max_length=6)
    description: Description | None = None
    apply_url: HttpsUrl | None = None
    apply_email: Email | None = None
    closes_at: AwareDatetime | None = None
    is_published: bool | None = None
    # true closes the opening now; false opens it again
    closed: bool | None = None


class StaffOpening(ResponseModel):
    id: UUID
    title: str
    company: str
    kind: JobKind
    location: str
    is_remote: bool
    salary_text: str
    skills: list[str]
    seniority: list[str]
    description: str
    apply_url: str | None
    apply_email: str | None
    posted_at: datetime
    closes_at: datetime
    is_published: bool
    is_hidden: bool
    status: Literal["open", "closed"]
    # true while students can see it
    is_live: bool
    created_at: datetime
    updated_at: datetime


class StaffOpeningPage(ResponseModel):
    items: list[StaffOpening]
    page: PageMeta


_SELECT = """
    select j.id, j.title, j.company, j.kind::text as kind, j.location, j.is_remote,
           j.salary_text, j.skills, j.seniority, j.description, j.apply_url, j.apply_email,
           j.posted_at, j.closes_at, j.is_published, j.is_hidden, j.status,
           app.job_is_live(j) as is_live, j.created_at, j.updated_at
    from app.jobs j
"""


def _closing(moment: datetime) -> datetime:
    now = datetime.now(UTC)
    if not now < moment <= now + timedelta(days=366):
        raise AppError(
            422, "closing_date_not_valid", "The closing date must be within the next year."
        )
    return moment


async def _one(ctx: Ctx, opening_id: UUID) -> StaffOpening:
    row = await ctx.db.fetchrow(_SELECT + " where j.id = $1 and j.source = 'academy'", opening_id)
    if row is None:
        raise not_found("Opening not found.")
    return StaffOpening(**dict(row))


@router.get(
    "/openings",
    response_model=StaffOpeningPage,
    responses=error_responses(401, 403, 422),
    summary="The academy's openings, drafts and closed ones included, newest first",
)
async def staff_list_openings(
    ctx: StaffDep,
    q: Annotated[str | None, Query(max_length=100)] = None,
    status: Annotated[Literal["open", "closed"] | None, Query()] = None,
    limit: LimitParam = 25,
    offset: OffsetParam = 0,
) -> StaffOpeningPage:
    where = """
        where j.source = 'academy'
          and ($1::text is null or j.title ilike $1 or j.company ilike $1)
          and ($2::text is null or j.status = $2)
    """
    args = (like_pattern(q), status)
    rows = await ctx.db.fetch(
        _SELECT + where + " order by j.created_at desc, j.id limit $3 offset $4",
        *args,
        limit,
        offset,
    )
    total = await ctx.db.fetchval("select count(*) from app.jobs j " + where, *args)  # noqa: S608
    return StaffOpeningPage(
        items=[StaffOpening(**dict(r)) for r in rows],
        page=PageMeta(total=total, limit=limit, offset=offset),
    )


@router.post(
    "/openings",
    response_model=StaffOpening,
    status_code=201,
    responses=error_responses(401, 403, 422),
    summary="Add an opening (a draft unless published)",
)
async def staff_create_opening(body: CreateOpening, ctx: StaffDep) -> StaffOpening:
    opening_id = uuid4()
    await ctx.db.execute(
        """
        insert into app.jobs
          (id, source, title, company, kind, seniority, countries, worldwide, is_remote, location,
           skills, salary_text, description, apply_url, apply_email, closes_at, is_published,
           created_by)
        values ($1, 'academy', $2, $3, $4::app.job_kind, $5::text[], array['India'], false, $6, $7,
                $8::text[], $9, $10, $11, $12, $13, $14, $15)
        """,
        opening_id,
        body.title,
        body.company,
        body.kind,
        list(dict.fromkeys(body.seniority)),
        body.is_remote,
        body.location,
        body.skills,
        body.salary_text,
        body.description,
        body.apply_url,
        body.apply_email,
        _closing(body.closes_at),
        body.is_published,
        ctx.principal.user_id,
    )
    await ctx.db.execute("select app.mark_job_duplicates()")
    await ctx.audit(
        "job_opening.created",
        entity_type="job_opening",
        entity_id=opening_id,
        details={"kind": body.kind, "published": body.is_published},
    )
    return await _one(ctx, opening_id)


@router.get(
    "/openings/{opening_id}",
    response_model=StaffOpening,
    responses=error_responses(401, 403, 404, 422),
    summary="One opening",
)
async def staff_get_opening(opening_id: UUID, ctx: StaffDep) -> StaffOpening:
    return await _one(ctx, opening_id)


@router.patch(
    "/openings/{opening_id}",
    response_model=StaffOpening,
    responses=error_responses(401, 403, 404, 422),
    summary="Edit, publish, close or reopen an opening",
)
async def staff_update_opening(
    opening_id: UUID, body: UpdateOpening, ctx: StaffDep
) -> StaffOpening:
    sent = body.model_fields_set
    current = await _one(ctx, opening_id)
    values: dict[str, Any] = {
        name: getattr(body, name)
        for name in (
            "title", "company", "kind", "location", "is_remote", "salary_text", "skills",
            "description", "apply_url", "apply_email", "is_published",
        )
        if name in sent and (getattr(body, name) is not None or name.startswith("apply_"))
    }  # fmt: skip
    if "seniority" in sent and body.seniority is not None:
        values["seniority"] = list(dict.fromkeys(body.seniority))
    if "closes_at" in sent and body.closes_at is not None:
        values["closes_at"] = _closing(body.closes_at)
    if "closed" in sent and body.closed is not None:
        values["status"] = "closed" if body.closed else "open"
    link = values.get("apply_url", current.apply_url)
    email = values.get("apply_email", current.apply_email)
    if link is None and email is None:
        raise AppError(422, "apply_route_needed", "Give an https apply link or an email address.")
    if values:
        casts = {"kind": "::app.job_kind", "skills": "::text[]", "seniority": "::text[]"}
        names = list(values)
        assignments = ", ".join(
            f"{name} = ${i}{casts.get(name, '')}" for i, name in enumerate(names, start=2)
        )
        await ctx.db.execute(
            f"update app.jobs set {assignments} where id = $1 and source = 'academy'",  # noqa: S608 - fixed column names
            opening_id,
            *(values[name] for name in names),
        )
        await ctx.db.execute("select app.mark_job_duplicates()")
    await ctx.audit(
        "job_opening.updated",
        entity_type="job_opening",
        entity_id=opening_id,
        details={"fields": sorted(sent)},
    )
    return await _one(ctx, opening_id)


@router.delete(
    "/openings/{opening_id}",
    status_code=204,
    responses=error_responses(401, 403, 404, 422),
    summary="Delete an opening (admins only)",
)
async def admin_delete_opening(opening_id: UUID, ctx: AdminDep) -> Response:
    deleted = await ctx.db.fetchval(
        "delete from app.jobs where id = $1 and source = 'academy' returning id", opening_id
    )
    if deleted is None:
        raise not_found("Opening not found.")
    await ctx.audit("job_opening.deleted", entity_type="job_opening", entity_id=opening_id)
    return Response(status_code=204)
