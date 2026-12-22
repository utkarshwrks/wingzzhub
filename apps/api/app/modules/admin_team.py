"""Admin: the team (admins and trainers).

The rules live in the database: nobody changes their own role, the last active
admin cannot be removed, and a person whose staff role is removed becomes a
plain user, or a student only if they really have a course.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Request, Response
from pydantic import EmailStr, Field, field_validator, model_validator

from app.auth.context import AdminDep, Ctx, Role
from app.core import idempotency
from app.core.errors import conflict, error_responses, not_found, unavailable
from app.core.schemas import RequestModel, ResponseModel
from app.integrations.supabase_admin import AuthAdminError
from app.modules.admin_students import generate_password, limit_account_creation

router = APIRouter(prefix="/admin/team", tags=["admin: team"])

StaffRole = Literal["trainer", "admin"]


class TeamMember(ResponseModel):
    id: UUID
    full_name: str
    email: str
    role: StaffRole
    status: Literal["active", "blocked"]
    must_change_password: bool
    created_at: datetime
    # True for the admin who is asking. The UI offers no "remove" for this row.
    is_you: bool


class CreateTeamMember(RequestModel):
    full_name: str = Field(min_length=1, max_length=120)
    email: EmailStr
    role: StaffRole

    @field_validator("email")
    @classmethod
    def _lower(cls, value: str) -> str:
        return value.lower()


class GrantRole(RequestModel):
    """Give a staff role to an account that already exists, found by id or by email."""

    user_id: UUID | None = None
    email: EmailStr | None = None
    role: StaffRole

    @field_validator("email")
    @classmethod
    def _lower(cls, value: str | None) -> str | None:
        return value.lower() if value else value

    @model_validator(mode="after")
    def _one_target(self) -> GrantRole:
        if (self.user_id is None) == (self.email is None):
            raise ValueError("send either user_id or email")
        return self


class TeamMemberCreated(ResponseModel):
    id: UUID
    email: str
    role: StaffRole
    # Shown once. It is not stored anywhere and cannot be retrieved later.
    temporary_password: str | None
    replayed: bool = False


class RoleRevoked(ResponseModel):
    id: UUID
    # What the person is now: 'student' if they have a course, otherwise 'user'.
    role: Role


_SELECT = """
    select p.id, p.full_name, p.email, p.role, p.status, p.must_change_password, p.created_at,
           p.id = $1 as is_you
    from app.profiles p
"""


async def _member(ctx: Ctx, user_id: UUID) -> TeamMember:
    row = await ctx.db.fetchrow(
        _SELECT + " where p.id = $2 and p.role in ('admin', 'trainer')",
        ctx.principal.user_id,
        user_id,
    )
    if row is None:
        raise not_found("Team member not found.")
    return TeamMember(**dict(row))


@router.get(
    "",
    response_model=list[TeamMember],
    responses=error_responses(401, 403),
    summary="Admins and trainers",
)
async def admin_list_team(ctx: AdminDep) -> list[TeamMember]:
    rows = await ctx.db.fetch(
        _SELECT
        + " where p.role in ('admin', 'trainer')"
        + " order by p.role desc, lower(p.full_name), p.id limit 500",
        ctx.principal.user_id,
    )
    return [TeamMember(**dict(r)) for r in rows]


@router.post(
    "",
    response_model=TeamMemberCreated,
    status_code=201,
    responses=error_responses(401, 403, 409, 422, 429, 503),
    summary="Create a new admin or trainer account",
)
async def admin_create_team_member(
    body: CreateTeamMember,
    request: Request,
    response: Response,
    ctx: AdminDep,
    idempotency_key: idempotency.IdempotencyKey,
) -> TeamMemberCreated:
    """For a person who has no account yet. They get a temporary password and
    must change it at first sign-in. For an existing account use the grant route.
    """
    route = "POST /admin/team"
    digest = idempotency.request_hash(body.model_dump(mode="json"))
    replay = await idempotency.find_replay(ctx, idempotency_key, route, digest)
    if replay is not None:
        response.status_code = 200
        return TeamMemberCreated(**replay, temporary_password=None, replayed=True)
    limit_account_creation(request, ctx)

    if await ctx.db.fetchval("select 1 from app.profiles where email = $1", body.email):
        raise conflict(
            "email_in_use", "An account with this email already exists. Add it to the team instead."
        )

    auth_admin = request.app.state.auth_admin
    password = generate_password()
    try:
        user_id: UUID = await auth_admin.create_user(body.email, password, body.full_name)
    except AuthAdminError as exc:
        if exc.code in ("email_exists", "user_already_exists"):
            raise conflict("email_in_use", "An account with this email already exists.") from exc
        raise unavailable("auth_unavailable", "Could not create the login. Try again.") from exc

    try:
        # A savepoint: if any step fails, all of them are undone, and the login
        # created above is removed so nothing is left half-made.
        async with ctx.db.transaction():
            updated = await ctx.db.execute(
                """
                update app.profiles
                set full_name = $2, must_change_password = true, created_by = $3
                where id = $1
                """,
                user_id,
                body.full_name,
                ctx.principal.user_id,
            )
            if updated != "UPDATE 1":
                raise unavailable("profile_missing", "The profile was not created. Try again.")
            await ctx.db.execute(
                "select app.set_staff_role($1, $2::app.user_role)", user_id, body.role
            )
            await ctx.audit(
                "team.member_created",
                entity_type="profile",
                entity_id=user_id,
                details={"role": body.role},
            )
            await idempotency.remember(
                ctx,
                idempotency_key,
                route,
                digest,
                201,
                {"id": str(user_id), "email": body.email, "role": body.role},
            )
    except BaseException:
        try:
            await auth_admin.delete_user(user_id)
        except AuthAdminError:
            request.app.state.logger.error(
                "orphan_auth_user", extra={"event": "orphan_auth_user", "user_id": str(user_id)}
            )
        raise

    return TeamMemberCreated(
        id=user_id, email=body.email, role=body.role, temporary_password=password
    )


@router.post(
    "/grant",
    response_model=TeamMember,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Make an existing account a trainer or an admin",
)
async def admin_grant_staff_role(body: GrantRole, ctx: AdminDep) -> TeamMember:
    """Also changes a trainer into an admin, or an admin into a trainer."""
    user_id = body.user_id
    if user_id is None:
        user_id = await ctx.db.fetchval("select id from app.profiles where email = $1", body.email)
        if user_id is None:
            raise not_found("No account has this email.")
    await ctx.db.execute("select app.set_staff_role($1, $2::app.user_role)", user_id, body.role)
    await ctx.audit(
        "team.role_granted", entity_type="profile", entity_id=user_id, details={"role": body.role}
    )
    return await _member(ctx, user_id)


@router.delete(
    "/{user_id}",
    response_model=RoleRevoked,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Remove someone from the team",
)
async def admin_revoke_staff_role(user_id: UUID, ctx: AdminDep) -> RoleRevoked:
    """The account stays. From their very next request they have only the role
    reported here; their open sessions keep working at that lower level."""
    role: Role = await ctx.db.fetchval("select app.revoke_staff_role($1)", user_id)
    await ctx.audit(
        "team.role_revoked", entity_type="profile", entity_id=user_id, details={"now": role}
    )
    return RoleRevoked(id=user_id, role=role)
