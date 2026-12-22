"""Write the API's OpenAPI schema to apps/api/openapi.json.

The web app's typed client is generated from this file, and CI fails if the
committed copy is out of date. Run: uv run python -m scripts.export_openapi
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from app.core.config import Settings
from app.main import create_app

TARGET = Path(__file__).resolve().parents[1] / "openapi.json"


def build_schema() -> str:
    # Placeholder values: nothing is connected to while building the schema.
    settings = Settings(
        _env_file=None,
        environment="development",
        database_url="postgresql://wingz_api:unused@localhost:5432/unused",
        supabase_url="http://localhost:54321",
        supabase_secret_key="unused",
        media_signing_key="0" * 32,
    )
    schema = create_app(settings).openapi()
    return json.dumps(schema, indent=2, sort_keys=True) + "\n"


def main() -> int:
    schema = build_schema()
    if "--check" in sys.argv:
        if not TARGET.exists() or TARGET.read_text() != schema:
            print("openapi.json is out of date. Run: uv run python -m scripts.export_openapi")
            return 1
        print("openapi.json is up to date.")
        return 0
    TARGET.write_text(schema)
    print(f"Wrote {TARGET}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
