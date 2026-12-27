"""Reading a resume file: text only, in a child process, inside hard limits."""

from __future__ import annotations

import asyncio
import io
import zipfile

import pytest

from app.core import resume_text
from app.core.resume_text import DOCX, PDF, ResumeError, extract, read_resume
from tests.helpers_jobs import RESUME_TEXT, docx_bytes, pdf_bytes

LINES = [line for line in (RESUME_TEXT * 2).splitlines() if line]


def test_a_pdf_with_a_text_layer_gives_its_text() -> None:
    text = extract(pdf_bytes(LINES), PDF)
    assert "Campus ambassador for a coding club" in text and "Python, SQL, Excel" in text


def test_a_docx_gives_the_text_of_its_paragraphs() -> None:
    text = extract(docx_bytes(LINES), DOCX)
    assert text.splitlines()[0] == "Zubin Qureshi" and "data internship in Bengaluru" in text


def test_a_file_with_no_readable_text_says_so() -> None:
    for data, kind in ((pdf_bytes(["Hi"]), PDF), (docx_bytes(["Short."]), DOCX)):
        with pytest.raises(ResumeError) as caught:
            extract(data, kind)
        assert caught.value.code == "no_text"


def test_what_is_not_a_document_is_refused() -> None:
    cases = [
        (b"%PDF-1.4 not really a pdf", PDF, "could_not_read"),
        (b"PK\x03\x04 not really a zip", DOCX, "could_not_read"),
        (b"plain text", "text/plain", "not_a_document"),
        (b"", PDF, "file_too_large"),
        (b"x" * (resume_text.MAX_FILE_BYTES + 1), PDF, "file_too_large"),
    ]
    for data, kind, code in cases:
        with pytest.raises(ResumeError) as caught:
            extract(data, kind)
        assert caught.value.code == code, (kind, caught.value.code)
    # a zip that is not a Word document
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        archive.writestr("evil.txt", "x" * 500)
    with pytest.raises(ResumeError) as caught:
        extract(out.getvalue(), DOCX)
    assert caught.value.code == "not_a_document"


def test_a_docx_that_declares_entities_is_refused_before_it_is_parsed() -> None:
    bomb = b'<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;">]>'
    with pytest.raises(ResumeError) as caught:
        extract(docx_bytes(LINES, extra=bomb), DOCX)
    assert caught.value.code == "not_a_document"


def test_a_declaration_is_refused_in_any_encoding() -> None:
    """Security review, L1: in UTF-16 the words are different bytes, so a
    search of the bytes misses them. The parser itself refuses."""
    ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    document = (
        '<?xml version="1.0" encoding="UTF-16"?>'
        '<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;">]>'
        f'<w:document xmlns:w="{ns}"><w:body><w:p><w:r><w:t>&lol2;</w:t></w:r></w:p>'
        "</w:body></w:document>"
    ).encode("utf-16")
    assert b"<!DOCTYPE" not in document and b"<!ENTITY" not in document
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        archive.writestr("word/document.xml", document)
    with pytest.raises(ResumeError) as caught:
        extract(out.getvalue(), DOCX)
    assert caught.value.code == "not_a_document"


async def test_the_child_process_is_given_no_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Security review, L2: the reader must not hold the API's settings."""
    monkeypatch.setenv("DATABASE_URL", "postgresql://secret")
    started: dict[str, object] = {}
    real = asyncio.create_subprocess_exec

    async def spy(*args: object, **kwargs: object) -> object:
        started.update(kwargs)
        return await real(*args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(asyncio, "create_subprocess_exec", spy)
    assert "Campus ambassador" in await read_resume(pdf_bytes(LINES), PDF)
    assert started["env"] == {}
    # an empty directory of its own, removed afterwards
    assert "resume-" in str(started["cwd"])


def test_a_docx_whose_document_unpacks_too_large_is_refused() -> None:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("word/document.xml", b" " * (resume_text.MAX_XML_BYTES + 10))
    assert len(out.getvalue()) < 100_000  # a small file that unpacks large
    with pytest.raises(ResumeError) as caught:
        extract(out.getvalue(), DOCX)
    assert caught.value.code == "file_too_large"


def test_the_text_is_cut_to_the_limit() -> None:
    long = ["Experience with Python and SQL on a student project for the coding club."] * 900
    assert len(extract(docx_bytes(long), DOCX)) == resume_text.MAX_CHARS
    pages_seen = extract(pdf_bytes(LINES), PDF)
    assert len(pages_seen) <= resume_text.MAX_CHARS


async def test_the_child_process_reads_the_file_and_reports_a_reason() -> None:
    assert "Campus ambassador" in await read_resume(pdf_bytes(LINES), PDF)
    assert "Zubin Qureshi" in await read_resume(docx_bytes(LINES), DOCX)
    with pytest.raises(ResumeError) as caught:
        await read_resume(pdf_bytes(["Hi"]), PDF)
    assert caught.value.code == "no_text"
    with pytest.raises(ResumeError) as caught:
        await read_resume(b"%PDF-1.4 broken", PDF)
    assert caught.value.code == "could_not_read"
    with pytest.raises(ResumeError) as caught:
        await read_resume(b"<svg/>", "image/svg+xml")
    assert caught.value.code == "not_a_document"


async def test_a_file_that_takes_too_long_is_killed(monkeypatch: pytest.MonkeyPatch) -> None:
    """The child is the real one; the limit is made tiny so that it cannot finish."""
    with pytest.raises(ResumeError) as caught:
        await read_resume(pdf_bytes(LINES), PDF, timeout_seconds=0.001)
    assert caught.value.code == "took_too_long"
