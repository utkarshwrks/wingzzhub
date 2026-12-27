"""The text of a resume file, read in a separate process that can be killed.

A resume is a file from a student, so it is treated as hostile:

- It is never run and never rendered. Only its text is read.
- The reading happens in a child Python process with a 30 second limit. A
  file built to hang or to exhaust memory takes that process down, not the
  API. Where the system allows it the child also gets a CPU and memory cap.
- PDF: at most 10 pages, read with pypdf (pure Python). An encrypted PDF or
  one with no text layer (a scan) gives no text; nothing is OCR'd.
- DOCX: read with the standard library only. The archive must hold
  `word/document.xml`, under 5 MB unpacked, with no DTD or entity
  declarations; the text of its paragraphs is taken and nothing else is
  opened.
- At most 30,000 characters come back.

`read_resume` is what the API's worker calls. Run as a script this file is
the child: bytes on standard input, text on standard output. It imports
nothing from the application, so the child loads no settings and no secrets.
"""

from __future__ import annotations

import asyncio
import io
import sys
import zipfile
from xml.etree import ElementTree

MAX_PAGES = 10
MAX_CHARS = 30_000
TIMEOUT_SECONDS = 30.0
MAX_FILE_BYTES = 5 * 1024 * 1024
MAX_XML_BYTES = 5 * 1024 * 1024
MIN_TEXT_CHARS = 200

PDF = "application/pdf"
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


class ResumeError(Exception):
    """The file gave no usable text. `code` is a short reason safe to store and show."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def _pdf_text(data: bytes) -> str:
    from pypdf import PdfReader  # noqa: PLC0415 - only the child process needs it

    reader = PdfReader(io.BytesIO(data), strict=False)
    if reader.is_encrypted:
        raise ResumeError("file_locked")
    parts: list[str] = []
    total = 0
    for page in reader.pages[:MAX_PAGES]:
        text = page.extract_text() or ""
        parts.append(text)
        total += len(text)
        if total >= MAX_CHARS:
            break
    return "\n\n".join(parts)


def _docx_text(data: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        try:
            info = archive.getinfo("word/document.xml")
        except KeyError as exc:
            raise ResumeError("not_a_document") from exc
        if info.file_size > MAX_XML_BYTES:
            raise ResumeError("file_too_large")
        with archive.open(info) as member:
            xml = member.read(MAX_XML_BYTES + 1)
    if len(xml) > MAX_XML_BYTES or b"<!DOCTYPE" in xml or b"<!ENTITY" in xml:
        raise ResumeError("not_a_document")
    root = ElementTree.fromstring(xml)  # noqa: S314 - no DTD or entities, checked above
    lines: list[str] = []
    total = 0
    for paragraph in root.iter(f"{_W}p"):
        pieces: list[str] = []
        for node in paragraph.iter():
            if node.tag == f"{_W}t" and node.text:
                pieces.append(node.text)
            elif node.tag in (f"{_W}tab", f"{_W}br"):
                pieces.append(" ")
        line = "".join(pieces).strip()
        if line:
            lines.append(line)
            total += len(line)
            if total >= MAX_CHARS:
                break
    return "\n".join(lines)


def extract(data: bytes, content_type: str) -> str:
    """The file's text, cleaned and cut to length. Raises ResumeError."""
    if not data or len(data) > MAX_FILE_BYTES:
        raise ResumeError("file_too_large")
    try:
        if content_type == PDF:
            text = _pdf_text(data)
        elif content_type == DOCX:
            text = _docx_text(data)
        else:
            raise ResumeError("not_a_document")
    except ResumeError:
        raise
    except Exception as exc:
        raise ResumeError("could_not_read") from exc
    cleaned = "\n".join(" ".join(line.split()) for line in text.replace("\x00", "").splitlines())
    cleaned = "\n".join(line for line in cleaned.split("\n") if line)[:MAX_CHARS].strip()
    if len(cleaned) < MIN_TEXT_CHARS:
        raise ResumeError("no_text")
    return cleaned


def _limit_child() -> None:
    """Cap the child's CPU time and memory where the system supports it."""
    try:
        import resource  # noqa: PLC0415 - not on every platform

        resource.setrlimit(resource.RLIMIT_CPU, (int(TIMEOUT_SECONDS), int(TIMEOUT_SECONDS) + 2))
        if sys.platform.startswith("linux"):
            cap = 768 * 1024 * 1024
            resource.setrlimit(resource.RLIMIT_AS, (cap, cap))
    except Exception:  # noqa: S110 - a cap that cannot be set is not a reason to fail
        pass


async def read_resume(
    data: bytes, content_type: str, timeout_seconds: float = TIMEOUT_SECONDS
) -> str:
    """The text of the file, read in a child process. Raises ResumeError."""
    if content_type not in (PDF, DOCX):
        raise ResumeError("not_a_document")
    if not data or len(data) > MAX_FILE_BYTES:
        raise ResumeError("file_too_large")
    process = await asyncio.create_subprocess_exec(
        sys.executable, "-I", __file__, content_type,
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
    )  # fmt: skip
    try:
        out, _ = await asyncio.wait_for(process.communicate(data), timeout_seconds)
    except TimeoutError as exc:
        process.kill()
        await process.wait()
        raise ResumeError("took_too_long") from exc
    except asyncio.CancelledError:
        process.kill()
        await process.wait()
        raise
    if process.returncode == 3:
        code = out.decode("ascii", "replace").strip()
        raise ResumeError(
            code if code.replace("_", "").isalnum() and code.islower() else "could_not_read"
        )
    if process.returncode != 0:
        raise ResumeError("could_not_read")
    text = out.decode("utf-8", "replace")[:MAX_CHARS].strip()
    if len(text) < MIN_TEXT_CHARS:
        raise ResumeError("no_text")
    return text


def _main() -> int:
    _limit_child()
    content_type = sys.argv[1] if len(sys.argv) > 1 else ""
    data = sys.stdin.buffer.read(MAX_FILE_BYTES + 1)
    try:
        text = extract(data, content_type)
    except ResumeError as exc:
        sys.stdout.write(exc.code)
        return 3
    sys.stdout.buffer.write(text.encode("utf-8"))
    return 0


if __name__ == "__main__":
    raise SystemExit(_main())
