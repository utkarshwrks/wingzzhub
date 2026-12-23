"""AI practice: mock interview and extempore.

The database owns the rules about sessions: `app.start_ai_session` takes one
of the student's daily uses, `app.add_ai_turn` enforces the turn limit, and
`app.finish_ai_session` stores the feedback. This module adds the model.

What the model is given, and what it can do (see docs/SECURITY.md):

- It receives fixed instructions written on the server, the job role, company
  or topic, and the conversation text. Never a name, phone, email, user id,
  session id, device or IP address. Student text is redacted before it is
  stored, and again before it is sent (`app.core.ai_safety`).
- It has no tools and no data. Its reply is one JSON object, checked field by
  field; only the checked fields are stored and returned, as plain text. The
  reply never decides what the API does next.
- Speech figures (pace, filler words) are computed here, not by the model.

The session rows are the record of use: the audit log takes only sign-ins and
staff actions from the API (its insert policy refuses anything else from a
student), so nothing is written there.

Being busy is normal on a free plan. When no provider can answer, the routes
return 503 `ai_busy` with a Retry-After header.

What a student can make the academy spend is bounded in the database:

- Every request to a provider is counted first (`_Ledger`), in a short
  transaction of its own so the count is kept whatever happens to the request.
  A person whose requests keep producing nothing is refused (429
  `daily_limit`) before the provider is called again, and each provider's
  requests per day are counted for the whole academy in the same place.
- A daily use is given back only when not one request of the session was
  accepted by a provider: the allowance was already used up, too many AI
  requests were in progress, or the provider itself answered "too many
  requests". A reply that could not be used, a safety block, a provider error
  and a timeout all count: the session keeps its use.

Only `ai_max_concurrent` (3 unless set) AI requests talk to a provider at one
time in this process. Each holds a database connection while it waits, so the
rest are told "busy" at once instead of queuing for connections that every
other route needs too.

Every route needs the `ai_practice` feature (so "Coming soon" is decided by
the feature access table) and, for students, the current device. When the
feature is on but no provider key is set, routes return 503
`ai_not_configured`; `GET /ai/status` tells the web app both things.
"""

from __future__ import annotations

import asyncio
import logging
from collections import OrderedDict
from collections.abc import Callable
from datetime import UTC, datetime, timedelta, timezone
from typing import Annotated, Any, Literal
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import Field, ValidationError, model_validator

from app.auth.context import Ctx, CtxDep, DeviceDep, FeatureDep
from app.core import ai_prompts, ai_safety
from app.core.ai_safety import Identity
from app.core.errors import (
    DATABASE_RULES,
    AppError,
    ErrorDetail,
    conflict,
    error_json,
    error_responses,
    not_found,
    rate_limited,
)
from app.core.ratelimit import RateLimiter
from app.core.schemas import LimitParam, OffsetParam, PageMeta, RequestModel, ResponseModel
from app.integrations.ai.base import (
    AiBlocked,
    AiBusy,
    AiCallLimit,
    AiChain,
    AiError,
    AiNotConfigured,
    AiProvider,
    AiResult,
    Message,
    Purpose,
)
from app.integrations.ai.registry import get_chain

logger = logging.getLogger("wingz.ai")

router = APIRouter(prefix="/ai", tags=["AI practice"])

Kind = Literal["mock_interview", "extempore"]
SessionStatus = Literal["active", "finished", "abandoned"]
Difficulty = Literal["easy", "medium", "hard"]


BUSY_MESSAGE = "The AI coach is busy right now. Please try again in a little while."
REPHRASE_MESSAGE = "Please rephrase your answer."
NOT_CONFIGURED_MESSAGE = "AI practice is coming soon."

# How much of a session is sent to the model.
_QUESTION_WINDOW = 4  # most recent exchanges sent when asking the next question
_QUESTION_ANSWER_CHARS = 1200
_FEEDBACK_TOTAL_CHARS = 9000
_FEEDBACK_ANSWER_CHARS = 1500
_SPEECH_CHARS = 3000
_MIN_SPEECH_WORDS = 10
_SPEECH_MIN_SECONDS = 5
_SPEECH_MAX_SECONDS = 600
# A speech cannot have lasted longer than the time since its topic was given
# (plus a little for clocks and the network), nor much longer than the time
# allowed for speaking.
_SPEECH_ELAPSED_SLACK_SECONDS = 5
_SPEECH_OVERRUN_SECONDS = 15
# Retry-After when too many AI requests are in progress.
_CROWDED_RETRY_AFTER = 5
_INDIA = timezone(timedelta(hours=5, minutes=30))


# --- settings and shared state ---------------------------------------------


def _setting(request: Request, name: str, default: int) -> int:
    value = getattr(request.app.state.settings, name, default)
    return int(value) if isinstance(value, int) and not isinstance(value, bool) else default


def _chain(request: Request) -> AiChain:
    return get_chain(request.app.state)


def _configured_chain(request: Request) -> AiChain:
    chain = _chain(request)
    if not chain.configured:
        raise AppError(503, "ai_not_configured", NOT_CONFIGURED_MESSAGE)
    return chain


async def _require_configured(request: Request) -> None:
    _configured_chain(request)


# Every route but the status check, in this order: the feature must be open to
# the caller (403, "Coming soon"), a student must be on their current device,
# and a provider must be set up (503 `ai_not_configured`).
_AI = [FeatureDep("ai_practice"), DeviceDep, Depends(_require_configured)]


