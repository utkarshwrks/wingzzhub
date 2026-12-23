"""Backup files: their format, their encryption, where they are kept and for how long.

Nothing here talks to the database. `scripts.backup_db` writes a backup with
`BackupWriter`, `scripts.restore_db` reads it back with `read_frames`.

The file (.wzbak)
-----------------
Three layers, from the inside out:

1. Frames. A frame is one kind byte, a four-byte big-endian length and the
   payload. In order: one header (H, JSON), then for every table a table
   frame (T, JSON: schema, name, columns), any number of data frames (D, the
   bytes of `COPY ... TO STDOUT (FORMAT csv)`) and an end frame (E, JSON: row
   count, byte count, SHA-256 of the data), and last the manifest (M, JSON:
   everything above in one place). A file without its manifest is incomplete.
2. gzip (zlib, standard library).
3. Authenticated encryption in chunks: AES-256-GCM, 64 KiB of plaintext per
   chunk, each chunk with its own nonce and tag. This is the STREAM
   construction of Hoang, Reyhanitabar, Rogaway and Vizar ("Online
   authenticated-encryption and its nonce-reuse misuse-resistance", 2015),
   the one Tink's AES-GCM-HKDF streaming and `age` use. The nonce of a chunk
   is a random 7-byte prefix, a 4-byte chunk counter and one byte that is 1
   for the last chunk only, so chunks cannot be reordered, dropped, repeated
   or cut off at the end without the tag check failing. The key of a file is
   derived from the backup key and a random 16-byte salt with HKDF-SHA256, so
   no two files are encrypted under the same key. The file starts with a
   plain 29-byte prefix (magic, salt, nonce prefix), which is authenticated
   with every chunk.

The primitives come from the `cryptography` package (already installed for
PyJWT); nothing is hand-rolled below the chunk framing described above.
"""

from __future__ import annotations

import base64
import binascii
import datetime as dt
import hashlib
import json
import re
import secrets
import struct
import zlib
from collections.abc import Callable, Iterable, Iterator, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, BinaryIO, Protocol

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

FORMAT_VERSION = 1
MAGIC = b"WZBAK\x01"
SALT_BYTES = 16
NONCE_PREFIX_BYTES = 7
PREFIX_BYTES = len(MAGIC) + SALT_BYTES + NONCE_PREFIX_BYTES
CHUNK_BYTES = 64 * 1024
TAG_BYTES = 16
KEY_BYTES = 32
_HKDF_INFO = b"wingzhub database backup v1"
_MAX_CHUNKS = 2**32

FRAME_HEADER = b"H"
FRAME_TABLE = b"T"
FRAME_DATA = b"D"
FRAME_END = b"E"
FRAME_MANIFEST = b"M"
_FRAME_KINDS = frozenset({FRAME_HEADER, FRAME_TABLE, FRAME_DATA, FRAME_END, FRAME_MANIFEST})
_FRAME_HEAD = struct.Struct(">cI")

BACKUP_PREFIX = "backups/"
# backups/2026/12/23/20261223T020000Z-20261225000206-1a2b3c4d.wzbak
_KEY_PATTERN = re.compile(
    r"^backups/(\d{4})/(\d{2})/(\d{2})/"
    r"(\d{8}T\d{6}Z)-(\d{14}|none)-([0-9a-f]{8})\.wzbak$"
)
_STAMP = "%Y%m%dT%H%M%SZ"


class BackupError(Exception):
    """A backup could not be written, read or trusted. The message is safe to print."""


class BackupKeyError(BackupError):
    """BACKUP_ENCRYPTION_KEY is missing or is not a 32-byte key."""


class BackupAuthenticationError(BackupError):
    """The file does not decrypt: wrong key, changed bytes or a cut-off file."""


# ---------------------------------------------------------------------------
# The key
# ---------------------------------------------------------------------------


def generate_key() -> str:
    """A new backup key: 32 random bytes as URL-safe base64."""
    return base64.urlsafe_b64encode(secrets.token_bytes(KEY_BYTES)).decode("ascii")


