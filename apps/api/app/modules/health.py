"""Health checks. The only routes that need no sign-in; they reveal nothing."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Request

from app.core.errors import error_responses, unavailable
from app.core.schemas import ResponseModel

router = APIRouter(prefix="/health", tags=["health"])


class Health(ResponseModel):
    status: Literal["ok"]


@router.get("", response_model=Health, summary="Liveness: the process is up")
async def health() -> Health:
    return Health(status="ok")


@router.get(
    "/ready",
    response_model=Health,
    responses=error_responses(503),
    summary="Readiness: the database answers",
)
async def ready(request: Request) -> Health:
    try:
        async with request.app.state.pool.acquire(timeout=3) as conn:
            await conn.fetchval("select 1", timeout=3)
    except Exception as exc:
        raise unavailable("database_unavailable", "The service is starting. Try again.") from exc
    return Health(status="ok")
