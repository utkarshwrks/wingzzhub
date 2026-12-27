# WINGZHub architecture

WINGZHub is the learning platform of WINGZ Academy: courses, quizzes, a library, placement reviews and fee tracking for a few thousand students, used mostly on Android phones over mobile data.

This document explains how the rebuilt system fits together. The reasons behind each choice are in [DECISIONS.md](DECISIONS.md); the security controls and how they are tested are in [SECURITY.md](SECURITY.md).

## The one rule

**The browser is treated as public.** It holds no secret, no access rule, no answer key and no admin logic. It can sign in, and it can ask the API for things. Everything that matters is decided on the server and checked a second time by the database.

## The pieces

```
 Phone / laptop browser
        │  HTTPS, same origin only. Session lives in httpOnly cookies.
        ▼
 apps/web  (Next.js)                       Supabase Auth
   • pages, rendered on the server    ───►  sign-in, sign-up, Google,
   • sign-in actions                        token refresh, email links
   • /api/v1/* gateway: adds the
     session token on the server
        │  Bearer token + device id + proxy secret
        ▼
 apps/api  (FastAPI)  ── the only thing that reads or writes data
   • verifies the token on every request
   • checks role, feature access, enrolment, device
   • connects to Postgres as the low-privilege role wingz_api
        │                                   │
        ▼                                   ▼
 Supabase Postgres                    Cloudflare R2 (private bucket)
   schema "app", row-level security     lesson files, by presigned URL
   on every table, deny by default      that lasts about a minute
```

| Part | What it is | Where |
| --- | --- | --- |
| Web | Next.js App Router, TypeScript strict, Tailwind, Radix primitives, TanStack Query, React Hook Form + Zod | `apps/web` |
| API | FastAPI, Pydantic v2, asyncpg, versioned under `/api/v1` | `apps/api` |
| Database | Supabase Postgres. Every table, policy and function is plain SQL | `supabase/migrations` |
| Auth | Supabase Auth (email + password, Google) | hosted |
| Files | Cloudflare R2, private, presigned URLs | hosted (not yet connected, see "Not built yet") |

Supabase is used for exactly two things: Postgres and Auth. Its auto-generated data API, storage and edge functions are not used.

## How a request travels

Take a student opening their home page.

1. **Browser → web.** The browser asks for `/`. Its session is in an httpOnly cookie, which page JavaScript cannot read.
2. **`src/proxy.ts`** runs first. It sets the Content Security Policy for this response, refreshes the session with Supabase if the access token has expired (refresh tokens rotate on every use), and sends signed-out visitors to `/login`.
3. **The page renders on the web server.** It reads the access token from the cookie and calls the API with it (`src/lib/api/server.ts`), adding the device id and a shared secret that proves the call came from our own web server.
4. **API: who is this?** (`app/auth/context.py`). The token's signature, expiry, issuer and audience are verified. Then, in one database round trip, the API tells Postgres who the caller is and loads their role and status **from the database**, and confirms the session still exists. A signed-out session or a blocked account stops here.
5. **API: may they do this?** The route's dependencies check role (`AdminDep`), feature access (`FeatureDep("courses")`), enrolment and device. These are the single shared place for those rules.
6. **Database: second opinion.** The query runs as `wingz_api` inside a transaction that carries the caller's id. Row-level security policies filter every table by that id, so even a bug in an API query cannot return another student's rows.
7. **Response.** Errors always have the same shape: `{"error": {"code", "message", "request_id", "details"}}`.

Interactive screens (the add-student form, blocking a student) call the same API from the browser through the gateway at `/api/v1/*` on the web origin. The gateway attaches the token on the server, after a CSRF check. There is still no token in browser code.

## Roles and access

| Role | How the account is made | Can |
| --- | --- | --- |
| `user` | Self sign-up (email + password, or Google). Email must be confirmed | Use features open to "all logged-in users" |
| `student` | Created by an admin with a temporary password, which must be changed at first sign-in | Use their enrolled courses and enrolled-only features, on up to 2 devices |
| `trainer` | Added by an admin in Team | Reviews resumes and LinkedIn profiles, runs their own counselling sessions, reviews and approves question bank content. Nothing else under `/admin` |
| `admin` | Promoted in the database | Everything under `/admin` |