def parse_key(text: str | None) -> bytes:
    """The 32 key bytes from BACKUP_ENCRYPTION_KEY (base64 or 64 hex digits).

    A passphrase is refused: the key must be random, so no slow password
    hashing is needed and none is done.
    """
    value = (text or "").strip()
    if not value:
        raise BackupKeyError("BACKUP_ENCRYPTION_KEY is not set.")
    raw: bytes | None = None
    if re.fullmatch(r"[0-9a-fA-F]{64}", value):
        raw = bytes.fromhex(value)
    else:
        try:
            raw = base64.b64decode(
                value.replace("-", "+").replace("_", "/") + "=" * (-len(value) % 4),
                validate=True,
            )
        except (binascii.Error, ValueError):
            raw = None
    if raw is None or len(raw) != KEY_BYTES:
        raise BackupKeyError(
            "BACKUP_ENCRYPTION_KEY must be 32 random bytes, as base64 or 64 hex digits. "
            "Make one with: uv run python -m scripts.backup_db --generate-key"
        )
    return raw


def _file_key(key: bytes, salt: bytes) -> AESGCM:
    derived = HKDF(algorithm=hashes.SHA256(), length=KEY_BYTES, salt=salt, info=_HKDF_INFO).derive(
        key
    )
    return AESGCM(derived)


def _nonce(prefix: bytes, counter: int, last: bool) -> bytes:
    return prefix + counter.to_bytes(4, "big") + (b"\x01" if last else b"\x00")


# ---------------------------------------------------------------------------
# Encryption layer
# ---------------------------------------------------------------------------


class _EncryptingSink:
    """Encrypts what it is given in chunks and writes it to `out`.

    One full chunk is always held back, because only `close` knows which
    chunk is the last one.
    """

    def __init__(self, out: BinaryIO, key: bytes) -> None:
        salt = secrets.token_bytes(SALT_BYTES)
        self._nonce_prefix = secrets.token_bytes(NONCE_PREFIX_BYTES)
        self._prefix = MAGIC + salt + self._nonce_prefix
        self._aead = _file_key(key, salt)
        self._out = out
        self._buffer = bytearray()
        self._counter = 0
        self._digest = hashlib.sha256()
        self.size = 0
        self._emit(self._prefix)

    def _emit(self, data: bytes) -> None:
        self._out.write(data)
        self._digest.update(data)
        self.size += len(data)

    def _seal(self, plaintext: bytes, last: bool) -> None:
        if self._counter >= _MAX_CHUNKS:
            raise BackupError("The backup is too large for this format.")
        nonce = _nonce(self._nonce_prefix, self._counter, last)
        self._emit(self._aead.encrypt(nonce, plaintext, self._prefix))
        self._counter += 1

    def write(self, data: bytes) -> None:
        self._buffer += data
        while len(self._buffer) > CHUNK_BYTES:
            self._seal(bytes(self._buffer[:CHUNK_BYTES]), last=False)
            del self._buffer[:CHUNK_BYTES]

    def close(self) -> str:
        """Seal the last chunk. Returns the SHA-256 of the whole encrypted file."""
        self._seal(bytes(self._buffer), last=True)
        self._buffer.clear()
        return self._digest.hexdigest()


def _decrypt_chunks(source: BinaryIO, key: bytes) -> Iterator[bytes]:
    prefix = source.read(PREFIX_BYTES)
    if len(prefix) != PREFIX_BYTES or not prefix.startswith(MAGIC):
        raise BackupError("This is not a WINGZHub backup file, or it is cut off at the start.")
    salt = prefix[len(MAGIC) : len(MAGIC) + SALT_BYTES]
    nonce_prefix = prefix[len(MAGIC) + SALT_BYTES :]
    aead = _file_key(key, salt)
    sealed_bytes = CHUNK_BYTES + TAG_BYTES
    counter = 0
    current = source.read(sealed_bytes)
    while True:
        following = source.read(sealed_bytes)
        last = not following
        try:
            yield aead.decrypt(_nonce(nonce_prefix, counter, last), current, prefix)
        except InvalidTag:
            raise BackupAuthenticationError(
                "The backup does not decrypt: the key is wrong, or the file was changed "
                "or is incomplete. Nothing was restored."
            ) from None
        if last:
            return
        current = following
        counter += 1


# ---------------------------------------------------------------------------
# Writing and reading a backup file
# ---------------------------------------------------------------------------


