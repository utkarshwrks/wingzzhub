"""An empty slot for one more official jobs API. Switched off.

Himalayas lists remote roles only. A second official source (for example
Adzuna's India endpoint, `https://api.adzuna.com/v1/api/jobs/in/search/1`)
would add on-site roles. It is not connected, on purpose:

- it needs the academy's own `app_id` and `app_key`;
- the owner has to read that provider's terms first (attribution, how long
  listings may be kept, whether they may be matched and re-ranked).

To connect one: write its adapter here against `SourceAdapter`, add its host
to `app.core.outbound.JOB_SOURCE_HOSTS`, return it from `registry.build`
when its keys are set, and let an admin switch the source on. The database
refuses to switch `adzuna` on until then.
"""

from __future__ import annotations

from collections.abc import AsyncIterator

from app.integrations.jobs.base import Confirmation, Page, SourceNotConnectedError


class AdzunaSlot:
    key = "adzuna"

    async def pages(self, budget: int) -> AsyncIterator[Page]:
        raise SourceNotConnectedError
        yield Page()  # pragma: no cover - makes this an async generator

    async def confirm(self, external_id: str) -> Confirmation:
        raise SourceNotConnectedError

    async def aclose(self) -> None:
        return None
