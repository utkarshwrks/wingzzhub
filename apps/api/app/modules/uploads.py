"""Uploads: lesson files (admins) and resumes (students).

A file goes from the browser straight to private storage in parts, so a large
video never passes through the API, shows real progress, and continues from the
parts already stored after a dropped connection or a refresh.

What the browser is trusted with: nothing. It never chooses or learns the
object's name. The size and type it declares are only a first filter: each
part URL accepts exactly the bytes that part should have, and when the upload
is completed the API asks storage what it really holds, reads the file's own
bytes to see what it really is, and deletes it on the spot if either
disagrees with the rules. Every object is registered in `app.uploads`
before storage is asked to accept it, so a save that fails half-way can always
be found and removed.
"""

from __future__ import annotations

import codecs
import math
import struct
from datetime import datetime, timedelta
from typing import Annotated, Any, Literal
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Query, Request
from fastapi.responses import JSONResponse
from pydantic import Field, field_validator

from app.auth.context import AdminDep, Ctx, CtxDep, log_denied
from app.core.errors import (
    AppError,
    conflict,
    error_json,
    error_responses,
    forbidden,
    not_found,
    rate_limited,
    unavailable,
)
from app.core.schemas import RequestModel, ResponseModel
from app.integrations.storage import (
    Storage,
    StorageError,
    StorageMissingError,
    UploadedPart,
    purge_discarded_uploads,
    sweep_stale_uploads,
)

router = APIRouter(tags=["Uploads"])

MIB = 1024 * 1024
# Storage requires every part but the last to be at least 5 MiB. 8 MiB keeps a
# 2 GB video at 256 parts and a retry on a poor connection cheap.
PART_SIZE_BYTES = 8 * MIB
# A part URL must outlive one part's upload on a slow phone, and little more.
PART_URL_TTL_SECONDS = 600
MAX_PART_URLS_PER_CALL = 20
# Uploads not finished and attached within this time are swept away.
UPLOAD_LIFETIME = timedelta(hours=24)
SNIFF_HEAD_BYTES = 512
# A zip's table of contents sits at its end. This is enough to hold a
# document's; when it is not, the table is read again in full, up to the cap.
SNIFF_TAIL_BYTES = 64 * 1024
MAX_ZIP_DIRECTORY_BYTES = 4 * MIB

Purpose = Literal["lesson_asset", "resume", "mba_document", "prompt_image"]
FileKind = Literal["video", "audio", "pdf", "file"]
UploadStatusName = Literal["initiated", "completed", "attached", "discarded", "deleted"]


# ---------------------------------------------------------------------------
# What a file really is, from its own bytes
# ---------------------------------------------------------------------------

_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
_PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
_ZIP = "application/zip"
# Every legacy Office file (.doc, .ppt, .xls) is an OLE container, and so is an
# .msi installer. Which one it is cannot be told from a few bytes, and they are
# the usual carrier of macros, so none of them is accepted (see the upload
# rules): the sniffer names the container and no rule allows it.
_OLE = "application/x-ole-storage"
_MP4 = ("video/mp4", "audio/mp4", "audio/x-m4a")
_M4A = ("audio/mp4", "audio/x-m4a")
_UNKNOWN = "application/octet-stream"

# ISO media "brands" that share the MP4 container but are not MP4 video/audio.
_FTYP_OTHER: dict[bytes, str] = {
    b"qt  ": "video/quicktime",
    b"heic": "image/heic",
    b"heix": "image/heic",
    b"hevc": "image/heic",
    b"mif1": "image/heif",
    b"msf1": "image/heif",
    b"avif": "image/avif",
    b"avis": "image/avif",
    b"crx ": "image/x-canon-cr3",
}
_TEXT_CONTROL = frozenset(range(32)) - {9, 10, 12, 13}


def _is_text(data: bytes) -> bool:
    if not data or any(b in _TEXT_CONTROL or b == 127 for b in data):
        return False
    try:
        # Incremental, so a multi-byte character cut off at the end is fine.
        codecs.getincrementaldecoder("utf-8")().decode(data, final=False)
    except UnicodeDecodeError:
        return False
    return True


