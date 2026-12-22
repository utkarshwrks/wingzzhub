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
| `trainer` | Promoted by an admin | Staff reads (content, submissions). Phase 2 screens |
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
| `…000300_learning_services.sql` | quizzes (answer keys in their own table), submissions, library, counselling slots and bookings, companies, question bank, AI sessions |
| `…000400_access_and_audit.sql` | `feature_access`, devices, `audit_log`, `access_log`, `security_flags`, idempotency keys |
| `…000500_row_level_security.sql` | RLS switched on for every table, every policy, every grant |
| `…000600_seed_catalog.sql` | the 5 courses and 30 topics that used to be hard-coded in `src/data/pages.js`, and default feature access |

The schema covers all three phases now, so later phases add screens and endpoints rather than reshaping tables.

Two things the old app got wrong are fixed in the schema itself:

- **Fee totals are worked out, never stored.** There is no `total_fee` column. The views `enrollment_fee_summary` and `student_fee_summary` add up enrolments and payments each time.
- **Courses and topics are data.** They are rows, not a JavaScript file.

Apply migrations with `uv run python -m scripts.migrate apply` from `apps/api`. The script records what it has applied and refuses to touch the live project unless told `--production`.

## API layout

```
apps/api/app
  core/          config, errors, logging, token verification, rate limits,
                 database pool, media tokens, request middleware
  auth/          context.py: the shared "who is calling and may they" dependencies
  integrations/  Supabase Auth admin calls, R2 storage
  modules/       one file per area: health, me, catalog, quizzes,
                 admin_students, admin_features
```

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

## Not built yet

Phase 1 is the foundation. These are designed (the tables and, where noted, the API exist) but have no screens or are not connected:

- **Lessons, quizzes, library, reviews, fees for students.** Tables exist; the student pages show an honest "coming soon".
- **File storage.** The API can issue signed media links and has tests for them against a fake store, but no R2 bucket is connected and there is no upload endpoint yet.
- **Recording payments, editing content.** Tables and policies exist; admin screens come in Phase 2.
- **Trainer screens.**
- **CAPTCHA and Google sign-in** are coded but switched off until their keys are set (see DECISIONS.md, "To switch on").