@dataclass
class TableSummary:
    schema: str
    name: str
    columns: list[str]
    rows: int
    bytes: int
    sha256: str

    @property
    def qualified(self) -> str:
        return f"{self.schema}.{self.name}"

    def as_json(self) -> dict[str, Any]:
        return {
            "schema": self.schema,
            "name": self.name,
            "columns": self.columns,
            "rows": self.rows,
            "bytes": self.bytes,
            "sha256": self.sha256,
        }

    @classmethod
    def from_json(cls, value: Mapping[str, Any]) -> TableSummary:
        return cls(
            schema=str(value["schema"]),
            name=str(value["name"]),
            columns=[str(c) for c in value["columns"]],
            rows=int(value["rows"]),
            bytes=int(value["bytes"]),
            sha256=str(value["sha256"]),
        )


def _dumps(value: Mapping[str, Any]) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode("utf-8")


class BackupWriter:
    """Writes one backup file. Call `header`, then for each table `begin_table`,
    `data`..., `end_table`, and finally `finish`."""

    def __init__(self, path: Path, key: bytes) -> None:
        self._file = path.open("wb")
        self._sink = _EncryptingSink(self._file, key)
        self._gzip = zlib.compressobj(6, zlib.DEFLATED, 31)
        self._header: dict[str, Any] = {}
        self._tables: list[TableSummary] = []
        self._open: tuple[str, str, list[str]] | None = None
        self._digest = hashlib.sha256()
        self._bytes = 0

    def _frame(self, kind: bytes, payload: bytes) -> None:
        self._sink.write(self._gzip.compress(_FRAME_HEAD.pack(kind, len(payload)) + payload))

    def header(self, header: Mapping[str, Any]) -> None:
        self._header = {"format": FORMAT_VERSION, **header}
        self._frame(FRAME_HEADER, _dumps(self._header))

    def begin_table(self, schema: str, name: str, columns: list[str]) -> None:
        self._open = (schema, name, columns)
        self._digest = hashlib.sha256()
        self._bytes = 0
        self._frame(FRAME_TABLE, _dumps({"schema": schema, "name": name, "columns": columns}))

    def data(self, chunk: bytes) -> None:
        self._digest.update(chunk)
        self._bytes += len(chunk)
        self._frame(FRAME_DATA, chunk)

    def end_table(self, rows: int) -> TableSummary:
        if self._open is None:
            raise BackupError("end_table without begin_table")
        schema, name, columns = self._open
        self._open = None
        summary = TableSummary(schema, name, columns, rows, self._bytes, self._digest.hexdigest())
        self._tables.append(summary)
        self._frame(
            FRAME_END, _dumps({"rows": rows, "bytes": summary.bytes, "sha256": summary.sha256})
        )
        return summary

    def finish(self) -> tuple[dict[str, Any], int, str]:
        """Write the manifest and close. Returns (manifest, file size, file SHA-256)."""
        manifest = {**self._header, "tables": [t.as_json() for t in self._tables]}
        self._frame(FRAME_MANIFEST, _dumps(manifest))
        self._sink.write(self._gzip.flush())
        sha256 = self._sink.close()
        self._file.close()
        return manifest, self._sink.size, sha256

    def abort(self) -> None:
        self._file.close()


def read_frames(path: Path, key: bytes) -> Iterator[tuple[bytes, bytes]]:
    """Decrypt and unpack a backup file, one frame at a time.

    Raises BackupAuthenticationError as soon as a chunk fails its check, and
    BackupError if the content is not a complete sequence of frames.
    """
    gunzip = zlib.decompressobj(31)
    pending = bytearray()
    with path.open("rb") as source:
        for chunk in _decrypt_chunks(source, key):
            try:
                pending += gunzip.decompress(chunk)
            except zlib.error:
                raise BackupError("The backup is damaged: it does not decompress.") from None
            while len(pending) >= _FRAME_HEAD.size:
                kind, length = _FRAME_HEAD.unpack_from(pending)
                if kind not in _FRAME_KINDS:
                    raise BackupError("The backup is damaged: unknown content.")
                if len(pending) < _FRAME_HEAD.size + length:
                    break
                payload = bytes(pending[_FRAME_HEAD.size : _FRAME_HEAD.size + length])
                del pending[: _FRAME_HEAD.size + length]
                yield kind, payload
    if pending or not gunzip.eof:
        raise BackupError("The backup is incomplete.")