def _mpeg_audio(data: bytes) -> tuple[str, ...]:
    """MP3 or AAC (ADTS) frame header: 11 set bits, then version, layer, bitrate, rate."""
    if len(data) < 3 or data[0] != 0xFF or data[1] & 0xE0 != 0xE0:
        return ()
    layer = (data[1] >> 1) & 0b11
    if layer == 0:
        return ("audio/aac",) if data[1] & 0xF6 == 0xF0 else ()
    if data[2] >> 4 in (0, 0xF) or (data[2] >> 2) & 0b11 == 0b11:
        return ()
    return ("audio/mpeg",)


# --- zip: the real table of contents, not a search for file names -----------
_ZIP_LOCAL = b"PK\x03\x04"
_ZIP_ENTRY = b"PK\x01\x02"
_ZIP_END = b"PK\x05\x06"
_ZIP_END_SIZE = 22
_ZIP_ENTRY_SIZE = 46
_ZIP_MAX_COMMENT = 0xFFFF
# What makes a zip one of the Office documents: both entries must really be
# listed in its table of contents.
_ZIP_DOCUMENTS: tuple[tuple[str, str], ...] = (
    ("word/document.xml", _DOCX),
    ("ppt/presentation.xml", _PPTX),
    ("xl/workbook.xml", _XLSX),
)


def _zip_end(tail: bytes) -> tuple[int, int, int, int] | None:
    """The end-of-archive record in the last bytes of a file.

    Returns (where the record starts in `tail`, number of entries, size of the
    table of contents, its offset in the file), or None if there is no record
    that ends exactly where the file ends.
    """
    lowest = max(0, len(tail) - _ZIP_END_SIZE - _ZIP_MAX_COMMENT)
    at = tail.rfind(_ZIP_END, lowest)
    while at >= 0:
        if at + _ZIP_END_SIZE <= len(tail):
            disk, cd_disk, here, total, cd_size, cd_offset, comment = struct.unpack_from(
                "<HHHHIIH", tail, at + 4
            )
            if at + _ZIP_END_SIZE + comment == len(tail):
                # One disk, and not ZIP64 (whose real numbers live elsewhere):
                # no document we accept is anywhere near 4 GB or 65,535 entries.
                if disk or cd_disk or here != total or total == 0xFFFF or cd_offset == 0xFFFFFFFF:
                    return None
                return at, total, cd_size, cd_offset
        at = tail.rfind(_ZIP_END, lowest, at) if at > lowest else -1
    return None


def zip_directory_bytes(tail: bytes) -> int | None:
    """How many bytes from the end of the file hold the whole table of contents.

    None if the file's last bytes are not the end of a zip archive.
    """
    end = _zip_end(tail)
    if end is None:
        return None
    at, _, cd_size, _ = end
    return len(tail) - at + cd_size


def zip_entry_names(tail: bytes, file_size: int) -> list[str] | None:
    """The names listed in a zip's table of contents, read from the file's end.

    `tail` is the last bytes of the file and must hold the whole table. None
    means "not a well-formed zip archive" (or the table is not all in `tail`).
    """
    end = _zip_end(tail)
    if end is None:
        return None
    at, total, cd_size, cd_offset = end
    start = at - cd_size
    # The table must sit right before the end record, and where the record
    # says it is in the file.
    if start < 0 or total < 1 or cd_offset != file_size - len(tail) + start:
        return None
    names: list[str] = []
    position = start
    for _ in range(total):
        if position + _ZIP_ENTRY_SIZE > at or tail[position : position + 4] != _ZIP_ENTRY:
            return None
        flags = struct.unpack_from("<H", tail, position + 8)[0]
        name_len, extra_len, comment_len = struct.unpack_from("<HHH", tail, position + 28)
        name_end = position + _ZIP_ENTRY_SIZE + name_len
        position = name_end + extra_len + comment_len
        if position > at:
            return None
        raw = tail[name_end - name_len : name_end]
        names.append(raw.decode("utf-8" if flags & 0x800 else "cp437", errors="replace"))
    if position != at:
        return None
    return names