def _rate_limit(request: Request, ctx: Ctx) -> None:
    """A person may make only so many AI requests a minute, whatever their daily limit."""
    state = request.app.state
    limiter = getattr(state, "ai_user_limiter", None)
    if not isinstance(limiter, RateLimiter):
        limiter = RateLimiter(_setting(request, "ai_rate_limit_user_per_minute", 20))
        state.ai_user_limiter = limiter
    allowed, retry_after = limiter.hit(f"ai:{ctx.principal.user_id}")
    if not allowed:
        raise rate_limited(retry_after)


async def _one_at_a_time(ctx: Ctx) -> None:
    """One AI request per person at a time.

    The same lock `app.start_ai_session` takes. A second request made while the
    first is still waiting for the model is refused at once instead of queuing
    behind it, so a double click can never produce two model calls.
    """
    got = await ctx.db.fetchval(
        "select pg_try_advisory_xact_lock(hashtextextended('app.ai:' || $1::uuid::text, 0))",
        ctx.principal.user_id,
    )
    if not got:
        raise conflict(
            "ai_in_progress", "Your last request is still being processed. Please wait a moment."
        )


def _identity(ctx: Ctx) -> Identity:
    p = ctx.principal
    return Identity(full_name=p.full_name, email=p.email, phone=p.phone)


def _busy(exc: AiBusy) -> AppError:
    return AppError(503, "ai_busy", BUSY_MESSAGE, headers={"Retry-After": str(exc.retry_after)})


def _rephrase() -> AppError:
    return AppError(422, "ai_rephrase", REPHRASE_MESSAGE)


def _call_limit() -> AppError:
    """The caller's model calls for today are used up: the same answer as the daily limit."""
    status, code, message = DATABASE_RULES["WZ701"]
    return AppError(status, code, message)


def _ai_error(exc: AiError) -> AppError:
    """What the client is told when a model call did not produce a result."""
    if isinstance(exc, AiCallLimit):
        return _call_limit()
    if isinstance(exc, AiBlocked):
        return _rephrase()
    return _busy(exc) if isinstance(exc, AiBusy) else _busy(AiBusy())


def _committed_error(request: Request, error: AppError) -> Response:
    """An error response that lets the transaction commit.

    Raising would roll back everything the request wrote. Returned instead when
    what was written must be kept: the refund of a daily use, or an answer
    already stored.
    """
    return error_json(
        error.status,
        error.code,
        error.message,
        getattr(request.state, "request_id", None),
        error.details,
        error.headers,
    )


def _remember_busy(request: Request, session_id: UUID) -> None:
    """Sessions whose feedback could not even be asked for: these may be refunded.

    Kept in this process only. After a restart, or when the abandon request
    reaches another API process, the use is simply not given back. The
    database refuses the refund in any case once a model call is counted for
    the session.
    """
    state = request.app.state
    seen: OrderedDict[UUID, None] | None = getattr(state, "ai_busy_sessions", None)
    if seen is None:
        seen = OrderedDict()
        state.ai_busy_sessions = seen
    seen[session_id] = None
    while len(seen) > 2000:
        seen.popitem(last=False)


def _was_busy(request: Request, session_id: UUID) -> bool:
    seen: OrderedDict[UUID, None] | None = getattr(request.app.state, "ai_busy_sessions", None)
    return seen is not None and session_id in seen


def _gate(request: Request) -> asyncio.Semaphore:
    """At most `ai_max_concurrent` model calls at a time in this process."""
    state = request.app.state
    gate = getattr(state, "ai_gate", None)
    if not isinstance(gate, asyncio.Semaphore):
        gate = asyncio.Semaphore(max(1, _setting(request, "ai_max_concurrent", 3)))
        state.ai_gate = gate
    return gate


def _crowded() -> AiBusy:
    return AiBusy(_CROWDED_RETRY_AFTER, "crowded")


