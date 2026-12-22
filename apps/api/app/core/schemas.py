"""Shared request/response model bases."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import Query
from pydantic import BaseModel, ConfigDict, model_validator

NUL = "\x00"


def contains_nul(value: Any) -> bool:
    """True if any string anywhere inside a decoded JSON value holds a NUL character."""
    if isinstance(value, str):
        return NUL in value
    if isinstance(value, dict):
        return any(contains_nul(k) or contains_nul(v) for k, v in value.items())
    if isinstance(value, (list, tuple)):
        return any(contains_nul(v) for v in value)
    return False


class RequestModel(BaseModel):
    """Base for request bodies: unknown fields are rejected, strings are trimmed.

    A NUL character in any string, at any depth, is refused here: Postgres
    cannot store one in text, so letting it through would end in a database
    error instead of a plain "not valid".
    """

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    @model_validator(mode="before")
    @classmethod
    def _no_nul_characters(cls, data: Any) -> Any:
        if contains_nul(data):
            raise ValueError("text must not contain the NUL character")
        return data


class ResponseModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


MAX_PAGE_SIZE = 100

LimitParam = Annotated[int, Query(ge=1, le=MAX_PAGE_SIZE, description="Page size (max 100)")]
OffsetParam = Annotated[int, Query(ge=0, le=100_000, description="Rows to skip")]


class PageMeta(ResponseModel):
    total: int
    limit: int
    offset: int