def _zip_document(tail: bytes, file_size: int) -> tuple[str, ...]:
    names = zip_entry_names(tail, file_size)
    if names is None:
        # Starts like a zip but is not one: not a kind of file we know.
        return ()
    listed = set(names)
    lowered = [n.lower() for n in names]
    # Macros: a .docm/.pptm/.xlsm, or one renamed to look like a plain document.
    if any(n == "vbaproject.bin" or n.endswith("/vbaproject.bin") for n in lowered):
        return (_ZIP,)
    if "[Content_Types].xml" in listed:
        for entry, content_type in _ZIP_DOCUMENTS:
            if entry in listed:
                return (content_type,)
    return (_ZIP,)


def sniff_content_types(  # noqa: PLR0911, PLR0912
    head: bytes, tail: bytes = b"", size: int | None = None
) -> tuple[str, ...]:
    """The content types these bytes can honestly be, most likely first.

    `head` is the start of the file. `tail` is its end and `size` the file's
    length; both matter only for zip-based documents, whose table of contents
    is at the end (for a small file, `tail` may be the whole file). An empty
    result means "not a kind of file we know".
    """
    if head.startswith(b"%PDF-"):
        return ("application/pdf",)
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return ("image/png",)
    if head.startswith(b"\xff\xd8\xff"):
        return ("image/jpeg",)
    if head[4:8] == b"ftyp" and len(head) >= 12:
        brand = head[8:12]
        if brand in _FTYP_OTHER:
            return (_FTYP_OTHER[brand],)
        return _M4A if brand in (b"M4A ", b"M4B ", b"M4P ") else _MP4
    if head.startswith(b"\x1a\x45\xdf\xa3"):
        return ("video/webm", "audio/webm") if b"webm" in head[:64] else ("video/x-matroska",)
    if head.startswith(b"RIFF") and head[8:12] == b"WEBP":
        return ("image/webp",)
    if head.startswith(b"RIFF") and head[8:12] == b"WAVE":
        return ("audio/wav", "audio/x-wav")
    if head.startswith(b"OggS"):
        return ("audio/ogg",)
    if head.startswith(b"ID3"):
        return ("audio/mpeg", "audio/aac")
    if head.startswith(_ZIP_LOCAL):
        end = tail or head
        return _zip_document(end, len(end) if size is None else size)
    if head.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"):
        return (_OLE,)
    audio = _mpeg_audio(head)
    if audio:
        return audio
    if _is_text(head):
        return ("text/plain",)
    return ()


# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------


class StartUpload(RequestModel):
    purpose: Purpose
    filename: str = Field(min_length=1, max_length=255)
    content_type: str = Field(min_length=3, max_length=100)
    size_bytes: int = Field(ge=1, le=5 * 1024 * MIB)
    # Lesson files only.
    asset_kind: FileKind | None = None
    lesson_id: UUID | None = None

    @field_validator("content_type")
    @classmethod
    def _plain_type(cls, value: str) -> str:
        # "video/mp4; codecs=..." -> "video/mp4"
        return value.split(";", 1)[0].strip().lower()


class UploadStarted(ResponseModel):
    upload_id: UUID
    part_size_bytes: int
    part_count: int
    max_bytes: int
    part_url_ttl_seconds: int
    # An upload that is not finished and used by then is removed.
    expires_at: datetime


class PartUrlsRequest(RequestModel):
    part_numbers: list[Annotated[int, Field(ge=1, le=10_000)]] = Field(
        min_length=1, max_length=MAX_PART_URLS_PER_CALL
    )

    @field_validator("part_numbers")
    @classmethod
    def _unique(cls, value: list[int]) -> list[int]:
        if len(set(value)) != len(value):
            raise ValueError("each part can be listed only once")
        return value


class PartUrl(ResponseModel):
    part_number: int
    # PUT exactly this many bytes of the file to `url`.
    size_bytes: int
    offset_bytes: int
    url: str


class PartUrls(ResponseModel):
    parts: list[PartUrl]
    expires_in_seconds: int


class StoredPart(ResponseModel):
    part_number: int
    size_bytes: int


