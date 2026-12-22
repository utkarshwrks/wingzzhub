# WINGZHub

The learning platform of WINGZ Academy.

| Folder | What it is |
| --- | --- |
| `apps/web` | Frontend: Next.js, TypeScript, Tailwind |
| `apps/api` | Backend: FastAPI, Python |
| `supabase/migrations` | The database: every table, policy and function as SQL |
| `docs` | How it works and why |
| `.github` | CI and dependency update alerts |

## Run it

```bash
# Backend (http://127.0.0.1:8000)
cd apps/api
cp .env.example .env        # fill in the DEVELOPMENT Supabase project's values
uv sync
uv run python -m scripts.migrate apply
uv run uvicorn app.main:app_factory --factory --port 8000

# Frontend (http://localhost:3000)
cd apps/web
cp .env.example .env.local
pnpm install
pnpm dev
```

## Check it

```bash
cd apps/api && uv run ruff check . && uv run mypy && uv run pytest
cd apps/web && pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e
```

## Read more

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the system fits together
- [docs/DECISIONS.md](docs/DECISIONS.md): each decision and its reason
- [docs/SECURITY.md](docs/SECURITY.md): threat model, controls and tests
- [docs/OLD_APP_OVERVIEW.md](docs/OLD_APP_OVERVIEW.md): what the previous React + Vite app did (its code is in git history, commit `f451c6f`)

Never point a development machine at the live Supabase project, and never commit an `.env` file.
