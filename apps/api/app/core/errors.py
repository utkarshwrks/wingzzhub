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