class UploadState(ResponseModel):
    """Never includes where the file is stored."""

    upload_id: UUID
    purpose: Purpose
    status: UploadStatusName
    filename: str
    content_type: str
    size_bytes: int
    part_size_bytes: int
    part_count: int
    # Parts storage already holds. Send the others, then complete.
    parts: list[StoredPart]
    failure_reason: str | None
    expires_at: datetime


class UploadCompleted(ResponseModel):
    upload_id: UUID
    status: Literal["completed", "attached"]
    content_type: str
    size_bytes: int


class UploadDiscarded(ResponseModel):
    upload_id: UUID
    status: Literal["discarded", "deleted"]


class CleanupResult(ResponseModel):
    # Abandoned uploads found by this run.
    discarded: int
    # Objects removed from storage by this run.
    deleted: int
    # Still waiting (storage refused, or more than one batch). Run again.
    remaining: int


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _storage(request: Request) -> Storage:
    storage: Storage | None = request.app.state.storage
    if storage is None:
        raise unavailable("storage_not_configured", "File storage is not set up yet.")
    return storage


def _storage_down() -> AppError:
    return unavailable(
        "storage_unavailable", "File storage did not respond. Please try again in a moment."
    )


def _part_count(size_bytes: int) -> int:
    return max(1, math.ceil(size_bytes / PART_SIZE_BYTES))


def _part_size(size_bytes: int, part_number: int) -> int:
    """How many bytes part `part_number` (from 1) of a file of this size holds."""
    return min(PART_SIZE_BYTES, size_bytes - (part_number - 1) * PART_SIZE_BYTES)


_UPLOAD_SQL = """
    select id, owner_id, purpose, asset_kind, storage_key, multipart_id, original_name,
           declared_content_type, declared_size_bytes, content_type, size_bytes,
           status, failure_reason, created_at
    from app.uploads
    where id = $1
"""


async def _load(ctx: Ctx, upload_id: UUID) -> asyncpg.Record:
    # Row-level security: your own uploads, or any upload for an admin.
    row: asyncpg.Record | None = await ctx.db.fetchrow(_UPLOAD_SQL, upload_id)
    if row is None:
        raise not_found("Upload not found.")
    return row


async def _load_locked(ctx: Ctx, upload_id: UUID) -> asyncpg.Record:
    """The upload, with every other request that finishes or cancels it held back.

    "Complete" and "cancel" both talk to storage between reading the row and
    changing it. Without this, a cancel could delete the parts while a
    complete was assembling them, or a complete could mark as finished an
    object a cancel had just removed. The lock is per upload and lasts until
    this request's transaction ends; the row is read again once it is held,
    so it shows what the other request left behind.
    """
    await _load(ctx, upload_id)  # 404 first: nobody locks an upload they cannot see
    await ctx.db.execute(
        "select pg_advisory_xact_lock(hashtextextended('app.uploads:' || $1::uuid::text, 0))",
        upload_id,
    )
    return await _load(ctx, upload_id)


def _require_open(row: asyncpg.Record) -> str:
    if row["status"] != "initiated" or not row["multipart_id"]:
        raise conflict("upload_state", "This upload cannot be used. Please upload the file again.")
    multipart_id: str = row["multipart_id"]
    return multipart_id


async def _audit(ctx: Ctx, action: str, upload_id: UUID, **details: Any) -> None:
    # Staff writes are always audited. A student's own resume upload is not a
    # staff action; the uploads register itself is its record.
    if ctx.principal.role in ("admin", "trainer"):
        await ctx.audit(action, entity_type="upload", entity_id=upload_id, details=details)


_REJECTIONS: dict[str, tuple[str, str]] = {
    "too_large": ("file_size_not_allowed", "This file is too large."),
    "size_mismatch": (
        "file_size_mismatch",
        "The file that arrived is not the size that was announced. Please upload it again.",
    ),
    "type_mismatch": (
        "file_type_mismatch",
        "This file's content does not match its type. Please check the file and upload it again.",
    ),
    "type_not_allowed": ("file_type_not_allowed", "This type of file is not allowed here."),
}


