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
- [docs/SECURITY.md](docs/SECURITY.md): threat model, every control and how it is tested
- [docs/PROGRESS.md](docs/PROGRESS.md): what is done, what is not, and what is waiting on accounts or keys
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): putting it online on free tiers
- [docs/ADMIN_GUIDE.md](docs/ADMIN_GUIDE.md): running the academy day to day
- [docs/BACKUP_AND_RESTORE.md](docs/BACKUP_AND_RESTORE.md): encrypted backups and how to restore one
- [docs/MIGRATING_OLD_DATA.md](docs/MIGRATING_OLD_DATA.md): copying data from the old app, with a dry run
- [content/question-bank/README.md](content/question-bank/README.md): where the interview questions came from

## Operator commands

Run from `apps/api`. Each prints the database it is about to use and refuses the live project unless told explicitly.

```bash
uv run python -m scripts.migrate status                       # which migrations are applied
uv run python -m scripts.import_question_bank --admin-email <admin> --dry-run
uv run python -m scripts.send_outbox                          # send waiting emails once
uv run python -m scripts.backup_db                            # encrypted backup to R2
uv run python -m scripts.restore_db --from <backup> --verify-only
uv run python -m scripts.migrate_old_data --source <old database url>   # dry run by default
```
