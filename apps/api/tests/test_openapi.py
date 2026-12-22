from __future__ import annotations

from scripts.export_openapi import TARGET, build_schema


def test_committed_openapi_schema_is_up_to_date() -> None:
    """The web app's typed client is generated from this file."""
    assert TARGET.read_text() == build_schema(), "Run: uv run python -m scripts.export_openapi"
