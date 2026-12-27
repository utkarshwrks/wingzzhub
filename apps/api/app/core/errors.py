"""One error format for the whole API.

Every error response has the shape:
    {"error": {"code": "...", "message": "...", "request_id": "...", "details": [...]}}

`code` is stable and machine-readable; the web app switches on it. `message` is
safe to show to a user. Stack traces and database messages never leave the server.
"""

from __future__ import annotations

import logging
from typing import Any

import asyncpg
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from starlette.exceptions import HTTPException as StarletteHTTPException

logger = logging.getLogger("wingz.errors")


class ErrorDetail(BaseModel):
    field: str | None = None
    message: str


class ErrorBody(BaseModel):
    code: str
    message: str
    request_id: str | None = None
    details: list[ErrorDetail] = []


class ErrorResponse(BaseModel):
    error: ErrorBody


class AppError(Exception):
    def __init__(
        self,
        status: int,
        code: str,
        message: str,
        *,
        details: list[ErrorDetail] | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.details = details or []
        self.headers = headers


def unauthorized(code: str = "unauthorized", message: str = "Please sign in again.") -> AppError:
    return AppError(401, code, message, headers={"WWW-Authenticate": "Bearer"})


def forbidden(
    code: str = "forbidden", message: str = "You do not have access to this."
) -> AppError:
    return AppError(403, code, message)


def not_found(message: str = "Not found.") -> AppError:
    return AppError(404, "not_found", message)


def conflict(code: str, message: str) -> AppError:
    return AppError(409, code, message)


def bad_request(code: str, message: str) -> AppError:
    return AppError(400, code, message)


def rate_limited(retry_after: int) -> AppError:
    return AppError(
        429,
        "rate_limited",
        "Too many requests. Please wait a moment and try again.",
        headers={"Retry-After": str(max(retry_after, 1))},
    )


def unavailable(code: str, message: str) -> AppError:
    return AppError(503, code, message)


class BodyTooLargeError(Exception):
    """Raised while reading a request body that exceeds the configured limit."""


def _request_id(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


def error_json(
    status: int,
    code: str,
    message: str,
    request_id: str | None,
    details: list[ErrorDetail] | None = None,
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    body = ErrorResponse(
        error=ErrorBody(code=code, message=message, request_id=request_id, details=details or [])
    )
    return JSONResponse(status_code=status, content=body.model_dump(), headers=headers)


_STATUS_CODES: dict[int, tuple[str, str]] = {
    400: ("bad_request", "The request could not be understood."),
    401: ("unauthorized", "Please sign in again."),
    403: ("forbidden", "You do not have access to this."),
    404: ("not_found", "Not found."),
    405: ("method_not_allowed", "This action is not supported."),
    413: ("payload_too_large", "The request is too large."),
    415: ("unsupported_media_type", "This content type is not supported."),
    429: ("rate_limited", "Too many requests. Please wait a moment and try again."),
}


# Business rules enforced by database functions (SQLSTATE class "WZ"). The
# request was valid but the current state forbids it. Each maps to one stable
# error code and a message that is safe to show.
DATABASE_RULES: dict[str, tuple[int, str, str]] = {
    "WZ001": (409, "quiz_not_open", "This quiz has not opened yet."),
    "WZ002": (409, "quiz_closed", "This quiz has closed."),
    "WZ003": (409, "attempt_submitted", "You have already submitted this quiz."),
    "WZ004": (409, "time_over", "Time is over for this quiz."),
    "WZ005": (409, "attempt_not_submitted", "Submit the quiz to see your answers."),
    "WZ006": (
        409,
        "quiz_has_attempts",
        "This quiz already has attempts, so its questions cannot be replaced.",
    ),
    "WZ101": (422, "file_type_not_allowed", "This type of file is not allowed here."),
    "WZ102": (422, "file_size_not_allowed", "This file is too large."),
    "WZ103": (409, "upload_state", "This upload cannot be used. Please upload the file again."),
    "WZ201": (409, "cannot_change_self", "You cannot change your own admin access."),
    "WZ202": (409, "last_admin", "There must always be at least one active admin."),
    "WZ203": (409, "not_staff", "This person is not on the team."),
    "WZ301": (409, "payment_already_voided", "This payment was already cancelled."),
    "WZ401": (409, "too_many_pending", "You already have submissions waiting for review."),
    "WZ501": (409, "slot_not_available", "That time is not available. Please pick another slot."),
    "WZ502": (
        409,
        "too_late_to_book",
        "That slot starts too soon to book. Please pick a later one.",
    ),
    "WZ503": (409, "slot_taken", "Someone just booked that slot. Please pick another."),
    "WZ504": (409, "booking_clash", "You already have a session at that time."),
    "WZ505": (409, "too_many_upcoming", "You already have the most upcoming sessions allowed."),
    "WZ506": (409, "weekly_limit", "You have reached the number of sessions allowed in a week."),
    "WZ507": (409, "too_late_to_change", "It is too close to the start to cancel or move this."),
    "WZ508": (409, "no_more_reschedules", "This session cannot be moved again."),
    "WZ509": (409, "booking_state", "This booking can no longer be changed."),
    "WZ510": (409, "session_not_started", "This session has not started yet."),
    "WZ511": (
        429,
        "too_many_bookings_today",
        "You have booked or moved sessions too many times today. Please try again tomorrow.",
    ),
    "WZ701": (429, "daily_limit", "You have used today's practice sessions. Come back tomorrow."),
    "WZ702": (
        409,
        "session_not_active",
        "This practice session has ended. Please start a new one.",
    ),
    "WZ703": (
        409,
        "turn_limit",
        "This practice session has reached its length. Finish it for feedback.",
    ),
    "WZ704": (409, "nothing_to_review", "Answer at least one question to get feedback."),
    "WZ801": (
        409,
        "practice_set_not_ready",
        "A reading set needs 3 to 8 questions and a parajumble set 5 to 20 before publishing.",
    ),
    "WZ802": (409, "practice_attempt_closed", "This attempt has already been submitted."),
    "WZ803": (
        409,
        "practice_set_too_small",
        "A published set cannot be left with too few questions. Unpublish it first.",
    ),
    "WZ821": (
        409,
        "fun_fact_not_enough_words",
        "There are not enough words for this game yet. Try another game.",
    ),
    "WZ822": (
        409,
        "fun_fact_no_weekly_words",
        "This week's words are not out yet. Play with all words instead.",
    ),
    "WZ823": (429, "fun_fact_daily_limit", "That is all of today's rounds. Come back tomorrow."),
    "WZ824": (409, "fun_fact_round_closed", "This round was closed. Start a new one."),
    "WZ911": (
        409,
        "writing_prompt_needs_picture",
        "A PPDT prompt needs a picture while it is published. Add one, or unpublish it first.",
    ),
    "WZ912": (
        409,
        "ppdt_picture_already_shown",
        "The picture was already shown for this attempt and cannot be opened again.",
    ),
    "WZ913": (409, "writing_already_submitted", "This attempt is already submitted."),
    "WZ914": (409, "ppdt_picture_not_opened", "Open the picture first to start the test."),
    "WZ915": (409, "writing_time_up", "The time is up. Your last saved text will be submitted."),
    "WZ916": (409, "writing_revision_used", "A revision cannot be revised again."),
    "WZ917": (409, "writing_review_first", "You can revise once the AI review is ready."),
    "WZ918": (409, "writing_not_submitted", "Submit your writing first."),
    "WZ919": (422, "writing_too_short", "This is too short for an AI review. Write a little more."),
    "WZ921": (
        429,
        "gd_weekly_limit",
        "You have used this week's brainstorming sessions. A new week starts on Monday.",
    ),
    "WZ922": (409, "gd_session_complete", "This session is complete. Start a new one."),
    "WZ931": (
        429,
        "resume_readings_limit",
        "You have asked for too many resume readings today. Please try again tomorrow.",
    ),
    "WZ932": (
        422,
        "resume_file_unusable",
        "This file cannot be read. Upload a PDF or DOCX resume of up to 5 MB, or paste the text.",
    ),
    "WZ933": (
        409,
        "career_profile_needed",
        "Add your career profile and tick the box to use it first.",
    ),
    "WZ901": (429, "ai_daily_limit", "You have used today's AI reviews. Come back tomorrow."),
    "WZ902": (
        429,
        "ai_academy_limit",
        "The academy's AI reviews for today are used up. Please try again tomorrow.",
    ),
    "WZ811": (
        409,
        "notice_board_not_ready",
        "A board needs 1 to 5 GD topics, 1 to 5 reading sets and 10 to 30 words, "
        "all of them published.",
    ),
}


def _db_message(exc: asyncpg.PostgresError) -> str:
    text = (getattr(exc, "message", None) or str(exc)).strip()
    return text[:300] if text else "The request is not valid."


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def _app_error(request: Request, exc: AppError) -> JSONResponse:
        return error_json(
            exc.status, exc.code, exc.message, _request_id(request), exc.details, exc.headers
        )

    @app.exception_handler(RequestValidationError)
    async def _validation(request: Request, exc: RequestValidationError) -> JSONResponse:
        # Field paths and messages only. Submitted values are never echoed back.
        details = [
            ErrorDetail(
                field=".".join(str(p) for p in err.get("loc", ()) if p != "body") or None,
                message=str(err.get("msg", "Invalid value")),
            )
            for err in exc.errors()
        ]
        return error_json(
            422, "validation_error", "Some fields are not valid.", _request_id(request), details
        )

    @app.exception_handler(StarletteHTTPException)
    async def _http(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        code, message = _STATUS_CODES.get(exc.status_code, ("error", "Request failed."))
        headers = dict(exc.headers) if exc.headers else None
        return error_json(exc.status_code, code, message, _request_id(request), headers=headers)

    @app.exception_handler(BodyTooLargeError)
    async def _too_large(request: Request, exc: BodyTooLargeError) -> JSONResponse:
        code, message = _STATUS_CODES[413]
        return error_json(413, code, message, _request_id(request))

    @app.exception_handler(asyncpg.InsufficientPrivilegeError)
    async def _rls_denied(
        request: Request, exc: asyncpg.InsufficientPrivilegeError
    ) -> JSONResponse:
        # Row-level security or a database guard refused the statement. The API
        # check should have caught this first, so log it loudly.
        logger.error(
            "database_permission_denied",
            extra={"event": "database_permission_denied", "path": request.url.path},
        )
        code, message = _STATUS_CODES[403]
        return error_json(403, code, message, _request_id(request))

    @app.exception_handler(asyncpg.NoDataFoundError)
    async def _db_not_found(request: Request, exc: asyncpg.NoDataFoundError) -> JSONResponse:
        # A database function reports "not found, or hidden from this caller".
        code, message = _STATUS_CODES[404]
        return error_json(404, code, message, _request_id(request))

    @app.exception_handler(asyncpg.InvalidParameterValueError)
    async def _db_bad_value(
        request: Request, exc: asyncpg.InvalidParameterValueError
    ) -> JSONResponse:
        # A database function refused an argument. Its message is written for
        # API users (it names the bad field), so it is safe to pass on.
        return error_json(422, "invalid_request", _db_message(exc), _request_id(request))

    @app.exception_handler(asyncpg.DataError)
    async def _db_bad_data(request: Request, exc: asyncpg.DataError) -> JSONResponse:
        # A value the database cannot store or convert (SQLSTATE class 22: a
        # NUL character in text, a number out of range, ...). Request
        # validation should have refused it first; this is the backstop. The
        # database's own message can quote the value, so it is never passed on.
        logger.warning(
            "database_rejected_value",
            extra={
                "event": "database_rejected_value",
                "sqlstate": getattr(exc, "sqlstate", None),
                "path": request.url.path,
            },
        )
        return error_json(
            422,
            "invalid_request",
            "The request contains a value that is not valid.",
            _request_id(request),
        )

    @app.exception_handler(asyncpg.CheckViolationError)
    async def _db_check(request: Request, exc: asyncpg.CheckViolationError) -> JSONResponse:
        # A table's check constraint refused the row. Routes that expect one
        # catch it themselves and say what is wrong; here the answer is
        # generic, and never the constraint's name or text.
        logger.warning(
            "database_check_failed",
            extra={
                "event": "database_check_failed",
                "constraint": getattr(exc, "constraint_name", None),
                "path": request.url.path,
            },
        )
        return error_json(
            422,
            "invalid_request",
            "The request contains a value that is not valid.",
            _request_id(request),
        )

    @app.exception_handler(asyncpg.PostgresError)
    async def _db_rule(request: Request, exc: asyncpg.PostgresError) -> JSONResponse:
        rule = DATABASE_RULES.get(getattr(exc, "sqlstate", None) or "")
        if rule is None:
            return await _unhandled(request, exc)
        status, code, message = rule
        return error_json(status, code, message, _request_id(request))

    @app.exception_handler(Exception)
    async def _unhandled(request: Request, exc: Exception) -> JSONResponse:
        logger.exception(
            "unhandled_error", extra={"event": "unhandled_error", "path": request.url.path}
        )
        return error_json(
            500,
            "internal_error",
            "Something went wrong on our side. Please try again.",
            _request_id(request),
        )


def error_responses(*statuses: int) -> dict[int | str, dict[str, Any]]:
    """OpenAPI documentation for the error statuses a route can return."""
    return {s: {"model": ErrorResponse} for s in statuses}
