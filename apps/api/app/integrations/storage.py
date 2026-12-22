"""Cloudflare R2 (S3-compatible) object storage. Buckets are private; nothing is public.

Three kinds of call:

- presigned GET: a URL the browser can read one object from for about a minute;
- multipart upload: the browser sends a large file straight to storage in
  parts, each part to its own presigned URL, so the file never passes through
  the API and an interrupted upload continues from the parts already stored;
- housekeeping: size, first bytes (to check what a file really is) and delete.

Presigning is local arithmetic and stays synchronous. Everything that talks
to storage is `async` and runs the blocking boto3 call in a worker thread.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Literal, Protocol, TypeVar
from uuid import UUID

import asyncpg

from app.core.config import Settings

logger = logging.getLogger("wingz.storage")

T = TypeVar("T")

_MISSING_CODES = frozenset({"404", "NoSuchKey", "NotFound", "NoSuchUpload"})


class StorageError(Exception):
    """Storage refused or could not be reached. Never carries a key or a URL."""


class StorageMissingError(StorageError):
    """The object, or the multipart upload, does not exist (any more)."""


@dataclass(frozen=True)
class UploadedPart:
    part_number: int
    size_bytes: int
    etag: str


# "inline": the browser may show the file in the page (a lesson video or PDF).
# "attachment": the browser must save it, never open it in our origin's
# context (a file a student sent us).
Disposition = Literal["inline", "attachment"]


class Storage(Protocol):
    def presign_get(
        self,
        key: str,
        ttl_seconds: int,
        download_name: str | None = None,
        content_type: str | None = None,
        disposition: Disposition = "inline",
    ) -> str: ...

    def presign_upload_part(
        self, key: str, multipart_id: str, part_number: int, ttl_seconds: int, size_bytes: int
    ) -> str:
        """A URL that accepts one PUT of exactly `size_bytes` bytes for this part."""
        ...

    async def create_multipart(self, key: str, content_type: str) -> str:
        """Start a multipart upload and return its id."""
        ...

    async def list_parts(self, key: str, multipart_id: str) -> list[UploadedPart]:
        """Parts storage already holds. StorageMissingError if the upload is gone."""
        ...

    async def complete_multipart(
        self, key: str, multipart_id: str, parts: list[UploadedPart]
    ) -> None: ...

    async def abort_multipart(self, key: str, multipart_id: str) -> None:
        """Drop an unfinished upload and its parts. Not an error if it is already gone."""
        ...

    async def head(self, key: str) -> int | None:
        """Size of the object in bytes, or None if there is no such object."""
        ...

    async def read_range(self, key: str, start: int, length: int) -> bytes:
        """Up to `length` bytes of the object starting at `start`."""
        ...

    async def delete(self, key: str) -> None:
        """Remove the object. Not an error if it is already gone."""
        ...


def _safe_name(name: str) -> str:
    return "".join(c if c.isalnum() or c in "._- " else "_" for c in name)[:120]


class R2Storage:
    def __init__(self, settings: Settings, endpoint_url: str | None = None) -> None:
        import boto3  # noqa: PLC0415 - imported lazily; only needed when R2 is configured
        from botocore.config import Config  # noqa: PLC0415

        if not (
            settings.r2_account_id
            and settings.r2_access_key_id
            and settings.r2_secret_access_key
            and settings.r2_bucket
        ):
            raise ValueError("R2 is not configured")
        self._bucket = settings.r2_bucket
        self._client: Any = boto3.client(
            "s3",
            # Overridable so development can use a local S3-compatible server.
            endpoint_url=endpoint_url
            or f"https://{settings.r2_account_id}.r2.cloudflarestorage.com",
            aws_access_key_id=settings.r2_access_key_id.get_secret_value(),
            aws_secret_access_key=settings.r2_secret_access_key.get_secret_value(),
            region_name="auto",
            config=Config(
                signature_version="s3v4",
                # One fixed host for every URL (https://<endpoint>/<bucket>/<key>),
                # so the bucket's CORS rule and the web app's CSP name one origin.
                s3={"addressing_style": "path"},
                connect_timeout=5,
                read_timeout=30,
                retries={"max_attempts": 3, "mode": "standard"},
                # R2 does not implement the newer default integrity checksums.
                request_checksum_calculation="when_required",
                response_checksum_validation="when_required",
            ),
        )

    # -- presigning (no network) ---------------------------------------------

    def presign_get(
        self,
        key: str,
        ttl_seconds: int,
        download_name: str | None = None,
        content_type: str | None = None,
        disposition: Disposition = "inline",
    ) -> str:
        params: dict[str, str] = {"Bucket": self._bucket, "Key": key}
        if download_name:
            params["ResponseContentDisposition"] = (
                f'{disposition}; filename="{_safe_name(download_name)}"'
            )
        elif disposition == "attachment":
            params["ResponseContentDisposition"] = "attachment"
        if content_type:
            # The verified type, whatever the uploader's browser claimed.
            params["ResponseContentType"] = content_type
        url: str = self._client.generate_presigned_url(
            "get_object", Params=params, ExpiresIn=ttl_seconds
        )
        return url

    def presign_upload_part(
        self, key: str, multipart_id: str, part_number: int, ttl_seconds: int, size_bytes: int
    ) -> str:
        # ContentLength makes Content-Length a signed header
        # (X-Amz-SignedHeaders=content-length;host): storage accepts the PUT
        # only if its body is exactly this many bytes, so a part URL cannot be
        # used to park more data than the upload announced. The browser sets
        # Content-Length itself from the body it sends.
        # TO CONFIRM AGAINST REAL R2: this is standard SigV4 behaviour and is
        # tested here against the signer and a fake store only. Before going
        # live, PUT a body of the wrong size to a real R2 part URL and check
        # that it is refused (403 SignatureDoesNotMatch). The size check at
        # completion (uploads._assemble) stays as the second line either way.
        url: str = self._client.generate_presigned_url(
            "upload_part",
            Params={
                "Bucket": self._bucket,
                "Key": key,
                "UploadId": multipart_id,
                "PartNumber": part_number,
                "ContentLength": size_bytes,
            },
            ExpiresIn=ttl_seconds,
        )
        return url

    # -- calls to storage ------------------------------------------------------

    async def _call(self, operation: str, fn: Callable[[], T]) -> T:
        from botocore.exceptions import BotoCoreError, ClientError  # noqa: PLC0415

        try:
            return await asyncio.to_thread(fn)
        except ClientError as exc:
            code = str(exc.response.get("Error", {}).get("Code", ""))
            if code in _MISSING_CODES:
                raise StorageMissingError(operation) from None
            # The provider's message can quote the key; log the code only.
            logger.error(
                "storage_error",
                extra={"event": "storage_error", "operation": operation, "code": code},
            )
            raise StorageError(operation) from None
        except BotoCoreError as exc:
            logger.error(
                "storage_error",
                extra={
                    "event": "storage_error",
                    "operation": operation,
                    "code": type(exc).__name__,
                },
            )
            raise StorageError(operation) from None

    async def create_multipart(self, key: str, content_type: str) -> str:
        response = await self._call(
            "create_multipart",
            lambda: self._client.create_multipart_upload(
                Bucket=self._bucket, Key=key, ContentType=content_type
            ),
        )
        return str(response["UploadId"])

    async def list_parts(self, key: str, multipart_id: str) -> list[UploadedPart]:
        def run() -> list[UploadedPart]:
            parts: list[UploadedPart] = []
            marker = 0
            while True:
                page = self._client.list_parts(
                    Bucket=self._bucket,
                    Key=key,
                    UploadId=multipart_id,
                    PartNumberMarker=marker,
                    MaxParts=1000,
                )
                parts.extend(
                    UploadedPart(int(p["PartNumber"]), int(p["Size"]), str(p["ETag"]))
                    for p in page.get("Parts", [])
                )
                if not page.get("IsTruncated"):
                    return parts
                marker = int(page["NextPartNumberMarker"])

        return await self._call("list_parts", run)

    async def complete_multipart(
        self, key: str, multipart_id: str, parts: list[UploadedPart]
    ) -> None:
        await self._call(
            "complete_multipart",
            lambda: self._client.complete_multipart_upload(
                Bucket=self._bucket,
                Key=key,
                UploadId=multipart_id,
                MultipartUpload={
                    "Parts": [
                        {"ETag": p.etag, "PartNumber": p.part_number}
                        for p in sorted(parts, key=lambda p: p.part_number)
                    ]
                },
            ),
        )

    async def abort_multipart(self, key: str, multipart_id: str) -> None:
        try:
            await self._call(
                "abort_multipart",
                lambda: self._client.abort_multipart_upload(
                    Bucket=self._bucket, Key=key, UploadId=multipart_id
                ),
            )
        except StorageMissingError:
            return

    async def head(self, key: str) -> int | None:
        try:
            response = await self._call(
                "head", lambda: self._client.head_object(Bucket=self._bucket, Key=key)
            )
        except StorageMissingError:
            return None
        return int(response["ContentLength"])

    async def read_range(self, key: str, start: int, length: int) -> bytes:
        if start < 0 or length < 1:
            raise ValueError("invalid range")

        def run() -> bytes:
            response = self._client.get_object(
                Bucket=self._bucket, Key=key, Range=f"bytes={start}-{start + length - 1}"
            )
            body = response["Body"]
            try:
                data: bytes = body.read(length)
            finally:
                body.close()
            return data

        return await self._call("read_range", run)

    async def delete(self, key: str) -> None:
        try:
            await self._call(
                "delete", lambda: self._client.delete_object(Bucket=self._bucket, Key=key)
            )
        except StorageMissingError:
            return


def build_storage(settings: Settings) -> Storage | None:
    if not settings.r2_configured:
        return None
    # Optional setting (R2_ENDPOINT_URL) for a local S3-compatible server.
    endpoint_url = settings.r2_endpoint_url or None
    return R2Storage(settings, endpoint_url=endpoint_url)


# ---------------------------------------------------------------------------
# No orphans
# ---------------------------------------------------------------------------
# app.uploads is the register of every object storage was asked to accept. A
# row with status 'discarded' is an object that nothing points at any more (the
# upload was cancelled or rejected, or its lesson asset was deleted). This is
# the one routine that removes those objects and records that they are gone.
# It lives here, not in a route module, because both the uploads routes and the
# content manager need it and route modules do not import each other.

PURGE_BATCH = 500
_PURGE_CONCURRENCY = 8


async def purge_discarded_uploads(
    db: asyncpg.Connection[Any],
    storage: Storage | None,
    *,
    only: UUID | None = None,
    limit: int = PURGE_BATCH,
) -> int:
    """Delete discarded objects the caller may see, and mark each one deleted.

    Row-level security decides what "the caller may see": an admin sees every
    discarded upload, anyone else only their own. An object that storage fails
    to delete stays 'discarded' and is picked up by the next run, so this never
    raises for a storage problem. Returns how many objects were removed.
    """
    if storage is None:
        return 0
    rows = await db.fetch(
        """
        select id, storage_key, multipart_id
        from app.uploads
        where status = 'discarded' and ($1::uuid is null or id = $1)
        order by discarded_at desc nulls last
        limit $2
        """,
        only,
        limit,
    )
    if not rows:
        return 0

    gate = asyncio.Semaphore(_PURGE_CONCURRENCY)

    async def remove(row: asyncpg.Record) -> UUID | None:
        async with gate:
            try:
                if row["multipart_id"]:
                    await storage.abort_multipart(row["storage_key"], row["multipart_id"])
                await storage.delete(row["storage_key"])
            except StorageError:
                logger.warning(
                    "storage_delete_failed",
                    extra={"event": "storage_delete_failed", "upload_id": str(row["id"])},
                )
                return None
        upload_id: UUID = row["id"]
        return upload_id

    removed = [i for i in await asyncio.gather(*(remove(r) for r in rows)) if i is not None]
    for upload_id in removed:
        await db.execute("select app.mark_upload_deleted($1)", upload_id)
    return len(removed)


# ---------------------------------------------------------------------------
# Sweeping abandoned uploads without anybody pressing a button
# ---------------------------------------------------------------------------
# There is no scheduler on the free tier. Instead, ordinary admin requests
# (the dashboard overview, starting an upload) call `sweep_stale_uploads`,
# which does the work at most once per interval per API process and otherwise
# returns at once. `POST /admin/uploads/cleanup` remains for a full, manual run.

STALE_SWEEP_INTERVAL_SECONDS = 600
_STALE_SWEEP_BATCH = 50


class StaleUploadSweeper:
    """Remembers when the last sweep ran, for this process."""

    def __init__(
        self,
        interval_seconds: int = STALE_SWEEP_INTERVAL_SECONDS,
        *,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._interval = interval_seconds
        self._clock = clock
        self._last: float | None = None

    def due(self) -> bool:
        """True at most once per interval; the caller then runs the sweep."""
        now = self._clock()
        if self._last is not None and now - self._last < self._interval:
            return False
        self._last = now
        return True

    def reset(self) -> None:
        """Make the next call due."""
        self._last = None

    def mark_ran(self) -> None:
        """Start a fresh interval, as if a sweep had just run."""
        self._last = self._clock()


async def sweep_stale_uploads(
    sweeper: StaleUploadSweeper, db: asyncpg.Connection[Any], storage: Storage | None
) -> None:
    """Discard uploads abandoned for a day and remove a batch of discarded objects.

    Must be called on an admin's connection (app.discard_stale_uploads is
    admin only). Never raises and never undoes the caller's own work: it runs
    in a savepoint, and a failure is logged and left for the next run.
    """
    if storage is None or not sweeper.due():
        return
    try:
        async with db.transaction():
            await db.execute("select app.discard_stale_uploads()")
            await purge_discarded_uploads(db, storage, limit=_STALE_SWEEP_BATCH)
    except asyncpg.PostgresError:
        logger.warning("stale_upload_sweep_failed", extra={"event": "stale_upload_sweep_failed"})
