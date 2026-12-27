"""Outbound calls to job sources go to an allow-list of hosts, and nowhere else.

The API fetches from a short, fixed list of services. A URL that arrives in
job data or from a student is stored and shown as a link; it is never
fetched. `guarded_client` makes an HTTP client that enforces this at the
transport, below anything an adapter does: https only, a listed host only,
and no redirect is followed (a redirect is an address the other side chose).

The AI providers are called by their own clients, built with fixed
addresses; `tests/test_outbound.py` checks those addresses are on the same
list.
"""

from __future__ import annotations

import httpx

# Every host a job source or an AI provider is called on.
JOB_SOURCE_HOSTS: frozenset[str] = frozenset({"himalayas.app"})
AI_PROVIDER_HOSTS: frozenset[str] = frozenset({"api.groq.com", "generativelanguage.googleapis.com"})
ALLOWED_HOSTS: frozenset[str] = JOB_SOURCE_HOSTS | AI_PROVIDER_HOSTS


class HostNotAllowedError(httpx.TransportError):
    """A request was aimed at a host that is not on the list. Nothing was sent."""


def is_allowed(url: httpx.URL | str, hosts: frozenset[str] = ALLOWED_HOSTS) -> bool:
    parsed = httpx.URL(url) if isinstance(url, str) else url
    return (
        parsed.scheme == "https"
        and parsed.host in hosts
        and parsed.port in (None, 443)
        and not parsed.userinfo
    )


class _Guard(httpx.AsyncBaseTransport):
    def __init__(self, inner: httpx.AsyncBaseTransport, hosts: frozenset[str]) -> None:
        self._inner = inner
        self._hosts = hosts

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        if not is_allowed(request.url, self._hosts):
            raise HostNotAllowedError("host_not_allowed", request=request)
        return await self._inner.handle_async_request(request)

    async def aclose(self) -> None:
        await self._inner.aclose()


def guarded_client(
    hosts: frozenset[str],
    *,
    headers: dict[str, str],
    timeout_seconds: float = 10.0,
    transport: httpx.AsyncBaseTransport | None = None,
) -> httpx.AsyncClient:
    """A client that can reach `hosts` (which must be on the allow-list) only."""
    if not hosts <= ALLOWED_HOSTS:
        raise ValueError("a host is not on the allow-list")
    return httpx.AsyncClient(
        headers=headers,
        timeout=httpx.Timeout(timeout_seconds, connect=min(5.0, timeout_seconds)),
        transport=_Guard(transport or httpx.AsyncHTTPTransport(retries=0), hosts),
        follow_redirects=False,
        trust_env=False,
    )