@dataclass
class VerifiedBackup:
    manifest: dict[str, Any]
    tables: list[TableSummary] = field(default_factory=list)

    @property
    def migration_version(self) -> str | None:
        version = self.manifest.get("migration_version")
        return str(version) if version else None


def _json(payload: bytes) -> dict[str, Any]:
    try:
        value = json.loads(payload)
    except ValueError:
        raise BackupError("The backup is damaged: unreadable description.") from None
    if not isinstance(value, dict):
        raise BackupError("The backup is damaged: unreadable description.")
    return value


def verify_file(path: Path, key: bytes) -> VerifiedBackup:  # noqa: PLR0912 - one branch per kind of frame
    """Read the whole file without a database and check it against its manifest.

    Every chunk must authenticate, every table's data must hash to what its
    end frame and the manifest say, and the manifest must be the last frame.
    """
    header: dict[str, Any] | None = None
    manifest: dict[str, Any] | None = None
    seen: list[TableSummary] = []
    current: dict[str, Any] | None = None
    digest = hashlib.sha256()
    size = 0
    for kind, payload in read_frames(path, key):
        if manifest is not None:
            raise BackupError("The backup is damaged: content after the manifest.")
        if kind == FRAME_HEADER:
            if header is not None:
                raise BackupError("The backup is damaged: two headers.")
            header = _json(payload)
            if header.get("format") != FORMAT_VERSION:
                raise BackupError("This backup was written in a format this script cannot read.")
        elif header is None:
            raise BackupError("The backup is damaged: it does not start with a header.")
        elif kind == FRAME_TABLE:
            if current is not None:
                raise BackupError("The backup is damaged: a table was not closed.")
            current = _json(payload)
            digest = hashlib.sha256()
            size = 0
        elif kind == FRAME_DATA:
            if current is None:
                raise BackupError("The backup is damaged: data outside a table.")
            digest.update(payload)
            size += len(payload)
        elif kind == FRAME_END:
            if current is None:
                raise BackupError("The backup is damaged: a table end without a table.")
            end = _json(payload)
            if end.get("sha256") != digest.hexdigest() or end.get("bytes") != size:
                raise BackupError(
                    f"The backup is damaged: the data of {current.get('schema')}."
                    f"{current.get('name')} does not match its checksum."
                )
            seen.append(TableSummary.from_json({**current, **end}))
            current = None
        else:
            if current is not None:
                raise BackupError("The backup is damaged: a table was not closed.")
            manifest = _json(payload)
    if manifest is None:
        raise BackupError("The backup is incomplete: it has no manifest.")
    listed = [TableSummary.from_json(t) for t in manifest.get("tables", [])]
    if [t.as_json() for t in listed] != [t.as_json() for t in seen]:
        raise BackupError("The backup is damaged: its manifest does not match its content.")
    return VerifiedBackup(manifest=manifest, tables=listed)


def sha256_of_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        while block := source.read(1024 * 1024):
            digest.update(block)
    return digest.hexdigest()


# ---------------------------------------------------------------------------
# Names and retention
# ---------------------------------------------------------------------------


def backup_key(now: dt.datetime, migration_version: str | None, suffix: str | None = None) -> str:
    """backups/YYYY/MM/DD/<UTC timestamp>-<migration version>-<random>.wzbak"""
    moment = now.astimezone(dt.UTC)
    version = migration_version if migration_version else "none"
    key = (
        f"{BACKUP_PREFIX}{moment:%Y/%m/%d}/{moment.strftime(_STAMP)}-{version}-"
        f"{suffix or secrets.token_hex(4)}.wzbak"
    )
    if parse_backup_key(key) is None:
        raise BackupError("The backup could not be named: unexpected migration version.")
    return key


