"""Short-lived signed tokens for media links.

A token names one asset and is bound to the user and the session it was issued
to. It is useless to anyone else, and useless after it expires or after that
session ends. The storage location is never in the token.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

# What a token opens. A token issued for one purpose is refused at the other's
# door, whatever id it carries.
MediaPurpose = Literal["lesson", "submission", "mba", "writing"]


class MediaTokenError(Exception):
    pass


@dataclass(frozen=True)
class MediaGrant:
    asset_id: UUID
    user_id: UUID
    session_id: UUID
    expires_at: int
    purpose: MediaPurpose = "lesson"


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


class MediaTokenSigner:
    def __init__(self, key: str, *, clock: Callable[[], float] = time.time) -> None:
        self._key = key.encode()
        self._clock = clock

    def _sign(self, payload: bytes) -> str:
        return _b64(hmac.new(self._key, payload, hashlib.sha256).digest())

    def issue(
        self,
        asset_id: UUID,
        user_id: UUID,
        session_id: UUID,
        ttl_seconds: int,
        *,
        purpose: MediaPurpose = "lesson",
    ) -> MediaGrant:
        return MediaGrant(asset_id, user_id, session_id, int(self._clock()) + ttl_seconds, purpose)

    def encode(self, grant: MediaGrant) -> str:
        payload = json.dumps(
            {
                "a": str(grant.asset_id),
                "u": str(grant.user_id),
                "s": str(grant.session_id),
                "e": grant.expires_at,
                "p": grant.purpose,
            },
            separators=(",", ":"),
        ).encode()
        return f"{_b64(payload)}.{self._sign(payload)}"

    def decode(self, token: str, *, purpose: MediaPurpose = "lesson") -> MediaGrant:
        """The grant in a token, if it is ours, unexpired and issued for `purpose`."""
        try:
            body, signature = token.split(".")
            payload = _unb64(body)
        except ValueError as exc:
            raise MediaTokenError("malformed") from exc
        # Compared as bytes: compare_digest refuses text that is not ASCII, and
        # the signature here is whatever the caller typed.
        if not hmac.compare_digest(self._sign(payload).encode(), signature.encode()):
            raise MediaTokenError("bad signature")
        try:
            data = json.loads(payload)
            grant = MediaGrant(
                UUID(data["a"]), UUID(data["u"]), UUID(data["s"]), int(data["e"]), data["p"]
            )
        except (ValueError, KeyError, TypeError) as exc:
            raise MediaTokenError("malformed") from exc
        if grant.purpose != purpose:
            raise MediaTokenError("wrong purpose")
        if grant.expires_at <= int(self._clock()):
            raise MediaTokenError("expired")
        return grant
