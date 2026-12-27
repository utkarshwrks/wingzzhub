"""Practice sets, student side: two calls.

`start` hands out the questions and starts the clock; `submit` sends every
answer at once and gets back the score, the correct answers and the
explanations. The database owns both: this module never scores, never keeps
time and never accepts either from the client. No response before a submit
carries a key.

A set is open to a student through the CAT corner (a CAT set) or through a
published notice board it is on; `app.can_open_practice_set` decides.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from pydantic import Field

from app.auth.context import Ctx, CtxDep, DeviceDep, log_denied
from app.core.content import Level
from app.core.errors import error_responses, forbidden, not_found, rate_limited
from app.core.schemas import RequestModel, ResponseModel

router = APIRouter(prefix="/practice", tags=["practice sets"])

PracticeKind = Literal["rc", "parajumble"]
PracticeTrack = Literal["general", "cat"]


async def _any_practice_feature(request: Request, ctx: CtxDep) -> Ctx:
    """Practice sets are reached from the notice board and from the CAT corner.

    A caller with neither is refused here; which sets each one opens is
    decided per set by the database.
    """
    for key in ("notice_board", "cat_corner"):
        if await ctx.feature_allowed(key):
            return ctx
    log_denied(request, "feature:practice", ctx.principal.user_id)
    raise forbidden("feature_not_available", "This feature is not available to you yet.")


# Read by `declared_features`, so both answers come with the caller.
_any_practice_feature.feature_keys = ("notice_board", "cat_corner")  # type: ignore[attr-defined]

_PRACTICE = [Depends(_any_practice_feature, scope="function"), DeviceDep]


def _limit(request: Request, ctx: Ctx, action: str) -> None:
    allowed, retry_after = request.app.state.sensitive_limiter.hit(
        f"practice:{action}:{ctx.principal.user_id}"
    )
    if not allowed:
        raise rate_limited(retry_after)


# Strict: "1" and 1.0 are not an index.
Index = Annotated[int, Field(strict=True, ge=0, le=5)]


class NoBody(RequestModel):
    """Starting takes no input. Anything sent (a time, a score) is rejected."""


class PracticeQuestion(ResponseModel):
    id: UUID
    position: int
    # empty for a parajumble
    prompt: str
    # reading: the four options; parajumble: the sentences, shuffled
    options: list[str]


class PracticeAttempt(ResponseModel):
    attempt_id: UUID
    set_id: UUID
    kind: PracticeKind
    track: PracticeTrack
    title: str
    level: Level
    passage: str | None
    source_credit: str | None
    time_limit_minutes: int | None
    started_at: datetime
    # null for an untimed set
    deadline_at: datetime | None
    remaining_seconds: int | None
    # false when this call resumed an attempt that was already open
    is_new: bool
    questions: list[PracticeQuestion]


class SubmitPractice(RequestModel):
    """Every answer, keyed by question id.

    Reading: the index of the chosen option (0 to 3). Parajumble: the display
    indexes of the sentences in the order the student put them. A question
    left out counts as not answered.
    """

    answers: dict[UUID, Index | Annotated[list[Index], Field(max_length=6)]] = Field(max_length=40)


class PracticeReviewItem(ResponseModel):
    question_id: UUID
    position: int
    prompt: str
    options: list[str]
    # what the student sent; null when not answered
    selected: int | list[int] | None
    is_correct: bool
    correct_index: int | None
    correct_order: list[int] | None
    explanation: str | None


class PracticeResult(ResponseModel):
    attempt_id: UUID
    set_id: UUID
    score: int
    total: int
    time_seconds: int
    submitted_at: datetime
    # true when the answers arrived after the time limit and none were counted
    timed_out: bool
    items: list[PracticeReviewItem]


@router.post(
    "/sets/{set_id}/start",
    response_model=PracticeAttempt,
    responses=error_responses(401, 403, 404, 422, 429),
    summary="Start a practice set, or resume the attempt that is open",
    dependencies=_PRACTICE,
)
async def start_practice(
    set_id: UUID, request: Request, ctx: CtxDep, body: NoBody | None = None
) -> PracticeAttempt:
    """The clock of a timed set starts on the server. Calling again (a refresh,
    a double tap) returns the same open attempt and the time that is left.
    Retakes are allowed: after a submit, the next call starts a new attempt.

    Errors: 404 `not_found` (no such set, a draft, or not one the caller can
    reach: the three look the same on purpose).
    """
    _limit(request, ctx, "start")
    # "Not yours" and "does not exist" must look the same, so the check comes
    # before the function, which tells them apart.
    if not await ctx.db.fetchval("select app.can_open_practice_set($1)", set_id):
        log_denied(request, "practice_set_not_open", ctx.principal.user_id)
        raise not_found("Practice set not found.")
    data = await ctx.db.fetchval("select app.start_practice($1)", set_id)
    return PracticeAttempt.model_validate(data)


@router.post(
    "/attempts/{attempt_id}/submit",
    response_model=PracticeResult,
    responses=error_responses(401, 403, 404, 422, 429),
    summary="Submit every answer and get the score, the key and the explanations",
    dependencies=_PRACTICE,
)
async def submit_practice(
    attempt_id: UUID, body: SubmitPractice, request: Request, ctx: CtxDep
) -> PracticeResult:
    """Scored by the database. Submitting again returns the same result: the
    answers stored the first time are used and what is sent is ignored.

    Past the time limit (with 30 seconds of grace) nothing is counted and
    `timed_out` is true. Errors: 404 `not_found` (not the caller's attempt).
    """
    _limit(request, ctx, "submit")
    data = await ctx.db.fetchval(
        "select app.submit_practice($1, $2::jsonb)",
        attempt_id,
        {str(question_id): answer for question_id, answer in body.answers.items()},
    )
    return PracticeResult.model_validate(data)