def parse_backup_key(key: str) -> dt.datetime | None:
    """When the backup with this object key was taken, or None if the key is
    not exactly a name this module produces (such objects are never deleted)."""
    match = _KEY_PATTERN.match(key)
    if not match:
        return None
    try:
        taken = dt.datetime.strptime(match.group(4), _STAMP).replace(tzinfo=dt.UTC)
    except ValueError:
        return None
    if f"{taken:%Y}" != match.group(1) or f"{taken:%m}" != match.group(2):
        return None
    if f"{taken:%d}" != match.group(3):
        return None
    return taken


# A backup stamped later than this far ahead of the clock is not one of ours.
_CLOCK_TOLERANCE = dt.timedelta(minutes=10)


@dataclass(frozen=True)
class RetentionPolicy:
    """Newest backup of each day for `daily_days` days, of each week (Monday to
    Sunday) for `weekly_weeks` weeks, of each month for `monthly_months` months.

    The `keep_recent` newest backups are kept whatever the calendar says. A UTC
    day holding more than `max_per_day` backups is more than the schedule (one
    a day, plus the odd run by hand) can have produced: nothing is deleted
    until a person has looked.
    """

    daily_days: int = 14
    weekly_weeks: int = 8
    monthly_months: int = 6
    keep_recent: int = 3
    max_per_day: int = 6

    def __post_init__(self) -> None:
        if self.daily_days < 1 or self.weekly_weeks < 0 or self.monthly_months < 0:
            raise BackupError("Retention must keep at least one day of backups.")
        if self.keep_recent < 1 or self.max_per_day < 1:
            raise BackupError("Retention must keep at least one recent backup.")

    @classmethod
    def from_env(cls, env: Mapping[str, str]) -> RetentionPolicy:
        def number(name: str, default: int) -> int:
            raw = env.get(name, "").strip()
            if not raw:
                return default
            if not raw.isdigit():
                raise BackupError(f"{name} must be a whole number.")
            return int(raw)

        return cls(
            daily_days=number("BACKUP_KEEP_DAILY_DAYS", 14),
            weekly_weeks=number("BACKUP_KEEP_WEEKLY_WEEKS", 8),
            monthly_months=number("BACKUP_KEEP_MONTHLY_MONTHS", 6),
            keep_recent=number("BACKUP_KEEP_RECENT", 3),
            max_per_day=number("BACKUP_MAX_PER_DAY", 6),
        )


@dataclass
class RetentionPlan:
    keep: list[str]
    delete: list[str]
    ignored: list[str]
    # Why nothing may be deleted. Sentences that are safe to print: counts, no names.
    problems: list[str] = field(default_factory=list)
    # The objects the problems are about, for a person to look at.
    suspects: list[str] = field(default_factory=list)

    def refuse(self, problem: str, suspects: Iterable[str]) -> None:
        """Record a problem. From then on the plan deletes nothing."""
        self.problems.append(problem)
        self.suspects = sorted({*self.suspects, *suspects})
        self.keep = sorted({*self.keep, *self.delete})
        self.delete = []