A role is a column in `app.profiles`. It is never read from the token or from sign-up metadata, and a database trigger stops anyone but an admin from changing it.

**Feature access** is a table, `app.feature_access`, that admins edit at `/admin/features`. Each feature is in one of four modes: *all logged-in users*, *enrolled students*, *specific courses*, or *coming soon*. Every API route that belongs to a feature declares it, and the database function `app.feature_allowed()` gives the answer. The web app only reflects the result (it hides or locks a tile); it does not decide.

## Database

All tables live in a Postgres schema named `app`, which Supabase's public data API does not expose. The roles that browsers could reach directly (`anon`, `authenticated`) have no rights on it at all.

Migrations, in order:

| File | Contents |
| --- | --- |
| `…000100_foundation.sql` | schema, the `wingz_api` role, `profiles`, role helpers, the trigger that creates a profile for each new auth user |
| `…000200_catalog.sql` | `courses`, `course_modules`, `lessons`, `lesson_assets`, `lesson_progress`, `enrollments`, `payments`, fee summary views |
| `…000300_learning_services.sql` | quizzes (answer keys in their own table), submissions, library, and first-draft tables for counselling, companies, the question bank and AI sessions (replaced in Phase 3) |
| `…000400_access_and_audit.sql` | `feature_access`, devices, `audit_log`, `access_log`, `security_flags`, idempotency keys |
| `…000500_row_level_security.sql` | RLS switched on for every table, every policy, every grant |
| `…000600_seed_catalog.sql` | the 5 courses and 30 topics that used to be hard-coded in `src/data/pages.js`, and default feature access |

Phase 2 (`20261224000101` to `…111`): direct uploads and their type rules, content publishing and ordering, server-side quiz timing and scoring, leaderboard, student and team management, fees, reviews, library, audit additions, and the fixes from the first security review.

Phase 3 (`20261225000201` to `…206`, then `20261226000302` to `…305`):

| File | Contents |
| --- | --- |
| `…201_phase3_settings.sql` | `settings` (bounded numbers admins can change), `service_keys` for the email worker. Drops the seven empty first-draft tables |
| `…202_email_outbox.sql` | `email_outbox` and the claim / mark functions |
| `…203_counselling.sql` | `trainer_profiles`, `trainer_availability` and exceptions (India wall-clock), `bookings` (UTC) with exclusion constraints that make double booking impossible, and the booking functions |
| `…204_question_bank.sql` | `companies`, `company_rounds`, `questions` (draft, approved, rejected), `question_progress`, import and review functions |
| `…205_ai_practice.sql` | `extempore_topics`, `ai_sessions`, `ai_turns`, `ai_usage` and the daily-limit functions |
| `…206_phase3_privileges.sql` | grants for the above |
| `…302_ai_fixes.sql` | database-side caps on model calls and the academy-wide daily count |
| `…303_counselling_fixes.sql` | daily booking cap, cross-role clash check, release of a blocked student's sessions, the meeting-link rule, outbox retention |
| `…304_policies_once_per_statement.sql` | policies check the caller's role once per statement instead of once per row (same rules, much faster) |
| `…305_reschedule_and_limits.sql` | a move does not count against the upcoming limit |

Client features, phase 1 (`20261229000601` to `…607`):