async def _reject(
    request: Request, ctx: Ctx, storage: Storage, upload_id: UUID, reason: str
) -> JSONResponse:
    """The upload is already marked discarded. Remove the object and answer 422.

    The answer is returned, not raised: raising would roll the transaction
    back and forget that this object must be deleted.
    """
    await purge_discarded_uploads(ctx.db, storage, only=upload_id)
    await _audit(ctx, "upload.rejected", upload_id, reason=reason)
    code, message = _REJECTIONS.get(reason, _REJECTIONS["type_not_allowed"])
    return error_json(422, code, message, ctx.request_id)


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@router.post(
    "/uploads",
    response_model=UploadStarted,
    status_code=201,
    responses=error_responses(401, 403, 404, 422, 429, 503),
    summary="Start an upload (lesson files, MBA corner PDFs, prompt pictures, or your own resume)",
)
async def start_upload(body: StartUpload, request: Request, ctx: CtxDep) -> UploadStarted:
    """Registers the file and opens a multipart upload in storage.

    Next: ask for part URLs, PUT each part to its URL, then complete.
    """
    storage = _storage(request)
    if body.purpose == "lesson_asset" and ctx.principal.role != "admin":
        log_denied(request, "role_required", ctx.principal.user_id)
        raise forbidden()
    if body.purpose in ("mba_document", "prompt_image") and ctx.principal.role not in (
        "admin",
        "trainer",
    ):
        log_denied(request, "role_required", ctx.principal.user_id)
        raise forbidden()
    if ctx.principal.role != "admin":
        allowed, retry_after = request.app.state.sensitive_limiter.hit(
            f"upload:{ctx.principal.user_id}"
        )
        if not allowed:
            raise rate_limited(retry_after)
    else:
        # Housekeeping that needs no button: see sweep_stale_uploads.
        await sweep_stale_uploads(request.app.state.upload_sweeper, ctx.db, storage)

    # The database decides who may upload what, and names the object.
    row = await ctx.db.fetchrow(
        """
        select upload_id, storage_key, max_bytes
        from app.begin_upload($1::app.upload_purpose, $2, $3, $4, $5::app.asset_kind, $6)
        """,
        body.purpose,
        body.filename,
        body.content_type,
        body.size_bytes,
        body.asset_kind,
        body.lesson_id,
    )
    assert row is not None
    upload_id: UUID = row["upload_id"]

    try:
        multipart_id = await storage.create_multipart(row["storage_key"], body.content_type)
    except StorageError as exc:
        raise _storage_down() from exc  # rolls back: no row, and storage holds nothing
    try:
        await ctx.db.execute("select app.set_upload_multipart($1, $2)", upload_id, multipart_id)
    except BaseException:
        await _abort_quietly(storage, row["storage_key"], multipart_id)
        raise

    await _audit(ctx, "upload.started", upload_id, purpose=body.purpose, kind=body.asset_kind)
    # Starting a resume upload supersedes the caller's earlier unfinished ones.
    await purge_discarded_uploads(ctx.db, storage, limit=20)

    created_at: datetime = await ctx.db.fetchval(
        "select created_at from app.uploads where id = $1", upload_id
    )
    return UploadStarted(
        upload_id=upload_id,
        part_size_bytes=PART_SIZE_BYTES,
        part_count=_part_count(body.size_bytes),
        max_bytes=row["max_bytes"],
        part_url_ttl_seconds=PART_URL_TTL_SECONDS,
        expires_at=created_at + UPLOAD_LIFETIME,
    )


async def _abort_quietly(storage: Storage, key: str, multipart_id: str) -> None:
    try:
        await storage.abort_multipart(key, multipart_id)
    except StorageError:
        return


@router.post(
    "/uploads/{upload_id}/parts",
    response_model=PartUrls,
    responses=error_responses(401, 403, 404, 409, 422, 503),
    summary="Get short-lived URLs to send parts of the file to",
)
async def create_part_urls(
    upload_id: UUID, body: PartUrlsRequest, request: Request, ctx: CtxDep
) -> PartUrls:
    """Each URL accepts one PUT of that part's bytes, straight to storage."""
    storage = _storage(request)
    row = await _load(ctx, upload_id)
    multipart_id = _require_open(row)
    size: int = row["declared_size_bytes"]
    count = _part_count(size)
    if any(n > count for n in body.part_numbers):
        raise AppError(422, "invalid_request", f"This upload has {count} part(s).")
    return PartUrls(
        parts=[
            PartUrl(
                part_number=n,
                size_bytes=_part_size(size, n),
                offset_bytes=(n - 1) * PART_SIZE_BYTES,
                # Signed for exactly this part's size: storage refuses a
                # body of any other length.
                url=storage.presign_upload_part(
                    row["storage_key"], multipart_id, n, PART_URL_TTL_SECONDS, _part_size(size, n)
                ),
            )
            for n in sorted(body.part_numbers)
        ],
        expires_in_seconds=PART_URL_TTL_SECONDS,
    )


