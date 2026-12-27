# WINGZHub: complete project overview

_Written 26 Dec 2026 from the repository's docs, migrations, OpenAPI file and config. Each section names the doc that holds the full detail._

Where docs disagree, this file follows the newer one and says so. Figures (test counts, timings, free-tier limits) are as recorded in the docs on the dates given; they were not re-measured for this file.

## Contents

1. [What it is](#1-what-it-is)
2. [History: the old app and why it was rebuilt](#2-history-the-old-app-and-why-it-was-rebuilt)
3. [Tech stack](#3-tech-stack)
4. [Repository layout](#4-repository-layout)
5. [Architecture](#5-architecture)
6. [Roles and feature access](#6-roles-and-feature-access)
7. [Features, student side](#7-features-student-side)
8. [Features, admin and staff side](#8-features-admin-and-staff-side)
9. [Database](#9-database)
10. [API](#10-api)
11. [Web app](#11-web-app)
12. [Design system](#12-design-system)
13. [Security](#13-security)
14. [Testing](#14-testing)
15. [CI and automation](#15-ci-and-automation)
16. [Performance](#16-performance)
17. [Hosting and deployment](#17-hosting-and-deployment)
18. [Configuration](#18-configuration)
19. [Operator scripts](#19-operator-scripts)
20. [Backups and restore](#20-backups-and-restore)
21. [Demo data](#21-demo-data)
22. [Migrating the old data](#22-migrating-the-old-data)
23. [Decisions log](#23-decisions-log)
24. [Current status](#24-current-status)
25. [Blocked, known gaps and open questions](#25-blocked-known-gaps-and-open-questions)
26. [Before going live](#26-before-going-live)
27. [Running it locally](#27-running-it-locally)
28. [Doc index](#28-doc-index)

---

## 1. What it is

WINGZHub is the learning platform of **WINGZ Academy**, an English, communication and placement coaching institute. It serves a few thousand students, mostly on Android phones over mobile data.

It provides courses and lessons, quizzes, a leaderboard, a library, resume and LinkedIn reviews, counselling bookings, a company question bank, AI interview practice, fee tracking and referral discounts, plus the admin screens to run all of it.

Security is the first priority of the rebuild, ahead of features and speed.

## 2. History: the old app and why it was rebuilt

Full detail: `docs/OLD_APP_OVERVIEW.md`.

The old app was a single-page React 19 + Vite frontend in plain JavaScript (about 6,500 lines of JS and 1,000 of CSS), with no tests, no CI and no backend source in the repository. The browser talked straight to Supabase with the public key, so all real security depended on database policies that were not in the repo.

**Five risks of the old app**, each now closed and covered by a test:

| Old risk | Closed by |
| --- | --- |
| Admin-only writes were not enforced by the server | `AdminDep` on every admin route, with row-level security behind it |
| Blocked or expired students kept access | Status and enrolment read from the database on every request |
| Quiz answers were readable in the browser | Answer keys in a staff-only table; scoring in the database |
| Enrolment rules were enforced only in the browser | `ensure_course_access` and `app.has_course_access()` |
| Students could read each other's data | Row-level security scopes every table to its owner |

**Other old-app problems the rebuild fixed:**
- The leaderboard showed hard-coded fake data.
- Fee totals were stored in `students.total_fee` and could go stale.
- Saving a student was three separate writes that could leave data half-updated.
- Quiz answers were lost on refresh.
- All admin screens shipped to every student in one 615 kB bundle.
- There was no self-service password reset and no public sign-up.

## 3. Tech stack

| Part | Technology | Where |
| --- | --- | --- |
| Web | Next.js 16 (App Router), React 19, strict TypeScript 5.9, Tailwind, Radix Dialog, TanStack Query, React Hook Form + Zod, `openapi-fetch`, lucide icons | `apps/web` |
| API | Python 3.12, FastAPI, Pydantic v2, asyncpg (raw SQL, no ORM), PyJWT, httpx, boto3, cryptography, sentry-sdk | `apps/api` |
| Database | Supabase Postgres (17 in production), schema `app`, plain-SQL migrations | `supabase/migrations` |
| Auth | Supabase Auth: email + password, Google | hosted |
| Files | Cloudflare R2, private bucket, presigned URLs | not connected yet |
| Email | Resend or SMTP, through an outbox | not connected yet |
| AI | Groq (default) and Gemini (optional), behind one interface | not connected yet |
| Tooling | `uv`, `pnpm`, ruff, mypy, pytest, ESLint, Prettier, Vitest, Playwright, axe | |

Supabase is used for exactly two things: Postgres and Auth. Its auto-generated data API, storage and edge functions are not used.

## 4. Repository layout

```
.github/            CI, backup and uptime workflows, Dependabot
.gitleaks.toml      secret-scan rules
apps/
  api/              FastAPI service
    app/core/         config, errors, logging, token verification, rate limits,
                      database pool, media tokens, middleware, backup, outbox, ics
    app/auth/         context.py: shared "who is calling and may they" dependencies
    app/integrations/ Supabase Auth admin, R2 storage, email, AI providers
    app/modules/      one file per area (30 modules)
    scripts/          operator scripts
    tests/            API, attack and SQL tests
    Dockerfile, railway.json, openapi.json, pyproject.toml, uv.lock
  web/              Next.js app
    src/proxy.ts      CSP, session refresh, signed-out redirect
    src/app/          routes: (auth), (student), admin, api gateway, auth, design, welcome
    src/features/     screens as presentational components
    src/components/   ui primitives and the app shell
    src/lib/          supabase server client, auth, typed API clients, security
    tests/            unit and end-to-end tests
    vercel.json
content/
  demo/             JSON for the demo academy
  question-bank/    six company files (199 draft questions) and a sourcing README
docs/               14 documents plus this one
supabase/migrations 31 SQL files
```

## 5. Architecture

Full detail: `docs/ARCHITECTURE.md`.

**The one rule: the browser is treated as public.** It holds no secret, no access rule, no answer key and no admin logic. Everything that matters is decided on the server and checked a second time by the database.

```
 Phone / laptop browser
        │  HTTPS, same origin only. Session in httpOnly cookies.
        ▼
 apps/web (Next.js)  ───────────►  Supabase Auth
   pages rendered on the server
   /api/v1/* gateway adds the token on the server
        │  Bearer token + device id + proxy secret
        ▼
 apps/api (FastAPI): the only thing that reads or writes data
        │                                   │
        ▼                                   ▼
 Supabase Postgres (schema "app",     Cloudflare R2 (private),
 RLS on every table, deny by default) presigned URLs of about a minute
```

**How a request travels**

1. **Browser to web.** The session is in an httpOnly cookie that page JavaScript cannot read.
2. **`src/proxy.ts`.** Sets the Content Security Policy, refreshes an expired session (refresh tokens rotate on every use) and sends signed-out visitors to `/login`.
3. **Page renders on the web server.** It calls the API with the token, the device id and a shared secret proving the call came from our own web server.
4. **API: who is this?** The token's signature, expiry, issuer and audience are verified. Role and status are loaded from the database, and the session row must still exist.
5. **API: may they do this?** Route dependencies check role, feature access, enrolment and device.
6. **Database: second opinion.** The query runs as `wingz_api` in a transaction carrying the caller's id, and row-level security filters every table.
7. **Response.** Errors always have one shape: `{"error": {"code", "message", "request_id", "details"}}`.

Interactive screens call the same API from the browser through the same-origin gateway, which attaches the token on the server after a CSRF check.

**Outside a request:** the email outbox sender, the daily encrypted backup, and the stale-upload sweep (which piggybacks on admin requests).

## 6. Roles and feature access

| Role | How the account is made | Can do |
| --- | --- | --- |
| `user` | Self sign-up, email confirmed | Features open to all logged-in users (by default, the library) |
| `student` | Created by an admin with a temporary password that must be changed at first sign-in | Enrolled courses and enrolled-only features, on up to 2 devices, one at a time |
| `trainer` | Added by an admin in Team | Resume and LinkedIn reviews, their own counselling sessions, question bank review, quiz questions |
| `admin` | Promoted in the database (first one by hand), then through Team | Everything under `/admin` |

- A role is a column in `app.profiles`. It is never read from the token or sign-up metadata, and a trigger stops anyone but an admin changing it.
- **Feature access** is the table `app.feature_access`, edited at `/admin/features`. Each feature is in one of four modes: all logged-in users, enrolled students, specific courses, or coming soon.
- The database function `app.feature_allowed()` gives the answer; the web app only reflects it.

## 7. Features, student side

| Feature | What it does |
| --- | --- |
| Home dashboard | Activity heatmap, streak, weekly chart, next lesson, recent quizzes with rank, next counselling session |
| Courses | 5 courses and 30 topics; modules and lessons with Basic, Intermediate and Advanced levels; videos, PDFs, documents and links |
| Video | Plays in the site with a moving name-and-phone watermark; resumes from the saved position |
| Progress | Mark a lesson complete; course completion |
| Quizzes | One attempt; timer and scoring on the server; autosave survives a refresh; right and wrong answers shown only after the quiz closes |
| Leaderboard | Per-quiz rankings and last week's toppers |
| Library | Newsletters, articles, videos and novels as links or files |
| Resume review | Upload a resume (5 MB limit); up to three waiting at a time |
| LinkedIn review | Submit a `linkedin.com` profile link for trainer feedback |
| Counselling | Pick a trainer, day and time in India time; move or cancel until the cut-off; calendar file; meeting link shown only to the student who booked |
| Companies and question bank | Company hiring guides and interview questions, with filters, bookmarks, progress and a recorded answer reveal |
| AI practice | Mock interview and extempore, with in-browser speech or typing; shows "Coming soon" until a key is set |
| Fees | Own fee status, payments, and any referral discount |
| Sign-up with referral code | A code entered at sign-up gives a discount when the academy enrols the person |
| Notice board | Topics of the week: GD topics, reading sets and vocabulary, one board a week from Monday (India time), with earlier weeks; a card on the home page |
| Practice sets | Reading comprehension and parajumbles; started and scored by the server; retakes allowed; optional time limit; review with explanations after submitting |
| CAT corner | CAT practice sets with level filter and best score, progress by kind, CAT courses |
| MBA corner | Case studies, presentation topics and effective presentations, with PDFs through signed links; only for students of the course an admin picks |
| Movies | Recommended films with phrases to notice and a task; featured first; filters |
| Fun Fact | Meaning Match, Fill the Blank and Word Scramble on the word bank; points, streak, personal best and a weekly top ten, separate from quiz rankings |
| Internships and jobs | Real, current listings from an official jobs API and from the academy, matched to a career profile made from the student's resume; High, Medium or Low match, skills they have and skills to build, an on-demand explanation; Apply opens the employer's page |

Student routes: `ai-practice`, `cat`, `companies`, `counselling`, `courses`, `fees`, `fun-fact`, `leaderboard`, `library`, `linkedin-review`, `mba`, `movies`, `notice-board`, `practice`, `question-bank`, `quizzes`, `resume-review`.

## 8. Features, admin and staff side

Full detail: `docs/ADMIN_GUIDE.md`.

| Screen | What it does |
| --- | --- |
| Dashboard | Overview numbers and lists, including the count of security flags |
| Students | Add a student (temporary password shown once), search, filter, edit details and enrolments, block and unblock, reset password, remove devices, upgrade a free account |
| Content | Courses, modules and lessons; draft and publish; reorder; resumable direct uploads |
| Quizzes | Create, add questions singly or by bulk paste, set opening, closing and duration, publish, rescore, export results |
| Fees | Record payments, void with a reason (never edit or delete), who owes what, expiring access, top dues, course reports, CSV export |
| Referral codes | Create percent or fixed-rupee codes with optional limits and dates; switch off; copy code or sign-up link; list sign-ups |
| Reviews | Queue of resume and LinkedIn submissions; trainers and admins give feedback; only admins delete |
| Library | Add, order, publish and remove items |
| Counselling | Trainers set a meeting link, weekly hours and exceptions; admins see all bookings, cancel any, export CSV and set up any trainer |
| Question bank | Admin imports files as drafts; trainers and admins review, edit, approve or reject companies, rounds and questions |
| GD topics, word bank, practice sets | Trainers and admins build the banks; bulk paste for words and questions; draft and publish; attempts and average per set |
| Notice board | Build one board a week from the banks; save as draft, publish ahead |
| MBA corner | Three ordered lists, with PDF upload |
| Movies | Admins add, edit, order, feature, publish and delete films |
| Access | Set each feature's mode |
| Team | Add trainers and admins, change a role, remove someone (never yourself or the last admin) |
| Settings | Bounded numbers for booking and AI limits; shows waiting emails |
| Audit log | Every sign-in and every staff change; append-only |

Admin routes: `audit`, `content`, `counselling`, `features`, `fees`, `gd-topics`, `library`, `mba`, `movies`, `notice-board`, `practice`, `question-bank`, `quizzes`, `referrals`, `reviews`, `settings`, `students`, `team`, `words`.

## 9. Database

All tables live in the Postgres schema `app`, which Supabase's public data API does not expose. The browser-facing roles `anon` and `authenticated` have no rights on it.

**Tables currently defined (after the Phase 3 drops):** `access_log`, `ai_call_counts`, `ai_provider_usage`, `ai_sessions`, `ai_turns`, `ai_usage`, `asset_progress`, `audit_log`, `bookings`, `companies`, `company_rounds`, `course_modules`, `courses`, `email_outbox`, `enrollments`, `extempore_topics`, `feature_access`, `feature_access_courses`, `idempotency_keys`, `lesson_assets`, `lesson_progress`, `lessons`, `library_items`, `payments`, `profiles`, `question_progress`, `questions`, `quiz_answer_keys`, `quiz_attempt_answers`, `quiz_attempts`, `quiz_questions`, `quizzes`, `referral_codes`, `referral_redemptions`, `security_flags`, `service_keys`, `settings`, `submissions`, `trainer_availability`, `trainer_availability_exceptions`, `trainer_profiles`, `upload_rules`, `uploads`, `user_devices`.

Phase 3 dropped seven empty first-draft tables. Four are gone for good (`ai_messages`, `counselling_slots`, `question_bank_items`, `question_bank_answers`); three were recreated in their final shape (`bookings`, `companies`, `ai_sessions`).

**Migrations (39 files)**

| Group | Files | Contents |
| --- | --- | --- |
| Phase 1 | `20261223000100` to `…600` | Schema, `wingz_api` role, profiles, catalog, enrolments, payments, fee views, quizzes, library, feature access, devices, audit and access logs, security flags, idempotency keys, RLS on every table, seed of 5 courses and 30 topics |
| Phase 2 | `20261224000101` to `…111` | Content publishing, uploads and type rules, progress, quiz timing and scoring, leaderboard, students and team, fees, reviews, library, audit additions, privileges, first security-review fixes |
| Phase 3 | `20261225000201` to `…206` | Settings, email outbox, counselling, question bank, AI practice, privileges |
| Phase 3 fixes | `20261226000302` to `…305` | AI call caps, counselling fixes, policies evaluated once per statement, reschedule limits |
| Speed and dashboard | `20261227000401` to `…403` | `request_context`, student dashboard function, asked-features variant |
| Referrals | `20261228000501` | Referral codes and redemptions |
| Client features, phase 1 | `20261229000601` to `…608` | GD topics, word bank, practice sets, notice board, CAT corner and `courses.corner`, movies, MBA corner with its upload purpose, Fun Fact |
| Client features, phase 3 | `20261231000801` to `…803` | Job sources, listings and sync history; career profiles, resume readings, matches and explanations (owner only); matching and the opportunities read functions; index rebuild |
| Client features, phase 2 | `20261230000701` to `…704` | pgvector chunks, indexing outbox, retrieval, AI limits and call log; writing prompts, attempts and reviews with the prompt-picture upload purpose; GD brainstorming sessions |

**Design rules in the schema**
- **Fee totals are worked out, never stored.** The views `enrollment_fee_summary` and `student_fee_summary` add up enrolments and payments on read.
- **Courses and topics are rows**, not a JavaScript file.
- **Concurrency rules live in functions and constraints:** one quiz attempt, one booking per slot (exclusion constraints), daily limits, payment idempotency. The API maps their `WZxxx` error codes in `app/core/errors.py`.
- **The caller's identity travels as a transaction-local setting** (`app.user_id`, `app.session_id`), so it works behind a pooler and cannot leak between requests.
- **Public ids are random UUIDs.**
- **Payments cannot be edited or deleted**, only voided with a reason.
- **The audit log is append-only** for the API role.

## 10. API

Base path `/api/v1`. The prefix says who may call:

| Prefix | Who |
| --- | --- |
| `/admin/*` | Admins only |
| `/staff/*` | Admins and trainers |
| everything else | The signed-in user, checked against feature access, enrolment and (for paid content) the current device |
| `/health`, `/health/ready`, `/referral-codes/check` | The only routes that need no sign-in |

**Modules (`apps/api/app/modules`):** `health`, `me`, `devices`, `dashboard`, `catalog`, `uploads`, `quizzes`, `leaderboard`, `fees`, `reviews`, `library`, `counselling`, `companies`, `ai_practice`, `referrals`, the admin modules (`admin_audit`, `admin_content`, `admin_features`, `admin_fees`, `admin_library`, `admin_quizzes`, `admin_referrals`, `admin_reviews`, `admin_settings`, `admin_students`, `admin_team`) and the staff modules (`staff_counselling`, `staff_question_bank`).

**Route groups**

| Area | Routes |
| --- | --- |
| Account | `GET/PATCH /me`, `/me/dashboard`, `/me/device`, `/me/devices`, `/me/fees`, `/me/payments`, `POST /me/password`, `POST /me/session` |
| Learning | `/courses`, `/courses/{id}`, `/lessons/{id}`, `/lessons/{id}/progress`, `/lesson-assets/{id}/link`, `/lesson-assets/{id}/position`, `/media` |
| Quizzes | `/quizzes`, `/quizzes/{id}/start`, attempt `answers`, `submit`, `review` |
| Leaderboard | `/leaderboard/quizzes`, `/leaderboard/quizzes/{id}`, `/leaderboard/toppers` |
| Library and reviews | `/library`, `/reviews/resume`, `/reviews/linkedin` |
| Uploads | `POST /uploads`, `/uploads/{id}`, `/parts`, `/complete` |
| Counselling | `/counselling/trainers`, `/slots`, `/limits`, `/bookings`, booking `cancel`, `reschedule`, `calendar.ics` |
| Question bank | `/companies`, `/companies/{slug}`, `/question-bank/questions`, `/filters`, `/summary`, question `progress`, `reveal` |
| AI practice | `/ai/status`, `/ai/interview/options`, interview `sessions`, `answers`, `finish`; extempore `sessions`, `speech`; `/ai/sessions`, `abandon` |
| Referrals | `POST /referral-codes/check`; admin `referral-codes` CRUD and `redemptions` |
| Staff | Counselling profile, availability, exceptions, bookings, outcome; question bank companies, rounds, questions and bulk review; quiz questions, bulk paste, reorder, rescore, results; submissions queue and review |
| Admin | Students, users, enrolments, payments, fees reports and CSV exports, courses, modules, lessons, assets, library, quizzes, features, settings, team, audit, outbox, counselling, question bank import, uploads cleanup, overview |

**Conventions**
- Each module owns its routes, models and SQL; modules do not import each other.
- Request models reject unknown fields; response models list fields explicitly.
- Every value is a bound parameter (ruff `S608` and a test guard this).
- Lists are paginated with page size capped at 100; requests are capped at 1 MB.
- Creating a student, recording a payment and booking are idempotent through an `Idempotency-Key` header.
- `apps/api/openapi.json` is generated and committed; the web types are generated from it; CI fails if either is stale.

## 11. Web app

```
apps/web/src
  proxy.ts            CSP, session refresh, signed-out redirect
  env.ts              public settings (validated)
  env.server.ts       server-only settings (validated)
  lib/supabase/server the only Supabase client: server-side, cookie-based
  lib/auth/           sign-in actions, session completion, page guard, device id, referral
  lib/api/            typed clients (server and browser), error type
  lib/security.ts     CSRF check, CSP builder, redirect and path filters
  components/ui       design-system primitives
  components/shell    app frame, navigation, theme toggle, watermark
  features/           admin, ai-practice, auth, counselling, fees, home, landing,
                      leaderboard, learn, library, question-bank, quiz, reviews
  app/                (auth), (student), admin, api gateway, auth callbacks,
                      change-password, design previews, welcome
```

- **Auth forms are server actions** (plain HTML forms), so sign-in works before scripts finish loading on a slow phone.
- **Richer admin forms** use React Hook Form + Zod; the server validates again.
- **Admin pages are gated on the server:** every admin page calls `requireAdmin()` (or `requireStaff()` for the review queue), and a unit test fails the build if one lacks it.
- **Theme choice is stored in a cookie**, so the server renders the right theme with no flash.
- **Design preview pages** (`/design/*`) exist only when `DESIGN_PREVIEW=1`.
- **Public landing page** and a `welcome` route exist alongside the signed-in app.
- **Scripts:** `dev`, `build`, `start`, `lint`, `format`, `typecheck`, `test`, `test:e2e`, `test:e2e:flows`, `api:types`.

## 12. Design system

Full detail: `docs/DESIGN.md`. The current look is called **"first light"**: warm paper, deep ink and a sunrise used sparingly.

`ARCHITECTURE.md` and decisions 20 and 21 still describe the earlier look (monochrome, saffron accent, system fonts only). `DESIGN.md` is newer and matches the "new visual identity" commit, so it is followed here.

- **Themes:** warm paper is the default; a dark theme follows the toggle or the system setting.
- **Key colours (light / dark):** page `#fbf6ee` / `#131120`, text `#1b1a2e` / `#f7f1e7`, accent `#b4410e` / `#ffa25e`, sunrise `#f6a723`, `#e2573a`, `#b8306a`, data teal `#0c6b72` / `#62cfd4`.
- **Type:** Fraunces for headings and big figures, Figtree for everything else, self-hosted through `next/font/local`, subset to Latin with Indian-name diacritics and the rupee sign. Body text is 16px.
- **Contrast:** every text and background pair is checked against WCAG AA on each test run by `tests/unit/tokens.test.ts`.
- **Layout:** mobile first; a bottom tab bar on phones, a sidebar on desktops; touch targets of at least 44px.
- **Components:** button, field, select, card, badge, alert, dialog, progress, avatar, skeleton, empty state, and `LoadProblem` (separate screens for not found, not allowed and could not load).

## 13. Security

Full detail: `docs/SECURITY.md` (threat model, every control, its location and its test).

**What is protected:** paid course content, quiz answer keys and scores, students' personal data, admin powers, and availability on free tiers.

**Controls by area**

| Area | Main controls |
| --- | --- |
| Nothing valuable in the browser | Only the Supabase URL and publishable key are public; no source maps or console logs in production; CI greps the built bundle for secret names; gitleaks scans history and working tree |
| Authentication | Token verified on every request; httpOnly, Secure, SameSite cookies; rotating refresh tokens; logout and block take effect on the next request; forced change of temporary passwords; forms do not reveal which emails exist; safe post-login redirect |
| Authorization | Roles from the database only; one shared dependency for role, feature and enrolment; RLS on every table, deny by default; least-privilege `wingz_api` role |
| Input and files | Unknown fields rejected; bound parameters only; file type decided from the bytes; macro-enabled and legacy Office files refused; size limits per kind (resume 5 MB, video 2 GB, audio 200 MB, PDF and others 50 MB); CSV cells neutralised against formulas |
| Web and API hardening | CSP with per-request nonce; HSTS; no framing; CORS limited to our origin; CSRF by Origin plus `X-Requested-With: wingz-web`; `Sec-Fetch-Site` check on reads too; rate limits per user and per IP; generic errors in production |
| Content protection | Two-step signed media links bound to user, session and purpose; name-and-phone watermark on pages and over video; no native video controls; 2-device limit; every lesson and file open logged; flag at more than 25 lessons in 10 minutes |
| Logging | Sign-ins, denied requests and every admin write logged; no passwords, tokens, query strings or raw addresses in logs; client address stored as a keyed hash |
| Counselling | Double booking impossible by constraint; limits decided by the database; meeting link only for the booker, only while booked; blocking a student releases their sessions |
| Question bank | Everything imported is a draft; students see approved rows only; answers come only from a recorded reveal call; never labelled official |
| AI practice | No identity sent to the provider; emails, numbers and the caller's own name removed before sending and storing; model has no tools or data; reply validated against a schema and shown as plain text; per-student and academy-wide limits in the database |
| Operations | Operator scripts refuse the live project without `--confirm-target`; backups encrypted and tamper-evident; error reports rebuilt from an allow-list |
| Referrals | The sign-up check answers only "usable or not", is rate limited per address and reachable only through the web server; claims are written only by database functions and the limit holds under simultaneous claims |

**Reviews so far**
- **Phase 2:** two independent reviewers found no Critical or High issues; the API review found 2 Medium and 8 Low, the web review 3 Medium and 8 Low. All were fixed except items under "Known gaps".
- **Phase 3:** 0 Critical, 0 High, 8 Medium, 12 Low. All Medium findings are fixed with tests; the fixes have not been independently re-reviewed.
- **OWASP Top 10 (2021) and API Top 10 (2023):** each item is mapped in `SECURITY.md`. Most are addressed and tested; logging and monitoring is partly addressed because nobody is alerted when a flag is raised.

## 14. Testing

| Suite | Where | Notes |
| --- | --- | --- |
| API tests | `apps/api/tests` | Run on a throwaway local Postgres (`pgserver`) with the real migrations; Supabase Auth is replaced by a fake; they never contact a hosted project |
| Attack tests | `apps/api/tests/test_attacks.py` | Call the API as an attacker would, with real signed tokens; walk every route for authentication and every admin route for role |
| SQL tests | `apps/api/tests/sql` | Row-level security and database functions |
| Web unit tests | `apps/web/tests/unit` | Vitest and Testing Library; include the admin-guard, no-secrets, token-contrast and gateway tests |
| End-to-end smoke | `apps/web/tests/e2e/smoke.spec.ts` | Production build with made-up settings; runs in CI |
| End-to-end flows | `apps/web/tests/e2e/flows` | Five journeys on a full stack: student creation, login, lesson playback, quiz, booking. 16 tests; run locally, not in CI |

- **Totals recorded in `SECURITY.md`:** API 1126 tests, web 1106 unit tests, 9 end-to-end checks. The referral work has added tests since; I did not re-run the suites.
- **End-to-end script against the development project:** 39 checks pass with a local stand-in for R2.
- **Flows need** `E2E_ADMIN_EMAIL`, `E2E_ADMIN_PASSWORD` and a running stack; without them every flow is skipped. See `docs/E2E_TESTS.md`.

## 15. CI and automation

| Workflow | What it does |
| --- | --- |
| `ci.yml` | Secret scan (gitleaks, whole history and working tree); API lint, format, types, tests, OpenAPI freshness, `pip-audit`; API Docker image build; web typed-client freshness, lint, format, types, unit tests, `pnpm audit`, smoke test, check for secrets and source maps in the bundle |
| `backup.yml` | Daily at 20:30 UTC: back up the database, upload, verify, prune. Never run on GitHub in its current form |
| `uptime.yml` | Health check every five minutes, day and night, to keep the free staging API awake |
| Dependabot | Dependency update alerts |

A `pg_cron` job in the development database (`wingzhub-api-uptime-check`) runs the same health check, because GitHub's scheduler proved unreliable.

## 16. Performance

Full detail: `docs/PROGRESS.md` (budget), `docs/PERFORMANCE_API.md`, `docs/LOAD_TEST.md`.

**Budget, measured 23 Dec 2026 with Lighthouse on a mid-range Android profile over slow 4G**

| Measure | Budget | Result |
| --- | --- | --- |
| Largest content visible | 2.5 s | Not met in the development setup: 2.26 to 2.56 s simulated, 2.4 to 4.9 s with applied throttling |
| Main thread blocked | 300 ms | Pass (0 to 12 ms; 27 to 104 ms at 10x CPU) |
| Layout shift | 0.1 | Pass (0 on all seven pages) |
| JavaScript per student page | 170 kB | 160 to 193 kB gzip (four pages over); 132 to 159 kB as Brotli (all under) |
| Admin code on student pages | none | Pass |

- **The remaining delay is geography.** The development database is in Ireland, about 165 ms per round trip from India. It must be re-measured on the production stack.
- **Bundle reductions:** hand-built account menu and More sheet replaced Radix dropdown and dialog (36 kB to under 4 kB); `tailwind-merge`, `@radix-ui/react-dropdown-menu` and `@radix-ui/react-slot` were removed.

**API round trips, 24 Dec 2026.** On staging each statement costs about 23 ms (API in Frankfurt, database in Ireland). The changes cut two to five round trips per request:

| Route | Before | After |
| --- | ---: | ---: |
| Student `/me` | 6 trips, 145 ms | 4 trips, 104 ms |
| Student `/me/device` | 5 trips, 115 ms | 3 trips, 76 ms |
| Student `/quizzes` | 10 trips, 250 ms | 5 trips, 143 ms |
| Admin `/admin/overview` | 8 trips, 253 ms | 4 trips, 148 ms |

How: one statement (`app.request_context`) for caller, features and device; the connection reset rides with the COMMIT; fewer statements in home-page routes; warm connections; prepared statements by default; a verified token is remembered until it expires.

**Load test** (local Postgres 16, 3,000 students, 20 calls in flight for 75 seconds): 107 requests a second with p95 of 597 ms before, and 720 a second with p95 of 65 ms once policy helpers were evaluated once per statement. That change shipped as migration `…304`.

## 17. Hosting and deployment

Full detail: `docs/DEPLOYMENT.md`, decisions 29, 31, 34 and 35.

**Staging, as deployed on 24 Dec 2026**

| Part | Where | Address |
| --- | --- | --- |
| Web app | Vercel free plan, functions in Frankfurt | `https://wingzhub.vercel.app` |
| API | Render free plan, Frankfurt, Docker | `https://wingzhub-api.onrender.com` |
| Database and sign-in | Development Supabase project (Ireland) | |

- The web app is deployed by hand with `vercel deploy --prod` in `apps/web`; the API redeploys on every push to `main`.
- Render stops a free service after 15 minutes idle; the uptime check keeps it awake day and night, and every page opened on the web app nudges it.
- Not connected on staging: file storage, email, AI practice, CAPTCHA.
- Still to do: set the Supabase Site URL and redirect list to the Vercel address.

The opening of `DEPLOYMENT.md` still says "nothing has been deployed"; the staging section further down is newer.

**Hosting choices over time**

| Date | Choice | Note |
| --- | --- | --- |
| 23 Dec | Recommended: Cloudflare Workers (web) and Google Cloud Run in Mumbai (API) | Only free option in the same city as a Mumbai database; Cloud Run needs a card |
| 23 Dec | Owner chose Railway (API) and Vercel (web) | Railway is paid past a 30-day trial; Vercel Hobby's terms limit it to non-commercial use |
| 24 Dec | Staging API moved to Render free plan | Railway's trial had expired |

**Production plan:** a new Supabase project in Mumbai (`ap-south-1`), the API in or next to that region, then the web functions next to the API. Nothing in the code is tied to a host: the API is one Docker image and the web app is a standard Next.js build.

**What production needs:** a Supabase project in Mumbai, a Cloudflare account (R2 and Turnstile), a host for the API and web app, a domain (the one unavoidable cost), a Resend account or SMTP mailbox, and optionally a Groq key and a Sentry account.

**Update order:** push to `main` with CI green, apply new migrations with `--production --confirm-target <ref>`, redeploy the API, then the web app.

## 18. Configuration

**API (`apps/api/.env`)**

| Group | Settings |
| --- | --- |
| Core | `ENVIRONMENT`, `LOG_LEVEL`, `DATABASE_URL`, `MIGRATION_DATABASE_URL`, `DB_STATEMENT_CACHE_SIZE` |
| Supabase | `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_JWT_SECRET`, `PRODUCTION_SUPABASE_REF` |
| Web trust | `WEB_ORIGINS`, `PROXY_SHARED_SECRET`, `MEDIA_SIGNING_KEY` |
| Storage | `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_ENDPOINT_URL` |
| Email | `RESEND_API_KEY`, `EMAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_FROM`, `SMTP_STARTTLS`, `OUTBOX_WORKER_KEY`, `OUTBOX_INTERVAL_SECONDS` |
| AI | `GROQ_API_KEY`, `GEMINI_API_KEY`, `GEMINI_ENABLED` |
| Errors | `SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `SENTRY_RELEASE`, `SENTRY_TRACES_SAMPLE_RATE` |

**Web (`apps/web/.env.local`)**

| Group | Settings |
| --- | --- |
| Public | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `NEXT_PUBLIC_GOOGLE_AUTH_ENABLED` |
| Server only | `API_URL`, `PROXY_SHARED_SECRET`, `STORAGE_ORIGINS`, `TRUSTED_IP_HEADER`, `TRUSTED_PROXY_HOPS`, `DESIGN_PREVIEW` |

- In production the API refuses to start if origins are not https, the shared secret is missing, or the demo AI provider is selected.
- `TRUSTED_IP_HEADER` is `CF-Connecting-IP` on Cloudflare and `x-vercel-forwarded-for` on Vercel.
- Never set `DESIGN_PREVIEW` on a public site.

## 19. Operator scripts

Run from `apps/api`. Each prints the database host and project it is about to use, refuses any remote database while `PRODUCTION_SUPABASE_REF` is empty, and needs `--production --confirm-target <project ref>` to write to the live project.

| Command | Purpose |
| --- | --- |
| `uv run python -m scripts.migrate status` / `apply` / `set-api-password` | Migrations and the `wingz_api` password |
| `uv run python -m scripts.export_openapi` | Regenerate `openapi.json` |
| `uv run python -m scripts.import_question_bank --admin-email <admin> --dry-run` | Import the company files as drafts |
| `uv run python -m scripts.send_outbox` | Send waiting emails once |
| `uv run python -m scripts.backup_db` | Encrypted backup to R2 |
| `uv run python -m scripts.restore_db --from <backup> --verify-only` | Verify or restore a backup |
| `uv run python -m scripts.migrate_old_data` | Copy old-app data; dry run by default |
| `uv run python -m scripts.seed_demo seed` / `lint` | Demo data; never for the live project |
| `uv run python -m scripts.load_test` | Load test |
| `uv run python -m scripts.index_content --all` / `--rebuild` | Work the search index queue; rebuild the index from source text |
| `uv run python -m scripts.sync_jobs` | Fetch job listings once |
| `uv run python -m scripts.eval_ai --fake` / `scripts.eval_jobs --fake` | Measure retrieval, reply shape and job matching |
| `uv run python -m scripts.latency_bench --rtt-ms 20` | Model round-trip latency locally |

## 20. Backups and restore

Full detail: `docs/BACKUP_AND_RESTORE.md`.

- **Why:** the Supabase free plan has no backups you can restore yourself.
- **What is in a backup:** every table of schema `app`, plus sign-in accounts (`auth.users`, `auth.identities`) when the backup user can read them. Not included: files in R2, sessions, and the table definitions (those are the migrations in git).
- **Format:** the script's own CSV-plus-manifest format with a row count and SHA-256 per table, not `pg_dump`.
- **Encryption:** gzip, then AES-256-GCM in 64 KiB chunks with a per-file key derived by HKDF-SHA256. A changed, cut-off or reordered file is refused.
- **Upload:** `backups/YYYY/MM/DD/<time>-<migration>-<random>.wzbak`, downloaded again and compared before anything old is deleted.
- **Retention:** newest of each day for 14 days, each week for 8 weeks, each month for 6 months; the 3 newest are never deleted.
- **Pruning stops** (and the run fails) if the bucket holds anything the script would not have made itself.
- **The key:** `BACKUP_ENCRYPTION_KEY`, kept in the GitHub Environment `backups` and the owner's password manager. If it is lost, every backup is lost.
- **Status:** tested locally; never run against real R2 or on GitHub Actions in this form.

## 21. Demo data

Full detail: `docs/DEMO_DATA.md`. For development and staging only; the script refuses the live project.

| What | How many |
| --- | --- |
| Students | 14 (one blocked, one showcase student "Aditi Sharma") |
| General users / trainers | 2 / 2 |
| Enrolments / payments | 27 / 33 |
| Lessons | 61 across the 30 topics |
| Quizzes | 8, with 75 questions |
| Library items | 12 |
| Counselling sessions | 8 |
| GD topics / words | 12 / 80 |
| Practice sets | 10 (6 reading, 4 parajumble), 47 questions |
| Notice boards | 3 (last week, this week, next week as a draft) |
| Movies | 10 |
| MBA corner | 6 case studies, 8 presentation topics, 4 presentations (text and links) |
| Lesson opens | about 900, which drive the heatmap and streak |

- Everything is invented: emails end in `@wingzhub.dev`, phone numbers are in an unused range.
- Content lives as editable JSON in `content/demo/`; check edits with `seed_demo lint`.
- Deliberately absent: files and videos, resume and LinkedIn reviews, AI sessions, queued emails.

## 22. Migrating the old data

Full detail: `docs/MIGRATING_OLD_DATA.md`.

`scripts/migrate_old_data.py` copies students, enrolments, payments, content, library items, quizzes and submissions from the old database.

- **The old database is only read**, and never the live project directly: restore its dump into a scratch database first.
- **A dry run is the default**; a real run needs `--i-understand-this-writes` and `--confirm-target`.
- **All or nothing:** the real run is one transaction.
- **Nothing is dropped quietly:** unmovable rows are listed with a reason, and per-student payment totals must match exactly.
- **Old passwords are never copied.** Each student gets a new account with a random password; previously blocked students are created banned.
- **Accounts matched by email** that the script did not create must be approved one by one before a real run.
- **Status:** tested on a copy rebuilt from the old frontend's code. The real dump has not been seen and may differ.

## 23. Decisions log

Full detail and reasons: `docs/DECISIONS.md`.

| # | Decision |
| --- | --- |
| 1 | One API service, one database, no queues |
| 2 | The browser never talks to Supabase or the database |
| 3 | All tables in schema `app`, not `public` |
| 4 | The API connects as `wingz_api`, with no superuser or bypass-RLS rights |
| 5 | RLS carries the caller's identity through a transaction setting |
| 6 | Raw SQL with asyncpg and bound parameters, no ORM |
| 7 | Roles come from the database on every request |
| 8 | Logout and block take effect on the next request |
| 9 | Fee totals are derived |
| 10 | Quiz answer keys sit in their own table |
| 11 | Idempotent writes use an `Idempotency-Key` header |
| 12 | Rate limits are kept in the API's memory (one instance) |
| 13 | `X-Forwarded-For` is trusted only with a shared secret |
| 14 | A guard refuses the live project |
| 15 | Tests run on a throwaway local Postgres |
| 16 | Session in httpOnly cookies; Supabase called only from the web server |
| 17 | A same-origin gateway instead of browser calls to the API |
| 18 | CSRF protection is an Origin check plus a custom header |
| 19 | Auth forms use server actions; the admin form uses React Hook Form + Zod |
| 20, 21 | System fonts and a saffron accent (superseded by the "first light" design) |
| 22 | Theme choice stored in a cookie |
| 23 | Admin pages are gated on the server |
| 24 | Design preview pages exist only with `DESIGN_PREVIEW=1` |
| 25 | TypeScript 5.9, not 7 |
| 26 | All files in a private R2 bucket, reached by presigned URLs |
| 27 | Media links are two-step |
| 28 | Plain signed video files, not encrypted-segment streaming (to be confirmed) |
| 29 | Production database and API belong in Mumbai |
| 30 | CAPTCHA is Cloudflare Turnstile |
| 31 | Recommended hosting: Cloudflare Workers and Cloud Run in Mumbai |
| 32 | AI provider: Groq first, Gemini optional |
| 33 | Sentry for errors, Resend for email |
| 34 | Owner chose Railway and Vercel |
| 35 | Staging API on Render's free plan with an honest health check |

**AI capacity on Groq's free plan** is shared by the whole academy: about 24 mock interviews and about 100 extempore sessions a day. Suggested starting limits are 1 extempore a day and 1 mock interview a week per student.

## 24. Current status

- **Git:** 160 commits on `main`, from 19 to 24 Dec 2026.
- **Phase 1** (foundation, auth, catalog, RLS): done.
- **Phase 2** (content, media, progress, quizzes, leaderboard, students, fees, reviews, library, team, audit, hardening): done. Browser QA found 1 blocker, 4 major and 19 smaller defects; 22 are fixed.
- **Phase 3** (settings, outbox, counselling, question bank, AI practice, backups, load test, launch docs): done. Task 12, the independent re-review of the fixes and the staging security scan, is still in progress.
- **After Phase 3:** new visual identity and public landing page, API round-trip reductions, student progress dashboard, staging deployment.
- **Client features, phase 1** (notice board, practice sets, CAT and MBA corners, movies, Fun Fact, with their staff screens): done on branch `client-features`. Eight migrations, twelve API modules, ten student routes and six staff routes. Detail in `docs/PROGRESS.md` and decision 36. Phase 2 (Writing section, GD brainstorming with AI review) and phase 3 (internships and jobs) are not started.
- **Client features, phase 2** (AI foundation with embeddings, indexing and retrieval; Writing with Essay, Story and timed PPDT; GD brainstorming; staff writing prompts; AI health): done on branch `client-features`. Four migrations, four API modules, four student routes and two staff routes. Detail in [PROGRESS.md](PROGRESS.md) and decision 37.
- **Client features, phase 3** (internships and jobs matched to the resume: job sources and sync, career profile from a resume, matching, on-demand explanation, staff openings and admin sources; evaluation, load test and a security review across the three phases): done on branch `client-features`. Three migrations, three API modules, three student routes and one staff route. Decision 38; `docs/AI_AND_SEARCH.md`.
- **Referral codes** (committed on branch `client-features`). 22 modified files and 10 new ones (about 2,186 lines added): migration `20261228000501`, `referrals.py`, `admin_referrals.py`, `test_referrals.py`, the admin referrals screen, the sign-up form, and docs.

**How referral codes work**
1. An admin creates a code: 4 to 20 letters and numbers, a percentage or fixed-rupee discount, optional usage limit and dates.
2. A person enters one code at sign-up; a wrong, expired, switched-off or used-up code is refused on the form.
3. The code is claimed at the first sign-in (after email confirmation), so unconfirmed sign-ups cannot use up a limited code. The claim stores the discount as it was at that moment.
4. When an admin enrols the person and enters the full fee, the discount comes off the largest fee, once. A fixed discount never takes a fee below zero.
5. The student's page and their own Fees page show the code, the fee before discount and the amount taken off.

## 25. Blocked, known gaps and open questions

**Blocked on accounts or keys**

| What | Waiting for |
| --- | --- |
| Uploads, playback and backups against real R2 | R2 bucket and keys |
| Sign-up, reset and booking emails | An email provider and a domain |
| Real AI replies | A Groq (or Gemini) key |
| Old-data migration on real data | The dump of the old database |
| Automated security scan | Staging exists now; the scan has not been recorded as run |
| Error tracking | A Sentry account |
| CAPTCHA and Google sign-in | Turnstile and Google OAuth keys |

**Known gaps (24 are listed in `SECURITY.md`; the most important)**
1. No two-factor sign-in for admins.
2. Nobody is notified when a security flag is raised, and no screen lists flags.
3. Rate-limit counters are in memory, per instance, and reset on restart.
4. Video protections are not verified on real Firefox or iPhone.
5. Admin script files are public static files (labels and layout only; every action is enforced by the API).
6. The development project's secret key and database password should be rotated before wider use.
7. Device binding covers lessons, files and quizzes, not the course outline, leaderboard, fees or reviews.
8. AI redaction of typed personal details is best effort.
9. A provider outage costs students their daily AI use.
10. Half of the question bank comes from preparation-site collections, not first-hand candidate accounts.

**Left open on purpose**
- A blocked student who signs in fresh sees "Incorrect email or password".
- "Last week's toppers" uses a rolling seven-day window.
- Trainers receive the code of admin-only buttons on two screens (the API refuses the actions).
- An expired enrolment hides the meeting link but does not free the slot.

**Open questions for the owner**
1. Final production hosting (and whether Vercel's paid plan is needed for commercial use).
2. Whether Supabase's free plan is acceptable for the live academy: it pauses after about a week idle and has no self-serve backups.
3. Email provider and domain; Sentry account.
4. Confirm plain signed video files (decision 28).
5. Whether the JavaScript budget is restated as "170 kB as served (Brotli)".

**Recommended next engineering steps**
- Add a course-by-slug endpoint so the lesson and course outline pages make one call.
- Re-measure performance on the production stack.
- Check the hand-built menus on a real Android phone and iPhone Safari.

## 26. Before going live

1. Create the production Supabase project in Mumbai; apply migrations with `--production`; set a fresh `wingz_api` password.
2. In Supabase: email confirmation on, refresh-token rotation on, leaked-password protection if available, Turnstile added, site URL and redirect URLs set, custom SMTP configured.
3. Set `ENVIRONMENT=production`, real `WEB_ORIGINS`, and strong `PROXY_SHARED_SECRET` and `MEDIA_SIGNING_KEY`.
4. Create the private R2 bucket with the CORS rule and a rule that aborts incomplete uploads after one day; create a second bucket for backups.
5. Set `TRUSTED_IP_HEADER` and `STORAGE_ORIGINS` for the real host.
6. Make the first admin by hand: sign up, then `update app.profiles set role = 'admin' where email = '…';` as the migration user.
7. Run the pre-launch checks: real email sign-up and reset; upload and playback on a phone; an interrupted 200 MB upload; a booking with both emails; one AI interview and extempore; a backup and restore into a throwaway project; an OWASP ZAP baseline scan.
8. Go through "Known gaps" in `SECURITY.md`.

## 27. Running it locally

```bash
# API (http://127.0.0.1:8000)
cd apps/api
cp .env.example .env          # fill in the DEVELOPMENT project's values
uv sync
uv run python -m scripts.migrate apply
uv run python -m scripts.migrate set-api-password
uv run uvicorn app.main:app_factory --factory --port 8000

# Web (http://localhost:3000)
cd apps/web
cp .env.example .env.local
pnpm install
pnpm dev
```

Checks:

```bash
cd apps/api && uv run ruff check . && uv run mypy && uv run pytest
cd apps/web && pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e
```

Never point local work at the live Supabase project; use the development project only.

## 28. Doc index

| Doc | Covers |
| --- | --- |
| `README.md` | Quick start and operator commands |
| `docs/ARCHITECTURE.md` | How the system fits together |
| `docs/DECISIONS.md` | Each decision and its reason |
| `docs/SECURITY.md` | Threat model, controls, tests, known gaps |
| `docs/PROGRESS.md` | Phase status, blocked items, performance budget |
| `docs/DEPLOYMENT.md` | Putting it online; staging as deployed |
| `docs/ADMIN_GUIDE.md` | Running the academy day to day |
| `docs/DESIGN.md` | The "first light" look |
| `docs/BACKUP_AND_RESTORE.md` | Encrypted backups and restore |
| `docs/MIGRATING_OLD_DATA.md` | Copying data from the old app |
| `docs/DEMO_DATA.md` | The demo academy |
| `docs/E2E_TESTS.md` | End-to-end flows |
| `docs/LOAD_TEST.md` | Load test method and results |
| `docs/AI_AND_SEARCH.md` | Embeddings, retrieval, job sources and matching, limits, evaluation, changing a provider or model |
| `docs/PERFORMANCE_API.md` | Where a request's time goes |
| `docs/OLD_APP_OVERVIEW.md` | The old app and its risks |
| `content/question-bank/README.md` | Where the interview questions came from |
