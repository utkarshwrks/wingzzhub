"""Verification of Supabase access tokens.

The token proves who the caller is and which session they are in. It is never
used to decide what they may do: roles come from the database.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from uuid import UUID

import anyio
import jwt

from app.core.config import Settings
from app.core.errors import AppError, unauthorized


@dataclass(frozen=True)
class TokenClaims:
    user_id: UUID
    session_id: UUID


class TokenVerifier:
    """Checks signature, expiry, audience and issuer of every token."""

    _ASYMMETRIC = ("ES256", "RS256")

    def __init__(self, settings: Settings) -> None:
        self._audience = settings.supabase_jwt_audience
        self._issuer = settings.jwt_issuer
        self._secret = (
            settings.supabase_jwt_secret.get_secret_value()
            if settings.supabase_jwt_secret
            else None
        )
        self._jwks = (
            None
            if self._secret
            else jwt.PyJWKClient(
                f"{settings.jwt_issuer}/.well-known/jwks.json",
                cache_keys=True,
                lifespan=600,
                timeout=5,
            )
        )

    async def verify(self, token: str) -> TokenClaims:
        try:
            payload = await self._decode(token)
        except jwt.PyJWTError as exc:
            raise unauthorized("invalid_token") from exc

        if payload.get("role") != "authenticated" or payload.get("is_anonymous") is True:
            raise unauthorized("invalid_token")
        try:
            return TokenClaims(
                user_id=UUID(str(payload["sub"])), session_id=UUID(str(payload["session_id"]))
            )
        except (KeyError, ValueError) as exc:
            raise unauthorized("invalid_token") from exc

    async def _decode(self, token: str) -> dict[str, Any]:
        if self._secret is not None:
            key: Any = self._secret
            algorithms: tuple[str, ...] = ("HS256",)
        else:
            if self._jwks is None:  # pragma: no cover - guarded by __init__
                raise AppError(500, "internal_error", "Token verification is not configured.")
            # The key lookup may do a blocking HTTP request on a cache miss.
            signing_key = await anyio.to_thread.run_sync(self._jwks.get_signing_key_from_jwt, token)
            key = signing_key.key
            algorithms = self._ASYMMETRIC
        decoded: dict[str, Any] = jwt.decode(
            token,
            key,
            algorithms=list(algorithms),
            audience=self._audience,
            issuer=self._issuer,
            leeway=10,
            options={"require": ["exp", "iat", "sub", "aud"]},
        )
        return decoded