def _seconds_to_india_midnight() -> int:
    now = datetime.now(UTC).astimezone(_INDIA)
    tomorrow = (now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    return max(1, int((tomorrow - now).total_seconds()) + 1)


class _Ledger:
    """Counts every model call in the database before it is made.

    Each claim is a short transaction of its own on another connection, bound
    to the same caller. It commits at once, so the count stands even when the
    request that asked for the call is rolled back or dropped. It never waits
    for the request's own transaction: the functions it calls touch only their
    own tables.
    """

    def __init__(self, request: Request, ctx: Ctx, session_id: UUID) -> None:
        self._pool: asyncpg.Pool[Any] = request.app.state.pool
        self._user_id = ctx.principal.user_id
        self._auth_session_id = ctx.principal.session_id
        self._session_id = session_id

    async def _bind(self, conn: Any) -> None:
        await conn.execute(
            "select set_config('app.user_id', $1::uuid::text, true), "
            "set_config('app.session_id', $2::uuid::text, true)",
            self._user_id,
            self._auth_session_id,
        )

    async def claim(self, provider: AiProvider) -> int:
        cap = min(int(provider.budget.requests_per_day), 2_000_000_000)
        try:
            async with self._pool.acquire() as conn, conn.transaction():
                await self._bind(conn)
                allowed = await conn.fetchval(
                    "select app.claim_ai_provider_request($1, $2, $3)",
                    provider.name,
                    provider.model,
                    cap,
                )
                if not allowed:
                    return _seconds_to_india_midnight()
                # Raises WZ701 when this person's calls are used up; the
                # provider's count above is then rolled back with it.
                await conn.fetchval("select app.claim_ai_model_call($1)", self._session_id)
        except asyncpg.PostgresError as exc:
            if getattr(exc, "sqlstate", None) == "WZ701":
                raise AiCallLimit("call_limit") from exc
            raise
        return 0

    async def refused(self, provider: AiProvider) -> None:
        # Best effort: if this fails the call simply stays counted.
        try:
            async with self._pool.acquire() as conn, conn.transaction():
                await self._bind(conn)
                await conn.execute("select app.release_ai_model_call($1)", self._session_id)
        except Exception:
            logger.warning("ai_release_failed", extra={"event": "ai_release_failed"})


async def _run[T](
    request: Request,
    ctx: Ctx,
    session_id: UUID,
    purpose: Purpose,
    prompt: ai_prompts.Prompt,
    validate: Callable[[dict[str, Any]], T],
) -> AiResult[T]:
    """One bounded, counted model call. Raises what `AiChain.run` raises.

    When `ai_max_concurrent` calls are already in progress this one is refused
    at once (AiBusy with nothing used) instead of waiting with a database
    connection in its hand.
    """
    chain = _configured_chain(request)
    gate = _gate(request)
    if gate.locked():
        raise _crowded()
    async with gate:
        return await chain.run(
            purpose,
            _messages(prompt),
            prompt.schema,
            validate,
            max_output_tokens=prompt.max_output_tokens,
            temperature=prompt.temperature,
            ledger=_Ledger(request, ctx, session_id),
        )


# --- models -----------------------------------------------------------------


class UsageToday(ResponseModel):
    kind: Kind
    used: int
    daily_limit: int
    # null = no limit (staff)
    remaining: int | None


class AiLimits(ResponseModel):
    interview_max_questions: int
    answer_max_chars: int
    extempore_prep_seconds: int
    extempore_speak_seconds: int
    speech_min_seconds: int
    speech_max_seconds: int
    speech_min_words: int


class AiStatus(ResponseModel):
    # true only when the caller may use the feature AND a provider is set up.
    # When false, show "Coming soon".
    available: bool
    feature_allowed: bool
    configured: bool
    # provider names only, e.g. ["groq"]
    providers: list[str]
    usage_today: list[UsageToday]
    limits: AiLimits


class RoleOption(ResponseModel):
    key: str
    title: str


class CompanyOption(ResponseModel):
    id: UUID
    name: str


class InterviewOptions(ResponseModel):
    roles: list[RoleOption]
    # send role "other" with role_other (free text, at most 60 characters)
    other_role_key: str
    other_max_chars: int
    # approved companies the caller may see; none selected means "General"
    companies: list[CompanyOption]
    company_name_max_chars: int


class StartInterview(RequestModel):
    role: str = Field(min_length=1, max_length=40, pattern=r"^[a-z_]+$")
    role_other: str | None = Field(default=None, min_length=2, max_length=60)
    company_id: UUID | None = None
    company_name: str | None = Field(default=None, min_length=2, max_length=60)

    @model_validator(mode="after")
    def _one_company(self) -> StartInterview:
        if self.company_id is not None and self.company_name is not None:
            raise ValueError("give company_id or company_name, not both")
        if self.role == ai_prompts.ROLE_OTHER and not self.role_other:
            raise ValueError("role_other is required when role is 'other'")
        if self.role != ai_prompts.ROLE_OTHER and self.role_other is not None:
            raise ValueError("role_other is only for role 'other'")
        return self


class InterviewStarted(ResponseModel):
    session_id: UUID
    role: str
    company_name: str | None
    question: str
    # the number of the question just asked; send it back with the answer
    turn: int
    max_turns: int
    # null = no limit (staff)
    remaining_today: int | None


class AnswerIn(RequestModel):
    # the number of the question being answered (1 for the first)
    turn: int = Field(ge=1, le=60)
    answer: str = Field(min_length=1, max_length=ai_safety.ANSWER_MAX_CHARS)
    # how long the student spoke; leave out for a typed answer
    duration_seconds: int | None = Field(default=None, ge=0, le=3600)
    # true = this is the last answer; do not ask another question
    finish: bool = False


class AnswerOut(ResponseModel):
    session_id: UUID
    # the question that was answered
    turn: int
    # true = no more questions: call finish for feedback
    done: bool
    question: str | None
    # the number of `question`, when there is one
    next_turn: int | None
    max_turns: int
    # true when this answer had already been received and nothing new was stored
    replayed: bool


class Scored(ResponseModel):
    score: int = Field(ge=1, le=5)
    comment: str


class BetterAnswer(ResponseModel):
    # which question the sample answers; null if the model did not say
    question_number: int | None
    sample_answer: str


class InterviewFeedback(ResponseModel):
    content: Scored
    structure: Scored
    clarity: Scored
    strengths: list[str]
    improvements: list[str]
    better_answer: BetterAnswer
    summary: str


class InterviewResult(ResponseModel):
    session_id: UUID
    status: SessionStatus
    feedback: InterviewFeedback


class StartExtempore(RequestModel):
    difficulty: Difficulty | None = None


class ExtemporeStarted(ResponseModel):
    session_id: UUID
    topic: str
    difficulty: Difficulty
    prep_seconds: int
    speak_seconds: int
    remaining_today: int | None


class SpeechIn(RequestModel):
    transcript: str = Field(min_length=1, max_length=ai_safety.ANSWER_MAX_CHARS)
    # how long the student spoke (or took to type)
    duration_seconds: int = Field(ge=_SPEECH_MIN_SECONDS, le=_SPEECH_MAX_SECONDS)
    # true when the speech was typed: pace is then not measured
    typed: bool = False


class FillerCount(ResponseModel):
    word: str
    count: int


class RepeatedWord(ResponseModel):
    word: str
    times: int


class SpeechMetrics(ResponseModel):
    word_count: int
    duration_seconds: int | None
    typed: bool
    # both null for typed speech
    words_per_minute: int | None
    pace: Literal["slow", "good", "fast"] | None
    too_short: bool
    filler_total: int
    fillers_per_100_words: float
    fillers: list[FillerCount]
    repeated_words: list[RepeatedWord]


class StructureScore(Scored):
    has_opening: bool
    has_points: bool
    has_closing: bool


class Correction(ResponseModel):
    original: str
    corrected: str


class ExtemporeFeedback(ResponseModel):
    # computed by the server from the transcript, never by the model
    metrics: SpeechMetrics
    content: Scored
    structure: StructureScore
    clarity: Scored
    corrections: list[Correction]
    strengths: list[str]
    improvements: list[str]
    summary: str


class ExtemporeResult(ResponseModel):
    session_id: UUID
    status: SessionStatus
    topic: str
    feedback: ExtemporeFeedback


class NoBody(RequestModel):
    """These actions take no input. Anything sent is rejected."""


class Abandoned(ResponseModel):
    session_id: UUID
    status: SessionStatus
    # true when today's use was given back
    refunded: bool


class SessionItem(ResponseModel):
    id: UUID
    kind: Kind
    status: SessionStatus
    role: str | None
    company_name: str | None
    topic: str | None
    turn_count: int
    student_turns: int
    started_at: datetime
    finished_at: datetime | None
    # one of these is filled once the session is finished, by kind
    interview_feedback: InterviewFeedback | None
    extempore_feedback: ExtemporeFeedback | None


class SessionPage(ResponseModel):
    items: list[SessionItem]
    page: PageMeta


class Turn(ResponseModel):
    position: int
    speaker: Literal["interviewer", "student"]
    content: str
    duration_seconds: int | None
    word_count: int | None


class SessionDetail(SessionItem):
    turns: list[Turn]
    max_turns: int
    # for an active mock interview: the question waiting for an answer, if any
    next_turn: int | None


# --- reading ----------------------------------------------------------------


def _interview_feedback(raw: Any) -> InterviewFeedback | None:
    if not isinstance(raw, dict) or raw.get("kind") != "mock_interview":
        return None
    try:
        return InterviewFeedback.model_validate(raw)
    except ValidationError:
        return None


def _extempore_feedback(raw: Any) -> ExtemporeFeedback | None:
    if not isinstance(raw, dict) or raw.get("kind") != "extempore":
        return None
    try:
        return ExtemporeFeedback.model_validate(raw)
    except ValidationError:
        return None


def _item_fields(row: asyncpg.Record) -> dict[str, Any]:
    return {
        "id": row["id"],
        "kind": row["kind"],
        "status": row["status"],
        "role": row["role_title"],
        "company_name": row["company_name"],
        "topic": row["topic"],
        "turn_count": row["turn_count"],
        "student_turns": row["student_turns"],
        "started_at": row["started_at"],
        "finished_at": row["finished_at"],
        "interview_feedback": _interview_feedback(row["feedback"]),
        "extempore_feedback": _extempore_feedback(row["feedback"]),
    }


async def _own_session(ctx: Ctx, session_id: UUID, kind: Kind | None = None) -> asyncpg.Record:
    """The caller's own session, or 404. Someone else's session looks like no session."""
    row = await ctx.db.fetchrow(
        """
        select id, kind::text as kind, status::text as status, role_title, company_name, topic,
               turn_count, student_turns, feedback, started_at, finished_at,
               started_at < now() - interval '3 hours' as expired,
               greatest(0, floor(extract(epoch from now() - started_at)))::integer as age_seconds
        from app.ai_sessions
        where id = $1 and user_id = $2
        """,
        session_id,
        ctx.principal.user_id,
    )
    if row is None or (kind is not None and row["kind"] != kind):
        raise not_found()
    found: asyncpg.Record = row
    return found


async def _turns(ctx: Ctx, session_id: UUID) -> list[dict[str, Any]]:
    rows = await ctx.db.fetch(
        """
        select position, speaker::text as speaker, content, duration_seconds, word_count
        from app.ai_turns
        where session_id = $1
        order by position
        """,
        session_id,
    )
    return [dict(r) for r in rows]


async def _usage(ctx: Ctx) -> list[UsageToday]:
    rows = await ctx.db.fetch(
        "select kind::text as kind, used, daily_limit from app.ai_usage_today()"
    )
    return [
        UsageToday(
            kind=r["kind"],
            used=r["used"],
            daily_limit=r["daily_limit"],
            remaining=None if ctx.principal.is_staff else max(r["daily_limit"] - r["used"], 0),
        )
        for r in rows
    ]


async def _remaining(ctx: Ctx, kind: Kind) -> int | None:
    return next((u.remaining for u in await _usage(ctx) if u.kind == kind), 0)


async def _max_turns(request: Request, ctx: Ctx) -> int:
    """Questions per interview: the API's own cap, never above the database's."""
    in_db: int = await ctx.db.fetchval("select app.setting_int('ai_max_turns')")
    return max(1, min(_setting(request, "ai_interview_max_questions", 6), in_db))


def _session_not_active() -> AppError:
    return conflict(
        "session_not_active", "This practice session has ended. Please start a new one."
    )


def _require_active(session: asyncpg.Record) -> None:
    if session["status"] != "active" or session["expired"]:
        raise _session_not_active()


# --- talking to the model ---------------------------------------------------


def _exchanges(
    turns: list[dict[str, Any]], identity: Identity, answer_chars: int
) -> list[ai_prompts.Exchange]:
    """The stored turns as question-and-answer pairs, made safe to send."""
    pairs: list[ai_prompts.Exchange] = []
    for turn in turns:
        if turn["speaker"] == "interviewer":
            pairs.append(
                ai_prompts.Exchange(
                    ai_safety.trusted_label(turn["content"], ai_safety.QUESTION_MAX_CHARS), None
                )
            )
        elif pairs and pairs[-1].answer is None:
            pairs[-1] = ai_prompts.Exchange(
                pairs[-1].question,
                ai_safety.prepare_for_model(turn["content"], identity, answer_chars),
            )
    return pairs


def _messages(prompt: ai_prompts.Prompt) -> list[Message]:
    return [Message("system", prompt.system), Message("user", prompt.user)]


async def _next_question(
    request: Request,
    ctx: Ctx,
    session: asyncpg.Record,
    turns: list[dict[str, Any]],
    max_turns: int,
) -> str:
    """The next question. Raises AiBusy, AiBlocked, AiCallLimit or AiNotConfigured."""
    identity = _identity(ctx)
    pairs = _exchanges(turns, identity, _QUESTION_ANSWER_CHARS)
    window = pairs[-_QUESTION_WINDOW:]
    prompt = ai_prompts.interview_question_prompt(
        role=ai_safety.trusted_label(session["role_title"]),
        company=ai_safety.trusted_label(session["company_name"])
        if session["company_name"]
        else None,
        exchanges=window,
        first_number=len(pairs) - len(window) + 1,
        question_number=len(pairs) + 1,
        max_questions=max_turns,
    )
    result = await _run(
        request, ctx, session["id"], "question", prompt, ai_safety.validate_question
    )
    return result.value


# --- status and options -------------------------------------------------------


@router.get(
    "/status",
    response_model=AiStatus,
    responses=error_responses(401, 403),
    summary="Whether AI practice can be used by the caller, and today's use",
)
async def ai_status(request: Request, ctx: CtxDep) -> AiStatus:
    """For the web app to decide between the tool and "Coming soon".

    `available` is true only when the feature is open to the caller and a
    provider is configured. Safe to call when the feature is off.
    """
    chain = _chain(request)
    allowed: bool = bool(await ctx.db.fetchval("select app.feature_allowed('ai_practice')"))
    return AiStatus(
        available=allowed and chain.configured,
        feature_allowed=allowed,
        configured=chain.configured,
        providers=chain.provider_names,
        usage_today=await _usage(ctx),
        limits=AiLimits(
            interview_max_questions=await _max_turns(request, ctx),
            answer_max_chars=ai_safety.ANSWER_MAX_CHARS,
            extempore_prep_seconds=_setting(request, "ai_extempore_prep_seconds", 60),
            extempore_speak_seconds=_setting(request, "ai_extempore_speak_seconds", 120),
            speech_min_seconds=_SPEECH_MIN_SECONDS,
            speech_max_seconds=_SPEECH_MAX_SECONDS,
            speech_min_words=_MIN_SPEECH_WORDS,
        ),
    )


@router.get(
    "/interview/options",
    response_model=InterviewOptions,
    responses=error_responses(401, 403, 503),
    summary="Job roles and companies to choose from for a mock interview",
    dependencies=_AI,
)
async def interview_options(ctx: CtxDep) -> InterviewOptions:
    # Row-level security decides which companies the caller may see: approved
    # ones, and only if the company pages are open to them.
    companies = await ctx.db.fetch(
        "select id, name from app.companies where status = 'approved' order by name limit 200"
    )
    return InterviewOptions(
        roles=[RoleOption(key=key, title=title) for key, title in ai_prompts.ROLES.items()],
        other_role_key=ai_prompts.ROLE_OTHER,
        other_max_chars=ai_safety.LABEL_MAX_CHARS,
        companies=[CompanyOption(id=c["id"], name=c["name"]) for c in companies],
        company_name_max_chars=ai_safety.LABEL_MAX_CHARS,
    )


# --- mock interview -----------------------------------------------------------


_LABEL_MESSAGES = {
    "role": "Choose a job role from the list.",
    "role_other": "Use a job title only, without names or numbers.",
    "company_name": "Use a company name only, without personal names or numbers.",
}


def _label_error(field: str) -> AppError:
    return AppError(
        422,
        "validation_error",
        "Some fields are not valid.",
        details=[ErrorDetail(field=field, message=_LABEL_MESSAGES[field])],
    )


@router.post(
    "/interview/sessions",
    response_model=InterviewStarted,
    status_code=201,
    responses=error_responses(401, 403, 404, 409, 422, 429, 503),
    summary="Start a mock interview and get the first question",
    dependencies=_AI,
)
async def start_interview(
    request: Request, body: StartInterview, ctx: CtxDep
) -> InterviewStarted | Response:
    """Takes one of today's mock interviews and asks the first question.

    A session the caller left open is closed first.

    `role_other` and `company_name` are a few plain words: Latin letters,
    spaces and `& / + - .`, at most 6 words and 60 characters, with no names,
    numbers or instructions (422 otherwise).

    If the AI coach is busy (503 `ai_busy`) before any request reached a
    provider, nothing is used up and no session is kept. If a provider was
    asked and no usable question came back, the session is closed and today's
    use is not given back.
    """
    chain = _configured_chain(request)
    _rate_limit(request, ctx)
    await _one_at_a_time(ctx)

    identity = _identity(ctx)
    if body.role == ai_prompts.ROLE_OTHER:
        role = ai_safety.sanitise_label(body.role_other or "", identity)
        if role is None:
            raise _label_error("role_other")
    elif body.role in ai_prompts.ROLES:
        role = ai_prompts.ROLES[body.role]
    else:
        raise _label_error("role")
    company_name: str | None = None
    if body.company_name is not None:
        company_name = ai_safety.sanitise_label(body.company_name, identity)
        if company_name is None:
            raise _label_error("company_name")

    # Say "busy" before anything is taken, when the academy-wide allowance is
    # already used up or too many AI requests are in progress.
    wait = chain.wait_seconds("question")
    if wait:
        raise _busy(AiBusy(wait, "budget"))
    if _gate(request).locked():
        raise _busy(_crowded())

    first = chain.primary("question")
    session_id: UUID = await ctx.db.fetchval(
        """
        select app.start_ai_session('mock_interview', p_role => $1, p_company => $2,
                                    p_company_name => $3, p_provider => $4, p_model => $5)
        """,
        role,
        body.company_id,
        company_name,
        first.name,
        first.model,
    )
    session = await _own_session(ctx, session_id, "mock_interview")
    max_turns = await _max_turns(request, ctx)

    try:
        question = await _next_question(request, ctx, session, [], max_turns)
    except (AiBusy, AiBlocked, AiNotConfigured, AiCallLimit) as exc:
        # A safety block at the very start is not about anything the student
        # said: it is reported as busy.
        error = _busy(AiBusy()) if isinstance(exc, AiBlocked) else _ai_error(exc)
        if exc.requests_used == 0:
            # No provider accepted a request. Raising rolls everything back:
            # no session is kept and today's use was never taken.
            raise error from exc
        # A provider was asked: the session is closed and the use stays
        # spent. This must be committed, so the error is returned, not raised.
        await ctx.db.fetchval("select app.abandon_ai_session($1, false)", session_id)
        return _committed_error(request, error)

    await ctx.db.fetchval("select app.add_ai_turn($1, 'interviewer', $2)", session_id, question)
    return InterviewStarted(
        session_id=session_id,
        role=session["role_title"],
        company_name=session["company_name"],
        question=question,
        turn=1,
        max_turns=max_turns,
        remaining_today=await _remaining(ctx, "mock_interview"),
    )


@router.post(
    "/interview/sessions/{session_id}/answers",
    response_model=AnswerOut,
    responses=error_responses(401, 403, 404, 409, 422, 429, 503),
    summary="Answer the current question and get the next one",
    dependencies=_AI,
)
async def answer_question(
    request: Request, session_id: UUID, body: AnswerIn, ctx: CtxDep
) -> AnswerOut | Response:
    """Stores the answer to question `turn` and asks the next question.

    Safe to repeat: posting the same `turn` again stores nothing new. If the
    next question was already asked it is returned as it was; if the AI coach
    was busy the first time (503 `ai_busy`, the answer was kept), the repeat
    asks for the question again. Repeating is bounded: after too many model
    calls that produced nothing, the answer is 429 `daily_limit` and the
    provider is not called.

    `done: true` means there are no more questions (the turn limit, or
    `finish: true` was sent): call finish for the feedback.
    """
    _configured_chain(request)
    _rate_limit(request, ctx)
    await _one_at_a_time(ctx)

    session = await _own_session(ctx, session_id, "mock_interview")
    _require_active(session)
    max_turns = await _max_turns(request, ctx)
    turns = await _turns(ctx, session_id)
    answered: int = session["student_turns"]
    asked: int = session["turn_count"] - answered
    turn = body.turn

    def out(question: str | None, *, replayed: bool) -> AnswerOut:
        return AnswerOut(
            session_id=session_id,
            turn=turn,
            done=question is None,
            question=question,
            next_turn=turn + 1 if question is not None else None,
            max_turns=max_turns,
            replayed=replayed,
        )

    fresh = turn == answered + 1
    if fresh:
        if answered >= max_turns:
            raise conflict(
                "turn_limit",
                "This practice session has reached its length. Finish it for feedback.",
            )
        if asked != turn:
            raise conflict("turn_out_of_order", "That question is not waiting for an answer.")
        stored = ai_safety.redact(body.answer, _identity(ctx))[: ai_safety.ANSWER_MAX_CHARS]
        if not stored:
            raise AppError(
                422,
                "validation_error",
                "Some fields are not valid.",
                details=[ErrorDetail(field="answer", message="The answer is empty.")],
            )
        position: int = await ctx.db.fetchval(
            "select app.add_ai_turn($1, 'student', $2, $3, $4)",
            session_id,
            stored,
            body.duration_seconds,
            min(ai_safety.count_words(body.answer), 4000),
        )
        turns = [*turns, {"position": position, "speaker": "student", "content": stored}]
        answered += 1
    elif turn == answered:
        # Already answered. If the next question exists, hand it back unchanged.
        if asked == turn + 1 and not body.finish:
            return out(turns[-1]["content"], replayed=True)
    else:
        raise conflict("turn_out_of_order", "That question is not waiting for an answer.")

    if body.finish or answered >= max_turns or asked > answered:
        return out(None, replayed=not fresh)

    try:
        question = await _next_question(request, ctx, session, turns, max_turns)
    except AiBlocked as exc:
        # Raised, so a fresh answer is not kept and the student can say it another way.
        raise _rephrase() from exc
    except (AiBusy, AiNotConfigured, AiCallLimit) as exc:
        error = _ai_error(exc)
        if fresh:
            # Keep the answer; the client repeats the same turn later.
            return _committed_error(request, error)
        raise error from exc

    await ctx.db.fetchval("select app.add_ai_turn($1, 'interviewer', $2)", session_id, question)
    return out(question, replayed=not fresh)


@router.post(
    "/interview/sessions/{session_id}/finish",
    response_model=InterviewResult,
    responses=error_responses(401, 403, 404, 409, 422, 429, 503),
    summary="End a mock interview and get feedback",
    dependencies=_AI,
)
async def finish_interview(
    request: Request, session_id: UUID, body: NoBody, ctx: CtxDep
) -> InterviewResult:
    """One feedback call on the whole interview. Safe to repeat: a finished
    session returns the feedback it already has. If the AI coach is busy the
    session stays open, so this can be called again."""
    session = await _own_session(ctx, session_id, "mock_interview")
    if session["status"] == "finished":
        existing = _interview_feedback(session["feedback"])
        if existing is not None:
            return InterviewResult(session_id=session_id, status="finished", feedback=existing)
    # Not on a session that is closed or over three hours old (the database
    # refuses to store feedback on one too).
    _require_active(session)
    if session["student_turns"] == 0:
        raise conflict("nothing_to_review", "Answer at least one question to get feedback.")

    _configured_chain(request)
    _rate_limit(request, ctx)
    await _one_at_a_time(ctx)

    answered: int = session["student_turns"]
    per_answer = max(300, min(_FEEDBACK_ANSWER_CHARS, _FEEDBACK_TOTAL_CHARS // answered))
    pairs = [
        pair
        for pair in _exchanges(await _turns(ctx, session_id), _identity(ctx), per_answer)
        if pair.answer is not None
    ]
    prompt = ai_prompts.interview_feedback_prompt(
        role=ai_safety.trusted_label(session["role_title"]),
        company=ai_safety.trusted_label(session["company_name"])
        if session["company_name"]
        else None,
        exchanges=pairs,
    )
    try:
        result = await _run(
            request,
            ctx,
            session_id,
            "feedback",
            prompt,
            lambda raw: ai_safety.validate_interview_feedback(raw, answered=len(pairs)),
        )
    except (AiBlocked, AiBusy, AiNotConfigured, AiCallLimit) as exc:
        raise _ai_error(exc) from exc

    feedback = {"v": 1, "kind": "mock_interview", **result.value}
    await ctx.db.execute(
        "select app.finish_ai_session($1, $2::jsonb, $3, $4)",
        session_id,
        feedback,
        result.provider,
        result.model,
    )
    return InterviewResult(
        session_id=session_id,
        status="finished",
        feedback=InterviewFeedback.model_validate(feedback),
    )


# --- extempore ----------------------------------------------------------------


@router.post(
    "/extempore/sessions",
    response_model=ExtemporeStarted,
    status_code=201,
    responses=error_responses(401, 403, 404, 409, 422, 429, 503),
    summary="Start an extempore round: a random topic and the timers",
    dependencies=_AI,
)
async def start_extempore(request: Request, body: StartExtempore, ctx: CtxDep) -> ExtemporeStarted:
    """Picks a topic (avoiding the caller's recent ones) and takes one of
    today's extempore rounds. The model is not called until the speech is sent."""
    chain = _configured_chain(request)
    _rate_limit(request, ctx)
    await _one_at_a_time(ctx)

    # No point starting the timers when feedback cannot come for a long while.
    wait = chain.wait_seconds("feedback")
    if wait > 300:
        raise _busy(AiBusy(wait, "budget"))

    topic = await ctx.db.fetchrow(
        "select id, topic, difficulty::text as difficulty "
        "from app.random_extempore_topic($1::app.difficulty)",
        body.difficulty,
    )
    if topic is None:
        raise not_found("No topic is available right now.")
    first = chain.primary("feedback")
    session_id: UUID = await ctx.db.fetchval(
        "select app.start_ai_session('extempore', p_topic => $1, p_provider => $2, p_model => $3)",
        topic["id"],
        first.name,
        first.model,
    )
    return ExtemporeStarted(
        session_id=session_id,
        topic=topic["topic"],
        difficulty=topic["difficulty"],
        prep_seconds=_setting(request, "ai_extempore_prep_seconds", 60),
        speak_seconds=_setting(request, "ai_extempore_speak_seconds", 120),
        remaining_today=await _remaining(ctx, "extempore"),
    )


@router.post(
    "/extempore/sessions/{session_id}/speech",
    response_model=ExtemporeResult,
    responses=error_responses(401, 403, 404, 409, 422, 429, 503),
    summary="Send the speech and get feedback with pace and filler words",
    dependencies=_AI,
)
async def submit_speech(
    request: Request, session_id: UUID, body: SpeechIn, ctx: CtxDep
) -> ExtemporeResult:
    """Pace, filler words and repeated words are computed here from the
    transcript; the model adds feedback on content, structure and clarity.

    Safe to repeat: a finished session returns the feedback it already has. If
    the AI coach is busy (503 `ai_busy`) nothing is stored and the session
    stays open, so the same speech can be sent again. Abandoning it instead
    gives today's use back only when no provider was asked at all.

    `duration_seconds` is not trusted beyond what is possible: it is lowered
    to the time since the topic was given and to the time allowed for
    speaking (each with a few seconds to spare) before pace is worked out.
    """
    session = await _own_session(ctx, session_id, "extempore")
    if session["status"] == "finished":
        existing = _extempore_feedback(session["feedback"])
        if existing is not None:
            return ExtemporeResult(
                session_id=session_id, status="finished", topic=session["topic"], feedback=existing
            )
    _require_active(session)

    _configured_chain(request)
    _rate_limit(request, ctx)
    await _one_at_a_time(ctx)

    duration = max(
        _SPEECH_MIN_SECONDS,
        min(
            body.duration_seconds,
            session["age_seconds"] + _SPEECH_ELAPSED_SLACK_SECONDS,
            _setting(request, "ai_extempore_speak_seconds", 120) + _SPEECH_OVERRUN_SECONDS,
        ),
    )
    metrics = ai_safety.speech_metrics(body.transcript, duration, typed=body.typed)
    if metrics["word_count"] < _MIN_SPEECH_WORDS:
        raise AppError(
            422,
            "speech_too_short",
            "That was very short. Please say a little more so there is something to review.",
        )
    identity = _identity(ctx)
    stored = ai_safety.redact(body.transcript, identity)[: ai_safety.ANSWER_MAX_CHARS]
    sent = ai_safety.prepare_for_model(stored, identity, _SPEECH_CHARS)
    prompt = ai_prompts.extempore_feedback_prompt(
        topic=ai_safety.trusted_label(session["topic"], 200),
        speech=sent,
        mode="typed" if body.typed else "spoken",
    )
    try:
        result = await _run(
            request,
            ctx,
            session_id,
            "feedback",
            prompt,
            lambda raw: ai_safety.validate_extempore_feedback(raw, speech=sent),
        )
    except (AiBlocked, AiBusy, AiNotConfigured, AiCallLimit) as exc:
        if isinstance(exc, (AiBusy, AiNotConfigured)) and exc.requests_used == 0:
            # Nothing reached a provider: leaving this round may give the use back.
            _remember_busy(request, session_id)
        raise _ai_error(exc) from exc

    await ctx.db.fetchval(
        "select app.add_ai_turn($1, 'student', $2, $3, $4)",
        session_id,
        stored,
        None if body.typed else duration,
        min(metrics["word_count"], 4000),
    )
    feedback = {"v": 1, "kind": "extempore", "metrics": metrics, **result.value}
    await ctx.db.execute(
        "select app.finish_ai_session($1, $2::jsonb, $3, $4)",
        session_id,
        feedback,
        result.provider,
        result.model,
    )
    return ExtemporeResult(
        session_id=session_id,
        status="finished",
        topic=session["topic"],
        feedback=ExtemporeFeedback.model_validate(feedback),
    )


# --- both kinds ---------------------------------------------------------------


@router.post(
    "/sessions/{session_id}/abandon",
    response_model=Abandoned,
    responses=error_responses(401, 403, 404, 409, 422),
    summary="Close a session without feedback",
    dependencies=_AI,
)
async def abandon_session(
    request: Request, session_id: UUID, body: NoBody, ctx: CtxDep
) -> Abandoned:
    """Does nothing to a session that is already closed. Today's use is given
    back only when the session could not get feedback because the AI coach was
    busy before any provider was asked, and nothing was answered: leaving a
    session does not earn a new one, and neither does a session that reached a
    provider."""
    await _own_session(ctx, session_id)
    await _one_at_a_time(ctx)
    refunded: bool = bool(
        await ctx.db.fetchval(
            "select app.abandon_ai_session($1, $2)", session_id, _was_busy(request, session_id)
        )
    )
    after = await _own_session(ctx, session_id)
    return Abandoned(session_id=session_id, status=after["status"], refunded=refunded)


@router.get(
    "/sessions",
    response_model=SessionPage,
    responses=error_responses(401, 403, 422),
    summary="The caller's own practice sessions, newest first",
    dependencies=_AI,
)
async def list_sessions(
    ctx: CtxDep,
    kind: Annotated[Kind | None, Query(description="Only this kind of practice")] = None,
    limit: LimitParam = 20,
    offset: OffsetParam = 0,
) -> SessionPage:
    rows = await ctx.db.fetch(
        """
        select id, kind::text as kind, status::text as status, role_title, company_name, topic,
               turn_count, student_turns, feedback, started_at, finished_at
        from app.my_ai_sessions($1::app.ai_kind, $2, $3)
        """,
        kind,
        limit,
        offset,
    )
    total: int = await ctx.db.fetchval(
        """
        select count(*) from app.ai_sessions
        where user_id = $1 and ($2::app.ai_kind is null or kind = $2::app.ai_kind)
        """,
        ctx.principal.user_id,
        kind,
    )
    return SessionPage(
        items=[SessionItem(**_item_fields(r)) for r in rows],
        page=PageMeta(total=total, limit=limit, offset=offset),
    )


@router.get(
    "/sessions/{session_id}",
    response_model=SessionDetail,
    responses=error_responses(401, 403, 404, 422),
    summary="One of the caller's own sessions, with what was said and the feedback",
    dependencies=_AI,
)
async def get_session(request: Request, session_id: UUID, ctx: CtxDep) -> SessionDetail:
    session = await _own_session(ctx, session_id)
    turns = await _turns(ctx, session_id)
    asked = session["turn_count"] - session["student_turns"]
    waiting = (
        session["kind"] == "mock_interview"
        and session["status"] == "active"
        and not session["expired"]
        and asked > session["student_turns"]
    )
    return SessionDetail(
        **_item_fields(session),
        turns=[Turn(**t) for t in turns],
        max_turns=await _max_turns(request, ctx),
        next_turn=asked if waiting else None,
    )
