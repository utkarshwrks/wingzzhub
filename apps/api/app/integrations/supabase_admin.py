"""Supabase Auth admin calls. The secret key used here exists only in the API's environment."""

from __future__ import annotations

from typing import Protocol
from uuid import UUID

import httpx

from app.core.config import Settings


class AuthAdminError(Exception):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class AuthAdmin(Protocol):
    async def create_user(self, email: str, password: str, full_name: str) -> UUID: ...
    async def delete_user(self, user_id: UUID) -> None: ...
    async def set_password(self, user_id: UUID, password: str) -> None: ...
    async def set_banned(self, user_id: UUID, banned: bool) -> None: ...
    async def aclose(self) -> None: ...


class SupabaseAuthAdmin:
    def __init__(self, settings: Settings) -> None:
        key = settings.supabase_secret_key.get_secret_value()
        self._client = httpx.AsyncClient(
            base_url=f"{settings.supabase_url}/auth/v1/admin",
            headers={"apikey": key, "Authorization": f"Bearer {key}"},
            timeout=httpx.Timeout(10.0),
        )

    async def _request(
        self, method: str, path: str, json: dict[str, object] | None = None
    ) -> httpx.Response:
        try:
            response = await self._client.request(method, path, json=json)
        except httpx.HTTPError as exc:
            raise AuthAdminError("auth_unreachable") from exc
        if response.is_success:
            return response
        code = "auth_error"
        try:
            body = response.json()
            code = str(body.get("error_code") or body.get("code") or code)
        except ValueError:
            pass
        raise AuthAdminError(code)

    async def create_user(self, email: str, password: str, full_name: str) -> UUID:
        response = await self._request(
            "POST",
            "/users",
            {
                "email": email,
                "password": password,
                # The admin vouches for the address, so no confirmation email.
                "email_confirm": True,
                "user_metadata": {"full_name": full_name},
            },
        )
        return UUID(response.json()["id"])

    async def delete_user(self, user_id: UUID) -> None:
        await self._request("DELETE", f"/users/{user_id}")

    async def set_password(self, user_id: UUID, password: str) -> None:
        await self._request("PUT", f"/users/{user_id}", {"password": password})

    async def set_banned(self, user_id: UUID, banned: bool) -> None:
        # Stops new sign-ins and token refreshes at Supabase. The API also
        # rejects the account on every request, which is what ends access at once.
        await self._request(
            "PUT", f"/users/{user_id}", {"ban_duration": "876000h" if banned else "none"}
        )

    async def aclose(self) -> None:
        await self._client.aclose()