@router.get(
    "/uploads/{upload_id}",
    response_model=UploadState,
    responses=error_responses(401, 403, 404, 422, 503),
    summary="An upload's status and the parts storage already has (to resume)",
)
async def get_upload(upload_id: UUID, request: Request, ctx: CtxDep) -> UploadState:
    storage = _storage(request)
    row = await _load(ctx, upload_id)
    parts: list[UploadedPart] = []
    if row["status"] == "initiated" and row["multipart_id"]:
        try:
            parts = await storage.list_parts(row["storage_key"], row["multipart_id"])
        except StorageMissingError:
            parts = []
        except StorageError as exc:
            raise _storage_down() from exc
    size: int = row["declared_size_bytes"]
    return UploadState(
        upload_id=row["id"],
        purpose=row["purpose"],
        status=row["status"],
        filename=row["original_name"],
        content_type=row["content_type"] or row["declared_content_type"],
        size_bytes=size,
        part_size_bytes=PART_SIZE_BYTES,
        part_count=_part_count(size),
        parts=[
            StoredPart(part_number=p.part_number, size_bytes=p.size_bytes)
            for p in sorted(parts, key=lambda p: p.part_number)
        ],
        failure_reason=row["failure_reason"],
        expires_at=row["created_at"] + UPLOAD_LIFETIME,
    )


async def _assemble(storage: Storage, row: asyncpg.Record) -> str | None:
    """Turn the stored parts into the object. Returns a rejection reason, or None.

    The parts are the ones storage reports, never a list from the browser.
    """
    size: int = row["declared_size_bytes"]
    key: str = row["storage_key"]
    try:
        parts = await storage.list_parts(key, row["multipart_id"])
    except StorageMissingError:
        # Already assembled by an earlier call whose answer was lost.
        return None
    by_number = {p.part_number: p for p in parts}
    count = _part_count(size)
    # Checked before assembling, so an oversized object never comes to exist.
    if any(n > count or p.size_bytes != _part_size(size, n) for n, p in by_number.items()):
        return "size_mismatch"
    missing = count - len(by_number)
    if missing:
        raise AppError(
            409,
            "upload_incomplete",
            f"{missing} of {count} part(s) have not arrived yet. Send them, then try again.",
        )
    await storage.complete_multipart(key, row["multipart_id"], parts)
    return None


async def _inspect(storage: Storage, key: str) -> tuple[int, tuple[str, ...]]:
    """What storage really holds: its size, and what its bytes say it is."""
    size = await storage.head(key)
    if not size:
        return 0, ()
    head = await storage.read_range(key, 0, min(SNIFF_HEAD_BYTES, size))
    tail = b""
    if head.startswith(_ZIP_LOCAL):
        length = min(SNIFF_TAIL_BYTES, size)
        tail = await storage.read_range(key, size - length, length)
        # A document with very many entries: fetch its whole table of contents.
        needed = zip_directory_bytes(tail)
        if needed is not None and length < needed <= min(MAX_ZIP_DIRECTORY_BYTES, size):
            tail = await storage.read_range(key, size - needed, needed)
    return size, sniff_content_types(head, tail, size)