def plan_retention(
    keys: Iterable[str],
    now: dt.datetime,
    policy: RetentionPolicy,
    protect: Iterable[str] = (),
) -> RetentionPlan:
    """Decide which backups to keep. Pure: nothing is deleted here.

    Kept: the newest backup of every UTC day in the last `daily_days` days,
    the newest of every week in the last `weekly_weeks` weeks, the newest of
    every month in the last `monthly_months` months, the `keep_recent` newest
    backups of all, and every key in `protect`.

    The names in a bucket are not proof of anything: whoever can write to it
    can plant an object named like a newer backup, and "the newest of the day
    wins" would then delete the real one. So the plan deletes nothing at all,
    and says why in `problems`, when the listing holds anything this module
    would not have produced: an object under backups/ that is not exactly a
    backup name, a backup dated in the future, or more backups in one day
    than `max_per_day`.
    """
    moment = now.astimezone(dt.UTC)
    today = moment.date()
    this_week = today - dt.timedelta(days=today.weekday())
    protected = set(protect)
    dated: list[tuple[dt.datetime, str]] = []
    ignored: list[str] = []
    for key in sorted(set(keys)):
        taken = parse_backup_key(key)
        if taken is None:
            ignored.append(key)
        else:
            dated.append((taken, key))
    dated.sort()

    keep: set[str] = set()
    newest_of: dict[tuple[str, Any], str] = {}
    per_day: dict[dt.date, list[str]] = {}
    future: list[str] = []
    for taken, key in dated:  # oldest first, so the newest of a bucket wins
        day = taken.date()
        per_day.setdefault(day, []).append(key)
        if taken > moment + _CLOCK_TOLERANCE:
            future.append(key)
        if key in protected:
            keep.add(key)
            continue
        if (today - day).days < policy.daily_days:
            newest_of["day", day] = key
        week = day - dt.timedelta(days=day.weekday())
        if (this_week - week).days < 7 * policy.weekly_weeks:
            newest_of["week", week] = key
        months_ago = (today.year - day.year) * 12 + today.month - day.month
        if months_ago < policy.monthly_months:
            newest_of["month", (day.year, day.month)] = key
    keep.update(newest_of.values())
    keep.update(key for _, key in dated[-policy.keep_recent :])
    plan = RetentionPlan(
        keep=[key for _, key in dated if key in keep],
        delete=[key for _, key in dated if key not in keep],
        ignored=ignored,
    )

    if ignored:
        plan.refuse(f"{len(ignored)} objects under backups/ do not have a backup name", ignored)
    if future:
        plan.refuse(f"{len(future)} backups are dated in the future", future)
    crowded = {day: found for day, found in per_day.items() if len(found) > policy.max_per_day}
    if crowded:
        plan.refuse(
            f"{len(crowded)} days hold more than {policy.max_per_day} backups each",
            [key for found in crowded.values() for key in found],
        )
    return plan


# ---------------------------------------------------------------------------
# Where backups are kept
# ---------------------------------------------------------------------------


class BackupStore(Protocol):
    """The bucket, as far as backups need it."""

    def put_file(self, key: str, path: Path, sha256: str) -> None: ...

    def size(self, key: str) -> int | None:
        """Size of the object in bytes, or None if there is none."""
        ...

    def get_file(self, key: str, path: Path) -> None: ...

    def list_keys(self, prefix: str) -> list[str]: ...

    def delete(self, key: str) -> None: ...


