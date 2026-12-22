"""Cloudflare R2 (S3-compatible) presigned URLs. Buckets are private; nothing is public."""

from __future__ import annotations

from typing import Any, Protocol

from app.core.config import Settings


class Storage(Protocol):
    def presign_get(self, key: str, ttl_seconds: int, download_name: str | None = None) -> str: ...


class R2Storage:
    def __init__(self, settings: Settings) -> None:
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
            endpoint_url=f"https://{settings.r2_account_id}.r2.cloudflarestorage.com",
            aws_access_key_id=settings.r2_access_key_id.get_secret_value(),
            aws_secret_access_key=settings.r2_secret_access_key.get_secret_value(),
            region_name="auto",
            config=Config(signature_version="s3v4"),
        )

    def presign_get(self, key: str, ttl_seconds: int, download_name: str | None = None) -> str:
        params: dict[str, str] = {"Bucket": self._bucket, "Key": key}
        if download_name:
            safe = "".join(c if c.isalnum() or c in "._- " else "_" for c in download_name)[:120]
            params["ResponseContentDisposition"] = f'inline; filename="{safe}"'
        url: str = self._client.generate_presigned_url(
            "get_object", Params=params, ExpiresIn=ttl_seconds
        )
        return url


def build_storage(settings: Settings) -> Storage | None:
    return R2Storage(settings) if settings.r2_configured else None
