"""Verification of Supabase access tokens.

The token proves who the caller is and which session they are in. It is never
used to decide what they may do: roles come from the database.
"""

from __future__ import annotations

import hashlib
import time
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
    """Checks signature, expiry, audience and issuer of every token.

    A token that passed is remembered until it expires, by a hash of its text,
    so the signature (the slowest step on a small server) is checked once per
    token and not once per request. Remembering it changes nothing about who
    is let in: the same bytes were verified, expiry is still checked on every
    request, and whether the session still exists and the account is active
    is read from the database on every request (`app/auth/context.py`).
    Only tokens that passed are kept; a bad token is checked in full each time.
    """

    _ASYMMETRIC = ("ES256", "RS256")
    _LEEWAY_SECONDS = 10
    # About 1 MB at most. A token lasts an hour, so this is far more than the
    # people signed in at once.
    _MAX_REMEMBERED = 5000

    def __init__(self, settings: Settings) -> None:
        # sha256(token) -> (claims, expiry as a Unix time)
        self._verified: dict[bytes, tuple[TokenClaims, float]] = {}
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
        digest = hashlib.sha256(token.encode()).digest()
        remembered = self._verified.get(digest)
        if remembered is not None:
            if time.time() <= remembered[1] + self._LEEWAY_SECONDS:
                return remembered[0]
            del self._verified[digest]

        try:
            payload = await self._decode(token)
        except jwt.PyJWTError as exc:
            raise unauthorized("invalid_token") from exc

        if payload.get("role") != "authenticated" or payload.get("is_anonymous") is True:
            raise unauthorized("invalid_token")
        try:
            claims = TokenClaims(
                user_id=UUID(str(payload["sub"])), session_id=UUID(str(payload["session_id"]))
            )
            expires_at = float(payload["exp"])
        except (KeyError, TypeError, ValueError) as exc:
            raise unauthorized("invalid_token") from exc
        self._remember(digest, claims, expires_at)
        return claims

    def _remember(self, digest: bytes, claims: TokenClaims, expires_at: float) -> None:
        if len(self._verified) >= self._MAX_REMEMBERED:
            now = time.time()
            self._verified = {
                k: v for k, v in self._verified.items() if v[1] + self._LEEWAY_SECONDS >= now
            }
            # Still full of live tokens: let go of the oldest half.
            if len(self._verified) >= self._MAX_REMEMBERED:
                for key in list(self._verified)[: self._MAX_REMEMBERED // 2]:
                    del self._verified[key]
        self._verified[digest] = (claims, expires_at)

    async def warm(self) -> bool:
        """Fetch the signing keys now, so the first sign-in does not wait for them.

        Never raises: if the keys cannot be fetched, the first request fetches
        them as before.
        """
        if self._jwks is None:
            return True
        jwks = self._jwks

        def fetch() -> None:
            for key in jwks.get_signing_keys():
                if key.key_id:
                    jwks.get_signing_key(key.key_id)

        try:
            await anyio.to_thread.run_sync(fetch)
        except Exception:
            return False
        return True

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
            leeway=self._LEEWAY_SECONDS,
            options={"require": ["exp", "iat", "sub", "aud"]},
        )
        return decoded