class S3BackupStore:
    """Cloudflare R2, or any S3-compatible bucket, through boto3."""

    def __init__(
        self,
        *,
        bucket: str,
        access_key_id: str,
        secret_access_key: str,
        account_id: str | None = None,
        endpoint_url: str | None = None,
    ) -> None:
        import boto3  # noqa: PLC0415 - only needed when a bucket is used
        from botocore.config import Config  # noqa: PLC0415

        if not endpoint_url and not account_id:
            raise BackupError("Set R2_ACCOUNT_ID (or R2_ENDPOINT_URL for another S3 server).")
        self._bucket = bucket
        self._client: Any = boto3.client(
            "s3",
            endpoint_url=endpoint_url or f"https://{account_id}.r2.cloudflarestorage.com",
            aws_access_key_id=access_key_id,
            aws_secret_access_key=secret_access_key,
            region_name="auto",
            config=Config(
                signature_version="s3v4",
                s3={"addressing_style": "path"},
                connect_timeout=10,
                read_timeout=60,
                retries={"max_attempts": 4, "mode": "standard"},
                # R2 does not implement the newer default integrity checksums.
                request_checksum_calculation="when_required",
                response_checksum_validation="when_required",
            ),
        )

    @classmethod
    def from_env(cls, env: Mapping[str, str]) -> S3BackupStore:
        # No fallback to R2_BUCKET: that is the bucket uploads go to, and pruning
        # must never run where other parts of the system write objects.
        bucket = env.get("BACKUP_R2_BUCKET", "").strip()
        access_key_id = env.get("R2_ACCESS_KEY_ID", "").strip()
        secret_access_key = env.get("R2_SECRET_ACCESS_KEY", "").strip()
        if not (bucket and access_key_id and secret_access_key):
            raise BackupError(
                "Storage is not configured: set BACKUP_R2_BUCKET (a bucket for backups "
                "only; R2_BUCKET is not used), R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY "
                "and R2_ACCOUNT_ID."
            )
        if bucket == env.get("R2_BUCKET", "").strip():
            raise BackupError(
                "BACKUP_R2_BUCKET is the bucket lesson files and uploads go to (R2_BUCKET). "
                "Backups need a bucket of their own."
            )
        return cls(
            bucket=bucket,
            access_key_id=access_key_id,
            secret_access_key=secret_access_key,
            account_id=env.get("R2_ACCOUNT_ID", "").strip() or None,
            endpoint_url=env.get("R2_ENDPOINT_URL", "").strip() or None,
        )

    def _call(self, operation: str, fn: Any) -> Any:
        from botocore.exceptions import BotoCoreError, ClientError  # noqa: PLC0415

        try:
            return fn()
        except ClientError as exc:
            code = str(exc.response.get("Error", {}).get("Code", ""))
            if code in {"404", "NoSuchKey", "NotFound"}:
                raise FileNotFoundError(operation) from None
            # The provider's message can quote keys; report the code only.
            raise BackupError(f"Storage refused {operation} ({code or 'error'}).") from None
        except BotoCoreError as exc:
            raise BackupError(
                f"Storage could not be reached for {operation} ({type(exc).__name__})."
            ) from None

    def put_file(self, key: str, path: Path, sha256: str) -> None:
        def run() -> None:
            with path.open("rb") as body:
                self._client.put_object(
                    Bucket=self._bucket,
                    Key=key,
                    Body=body,
                    ContentType="application/octet-stream",
                    Metadata={"sha256": sha256},
                )

        self._call("upload", run)

    def size(self, key: str) -> int | None:
        try:
            response = self._call(
                "head", lambda: self._client.head_object(Bucket=self._bucket, Key=key)
            )
        except FileNotFoundError:
            return None
        return int(response["ContentLength"])

    def get_file(self, key: str, path: Path) -> None:
        def run() -> None:
            response = self._client.get_object(Bucket=self._bucket, Key=key)
            body = response["Body"]
            try:
                with path.open("wb") as out:
                    while block := body.read(1024 * 1024):
                        out.write(block)
            finally:
                body.close()

        try:
            self._call("download", run)
        except FileNotFoundError:
            raise BackupError("There is no such backup in the bucket.") from None

    def list_keys(self, prefix: str) -> list[str]:
        def run() -> list[str]:
            keys: list[str] = []
            token: str | None = None
            while True:
                extra = {"ContinuationToken": token} if token else {}
                page = self._client.list_objects_v2(
                    Bucket=self._bucket, Prefix=prefix, MaxKeys=1000, **extra
                )
                keys.extend(str(item["Key"]) for item in page.get("Contents", []))
                if not page.get("IsTruncated"):
                    return keys
                token = str(page["NextContinuationToken"])

        found: list[str] = self._call("list", run)
        return found

    def delete(self, key: str) -> None:
        if parse_backup_key(key) is None:
            raise BackupError("Refusing to delete an object that is not a backup.")
        try:
            self._call("delete", lambda: self._client.delete_object(Bucket=self._bucket, Key=key))
        except FileNotFoundError:
            return


def apply_retention(
    store: BackupStore,
    now: dt.datetime,
    policy: RetentionPolicy,
    protect: Iterable[str] = (),
    verify: Callable[[str], bool] | None = None,
) -> RetentionPlan:
    """Delete the backups the policy no longer keeps. Only objects under
    backups/ whose name is exactly a backup name are ever deleted.

    Nothing is deleted when the plan has `problems` (see plan_retention).
    `verify` says whether the object with a key really is a backup made with
    our key (it downloads and decrypts it). When it is given, a backup is
    deleted only if every backup that stays, other than those in `protect`,
    passes: an object that merely carries a newer name can then never push a
    real backup out. If one fails, nothing is deleted and the plan says so.
    """
    protected = set(protect)
    plan = plan_retention(store.list_keys(BACKUP_PREFIX), now, policy, protected)
    if plan.problems or not plan.delete:
        return plan
    if verify is not None:
        failed = [key for key in plan.keep if key not in protected and not verify(key)]
        if failed:
            plan.refuse(
                f"{len(failed)} of the backups that would be kept could not be read "
                "with the backup key",
                failed,
            )
            return plan
    for key in plan.delete:
        if not key.startswith(BACKUP_PREFIX) or parse_backup_key(key) is None:
            raise BackupError("Refusing to delete an object that is not a backup.")
        store.delete(key)
    return plan