| File | Contents |
| --- | --- |
| `…601_content_banks.sql` | `gd_topics` with staff-only `gd_topic_notes`, `words` (unique ignoring case, bulk add that reports duplicates), `practice_sets`, `practice_questions`, `practice_answer_keys` (no student policy), `practice_attempts`, and the functions that start, score and review an attempt |
| `…602_notice_board.sql` | `notice_boards` (one a week, Monday start, India time) and its three link tables; saving and publishing in one transaction; the student view of a week; the "Topics of the week" part of the dashboard statement |
| `…603_cat_corner.sql` | `courses.corner` (none, CAT, MBA) and the CAT corner read: sets with the caller's best score, progress by kind, CAT courses |
| `…604_movies.sql` | `movies`, the shared text-list and https-link checks, ordering |
| `…605_mba_upload_purpose.sql` | the `mba_document` upload purpose (an enum value needs its own migration) |
| `…606_mba_corner.sql` | `mba_case_studies`, `mba_presentation_topics`, `mba_presentations`; a 20 MB PDF rule in the upload register; attaching, replacing and removing a PDF; ordering |
| `…608_client_feature_fixes.sql` | fixes from the security review: first name and initial on the Fun Fact table, every use of a word blanked, no key for a withdrawn set, GD topics readable only while on a live board |
| `…607_fun_fact.sql` | `game_rounds`, `game_round_items` (the round's key: no policy, no grant), and the functions that deal, score and summarise a round, with the daily cap, points, streak and weekly top ten |

Client features, phase 2 (`20261230000701` to `…704`):

| File | Contents |
| --- | --- |
| `…701_ai_foundation.sql` | the `vector` extension; `ai_chunks` (768-wide vectors with an HNSW cosine index, a full-text column, hash, model and version), `ai_index_state`, `ai_index_jobs` (the indexing outbox, filled by triggers on the source tables), the worker functions that claim, plan, store, finish and fail a job, `search_chunks` (filter first, then vector and full-text ranks joined by reciprocal rank fusion, a minimum similarity, full-text alone when there is no vector), per-student and academy-wide AI limits, `ai_call_log` and `ai_health` |
| `…702_prompt_image_purpose.sql` | the `prompt_image` upload purpose (an enum value needs its own migration) |
| `…703_writing.sql` | `writing_prompts`, `writing_prompt_notes` (reviewer notes and model answer: staff only), `writing_attempts`, `writing_reviews` (owner only); starting, autosaving, submitting and revising an attempt; the PPDT clock and the one release of its picture; the picture rule in the upload register; counts and averages for staff |
| `…704_gd_brainstorm.sql` | `gd_sessions`, `gd_turns` (owner only); the weekly session limit, three turns a session, the grounding for a review and its storage |

Client features, phase 3 (`20261231000801` to `…803`):

| File | Contents |
| --- | --- |
| `…801_jobs.sql` | `job_sources` (Himalayas and the academy on, an empty slot off), `job_sync_runs`, `jobs` (one row per listing, plain text, https links, first seen, last seen, last confirmed, open or closed with a reason, hidden, duplicate of); the worker functions that begin a sync, upsert a page with per-row validation, re-confirm, tidy (closing date, 45 days, the cap, deletion after 30 days closed) and finish; duplicate marking across sources; hiding a listing and switching a source; the admin overview. Students have no policy on these tables |
| `…802_career_profiles.sql` | the `opportunities` feature; `career_profiles`, `career_extractions`, `job_matches`, `job_explanations` (owner only, no staff policy); saving and deleting a profile; requesting, claiming and finishing a resume reading; `refresh_job_matches` (vector and full-text ranks joined by reciprocal rank fusion, strength bands); `my_opportunities` and `my_opportunity`; the job and career-profile source types in the index; `rebuild_search_index` |
| `…803_career_reading_limit.sql` | fix from the security review: a replaced or removed resume reading is emptied and kept for the day, so the limit of 8 readings a day cannot be reset |

Every one of these tables has row-level security on, is denied by default, and gives `wingz_api` only the rights its routes use. Tables that only database functions write (attempts, rounds, board parts, questions and keys) are read-only or closed to the API role. `tests/sql/test_client_features_database.py` checks the grants table by table.

Business rules that must hold under concurrency (one quiz attempt, one booking per slot, daily limits, payment idempotency) live in database functions and constraints, not in the API or the browser. The API maps their error codes (`WZxxx`) to responses in `app/core/errors.py`.

Two things the old app got wrong are fixed in the schema itself:

- **Fee totals are worked out, never stored.** There is no `total_fee` column. The views `enrollment_fee_summary` and `student_fee_summary` add up enrolments and payments each time.
- **Courses and topics are data.** They are rows, not a JavaScript file.

Apply migrations with `uv run python -m scripts.migrate apply` from `apps/api`. The script records what it has applied and refuses to touch the live project unless told `--production`.

## AI retrieval and reviews

Text generation stays on the provider chain used by AI practice (decision 32). Phase 2 of the client features adds three things around it.

**Embeddings.** `app/integrations/ai/embeddings.py` has one interface with two implementations: Gemini (`gemini-embedding-001` over httpx, 768 dimensions, a task type for documents and another for queries, vectors scaled to unit length) and a deterministic stand-in used by every test. `EMBEDDING_PROVIDER` chooses; it is `none` by default, and search then matches words only. Nothing else in the code names a provider.

**Indexing.** A change to a source row (a GD topic's notes, a word, a writing prompt's notes) queues a job in `app.ai_index_jobs` in the same transaction. A worker (`app/core/indexer.py`, started with the API when `INDEXER_WORKER_KEY` is set, or run from `/admin/ai`) claims jobs, cuts the text into chunks of 200 to 400 words, and embeds only chunks whose hash, model and version are not already stored. A failed job waits longer after each try and is marked failed after the number of tries in Settings; an admin can send it again. Changing the model or version re-indexes in the background and search switches over only when the new set is complete.

**Grounded generation.** `app/core/grounded.py` is the one path a feature uses: redact the student's text, check the limits in the database, retrieve, build a prompt in which notes and student text are marked as data, call the chain, validate the reply against a schema (one retry), and record the call. `writing_review.py` and `gd_review.py` hold the prompt and the checks for each feature. Each stored review carries the provider, model, prompt version and the ids of the chunks used.

`uv run python -m scripts.eval_ai --fake` measures retrieval (recall at 5) and the share of schema-valid replies on the labelled set in `apps/api/evals/ai_fixture.json`; `tests/test_ai_eval.py` fails if either falls.

## Internships and jobs

Phase 3 of the client features. The full description is in [AI_AND_SEARCH.md](AI_AND_SEARCH.md); this is how the pieces connect.

**Sources.** `app/integrations/jobs` has one adapter interface: `pages(budget)` yields normalised listings and `confirm(id)` says whether one is still open. Himalayas is the one outside adapter; the academy's own openings are rows staff write; a third slot is documented and switched off. The HTTP client in `app/core/outbound.py` can reach only an allow-list of hosts (the job sources and the AI providers) and follows no redirects. Nothing is scraped, and no address that comes from a listing or a student is ever fetched.

**Sync.** `app/core/jobs_sync.py` runs from `python -m scripts.sync_jobs`, from a loop inside the API when `JOBS_WORKER_KEY` is set, or from **Sync now**. The database functions do the upsert, the validation, the closing rules and the cap, so two runs cannot overlap and a rerun changes nothing.

**Resume.** An uploaded file is read by `app/core/careers_worker.py`, which hands the bytes to `resume_text.py` in a child process with an empty environment and hard limits. The draft profile is made in the student's own request through `grounded.generate`. The profile, its vector and everything derived from it are the owner's alone.

**Matching.** One chunk per listing and one per profile go through the same index as everything else. `app.refresh_job_matches` ranks in the database and calls no model; `app.my_opportunities` returns a page with the profile state, the cards and the totals in one round trip.

**Screens.** `/opportunities` (list, filters and tabs, all rendered on the server), `/opportunities/[id]` and `/opportunities/profile` for students; `/admin/opportunities` for staff, where trainers see the academy's openings and admins also see the sources and every listing.

## API layout

```
apps/api/app
  core/          config, errors, logging, token verification, rate limits,
                 database pool, media tokens, request middleware
  auth/          context.py: the shared "who is calling and may they" dependencies
  integrations/  Supabase Auth admin calls, R2 storage, email senders,
                 AI providers (Groq, Gemini, a scripted one for tests)
  modules/       one file per area: health, me, devices, catalog, uploads,
                 quizzes, leaderboard, fees, reviews, library, counselling,
                 companies (guides and question bank), ai_practice,
                 notice_board, practice, cat_corner, mba_corner, movies,
                 fun_fact, writing, gd, opportunities, admin_ai, and the admin_* and staff_* files
                 for the screens
                 behind them
scripts/         migrate, export_openapi, import_question_bank, send_outbox,
                 backup_db, restore_db, migrate_old_data, load_test,
                 index_content, sync_jobs, eval_ai, eval_jobs
```

Route prefixes say who may call: `/admin/*` is admins only, `/staff/*` is admins and trainers, everything else is for the signed-in user and is checked against feature access, enrolment and, for paid content, the student's current device.

These run outside a request: the email outbox sender (a loop in the API, or `scripts/send_outbox.py` on a schedule), the search indexer (`scripts/index_content.py`), the job sync (`scripts/sync_jobs.py`) and the resume reader (loops in the API when their worker keys are set), the daily encrypted backup (`.github/workflows/backup.yml`), and the stale-upload sweep (piggybacks on admin requests).

Each module owns its routes, its request and response models and its SQL. Modules do not import each other. Writes that touch several tables run in the request's single transaction, so they succeed or fail together. Lists are paginated with a capped page size. Creating a student is idempotent (an `Idempotency-Key` header), so a double tap on a slow connection cannot create two accounts.

`apps/api/openapi.json` is generated from the code and committed. The web app's types (`apps/web/src/lib/api/schema.d.ts`) are generated from that file, and CI fails if either is out of date. A change to an API response that the web app does not handle is a type error, not a runtime surprise.

## Web layout

```
apps/web/src
  proxy.ts            CSP, session refresh, signed-out redirect
  env.ts              public settings (validated)
  env.server.ts       server-only settings (validated)
  lib/
    supabase/server   the only Supabase client; server-side, cookie-based
    auth/             sign-in actions, session completion, page guard, device id
    api/              typed clients (server and browser), error type
    security.ts       CSRF check, CSP builder, redirect and path filters
  components/ui       design-system primitives
  components/shell    app frame, navigation, theme toggle, watermark
  features/           screens, as presentational components
  app/                routes: (auth), (student), admin, api gateway, design previews
```

### Design system

- **Tokens** are CSS variables in `src/app/globals.css`: monochrome ink-on-paper, plus one accent colour (saffron) used for focus, the current item, links and progress. Light and dark themes share the same names. A unit test reads that file and fails if any text/background pair drops below WCAG AA.
- **Type** uses the device's own font. Nothing is downloaded, so text appears at once on a slow connection. Body text is never below 16px.
- **Mobile first.** Phones get a bottom tab bar within thumb reach; desktops get a sidebar. Touch targets are at least 44px.
- **Components**: button, field, select, card, badge, alert, dialog, dropdown, progress, avatar, skeleton, empty state, and `LoadProblem`, which gives "not found", "not allowed" and "could not load" three different screens.

The browser bundle for the whole app is about 1.1 MB uncompressed, with no web fonts.

## Running it locally

```bash
# API
cd apps/api
cp .env.example .env          # fill in the DEVELOPMENT project's values
uv sync
uv run python -m scripts.migrate apply
uv run python -m scripts.migrate set-api-password   # prints the password for DATABASE_URL
uv run uvicorn app.main:app_factory --factory --port 8000

# Web
cd apps/web
cp .env.example .env.local
pnpm install
pnpm dev                      # http://localhost:3000
```

Checks:

```bash
cd apps/api && uv run ruff check . && uv run mypy && uv run pytest
cd apps/web && pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e
```

API tests start their own throwaway Postgres and never contact Supabase. The web end-to-end test runs the production build with placeholder settings and needs no backend.

## Not connected yet

Everything in the three phases is built and tested locally. These wait for accounts, keys or a decision, and are listed with their state in [PROGRESS.md](PROGRESS.md):

- **Cloudflare R2.** Uploads, playback and backups are tested against an in-memory store and a local S3-compatible server only.
- **Email.** Sign-up and reset emails need a provider on the Supabase project; booking emails wait in the outbox until `RESEND_API_KEY` or SMTP is set.
- **AI practice.** Shows "Coming soon" until `GROQ_API_KEY` is set. Never run against a real provider.
- **CAPTCHA, Google sign-in, error tracking.** Coded, off until their keys are set (see DECISIONS.md, "To switch on").
- **Hosting.** Nothing is deployed. See [DEPLOYMENT.md](DEPLOYMENT.md).
- **The old data.** The migration script is tested on a copy rebuilt from the old code; the real dump has not been seen.