@router.post(
    "/uploads/{upload_id}/complete",
    response_model=UploadCompleted,
    responses=error_responses(401, 403, 404, 409, 422, 503),
    summary="Finish an upload: the file is assembled, measured and checked",
)
async def complete_upload(
    upload_id: UUID, request: Request, ctx: CtxDep
) -> UploadCompleted | JSONResponse:
    """A file that is not the size or the type it claimed is deleted at once (422)."""
    storage = _storage(request)
    row = await _load_locked(ctx, upload_id)
    if row["status"] in ("completed", "attached"):
        return UploadCompleted(
            upload_id=upload_id,
            status=row["status"],
            content_type=row["content_type"],
            size_bytes=row["size_bytes"],
        )
    _require_open(row)

    declared: str = row["declared_content_type"]
    real_size = 0
    real_types: tuple[str, ...] = ()
    try:
        reason = await _assemble(storage, row)
        if reason is None:
            real_size, real_types = await _inspect(storage, row["storage_key"])
    except StorageError as exc:
        raise _storage_down() from exc

    if reason is None and real_types and declared not in real_types:
        # A real file of a known kind, but not the kind it was announced as.
        # If that kind is not allowed here at all, say that instead.
        allowed = await ctx.db.fetchval(
            """
            select $2 = any (r.content_types) from app.upload_rules r
            where r.rule_key = app.upload_rule_key($1::app.upload_purpose, $3::app.asset_kind)
            """,
            row["purpose"],
            real_types[0],
            row["asset_kind"],
        )
        reason = "type_mismatch" if allowed else "type_not_allowed"
    if reason is not None:
        await ctx.db.execute("select app.discard_upload($1, $2)", upload_id, reason)
        return await _reject(request, ctx, storage, upload_id, reason)

    verified = declared if real_types else _UNKNOWN
    status = await ctx.db.fetchval(
        "select app.complete_upload($1, $2, $3)", upload_id, real_size, verified
    )
    if status != "completed":
        reason = await ctx.db.fetchval(
            "select failure_reason from app.uploads where id = $1", upload_id
        )
        return await _reject(request, ctx, storage, upload_id, reason or "type_not_allowed")

    await _audit(ctx, "upload.completed", upload_id, size_bytes=real_size)
    return UploadCompleted(
        upload_id=upload_id, status="completed", content_type=verified, size_bytes=real_size
    )


@router.delete(
    "/uploads/{upload_id}",
    response_model=UploadDiscarded,
    responses=error_responses(401, 403, 404, 409, 422, 503),
    summary="Cancel an upload and remove what was sent",
)
async def discard_upload(upload_id: UUID, request: Request, ctx: CtxDep) -> UploadDiscarded:
    """An upload that is already in use (attached) cannot be cancelled: 409."""
    storage = _storage(request)
    await _load_locked(ctx, upload_id)
    await ctx.db.execute("select app.discard_upload($1, 'cancelled')", upload_id)
    await purge_discarded_uploads(ctx.db, storage, only=upload_id)
    await _audit(ctx, "upload.discarded", upload_id)
    # While here, clear anything else of the caller's that is waiting.
    await purge_discarded_uploads(ctx.db, storage, limit=20)
    status = await ctx.db.fetchval("select status from app.uploads where id = $1", upload_id)
    return UploadDiscarded(upload_id=upload_id, status=status)


@router.post(
    "/admin/uploads/cleanup",
    response_model=CleanupResult,
    responses=error_responses(401, 403, 422, 503),
    summary="Remove abandoned uploads and files nothing points at any more",
)
async def cleanup_uploads(
    request: Request,
    ctx: AdminDep,
    older_than_hours: Annotated[
        int, Query(ge=1, le=720, description="Uploads started longer ago than this are abandoned")
    ] = 24,
) -> CleanupResult:
    """Safe to run at any time, and as often as wanted.

    Uploads younger than an hour are never touched, so a large upload in
    progress is safe.
    """
    storage = _storage(request)
    discarded: int = await ctx.db.fetchval(
        "select app.discard_stale_uploads(make_interval(hours => $1))", older_than_hours
    )
    deleted = await purge_discarded_uploads(ctx.db, storage)
    remaining: int = await ctx.db.fetchval(
        "select count(*) from app.uploads where status = 'discarded'"
    )
    await ctx.audit(
        "uploads.cleanup",
        entity_type="upload",
        details={"discarded": discarded, "deleted": deleted, "remaining": remaining},
    )
    return CleanupResult(discarded=discarded, deleted=deleted, remaining=remaining)
