# Phase 2 progress

Each task follows the same loop: database migration → API routes and attack tests → typed client regenerated → student and admin screens → independent security review and QA → fixes → commit.

Status words: **done**, **in progress**, **blocked**, **not started**.

| # | Task | Status | Notes |
| --- | --- | --- | --- |
| 0 | Groundwork: shared components, test storage, performance measurement | in progress | Components, upload helper and device check done. Performance measurement not set up yet |
| 1 | Content structure: courses, modules, lessons, levels, draft/publish, reorder | in progress | Built, reviewed for security, fixes in. Browser QA running |
| 2 | Media: direct upload to storage with progress and resume, signed playback, video resume | in progress | Built and proven end to end against a local S3-compatible server. Browser QA running. Not yet run against real R2 |
| 3 | Lesson progress and course completion | in progress | Built. Browser QA running |
| 4 | Quizzes: server-side timing and scoring, autosave, bulk paste, results, export | in progress | Built. Browser QA running |
| 5 | Leaderboard and last week's toppers | in progress | Built. Browser QA running |
| 6 | Students: search, filters, reset password, devices, upgrade user, edit enrolments | in progress | Built. Browser QA running |
| 7 | Fees and payments, CSV export, course reports, student fee page | in progress | Built. Browser QA running |
| 8 | Reviews: resume upload, LinkedIn submission, review queue | in progress | Built. Browser QA running |
| 9 | Library and library manager | in progress | Built. Browser QA running |
| 10 | Admin team with roles, audit log screen, dashboard additions | in progress | Built. Browser QA running |
| 11 | Hardening: section-8 risk tests, performance budget, full review, docs | in progress | Both independent security reviews done and every finding fixed. Each old-app risk has a named test (see SECURITY.md). Performance budget not measured yet |

Phase 2 state: API 391 tests, web 564 unit tests and 9 browser checks pass; CI is green. All Phase 2 migrations are applied to the development Supabase project. An end-to-end script (39 checks) passes against the development project with a local stand-in for R2.

# Phase 3 progress

Started on the owner's instruction to continue after Phase 2 without waiting for plan approval. Plan, with the agent and folders for each task:

| # | Task | Agent and folders | Status | Notes |
| --- | --- | --- | --- | --- |
| 1 | Database: settings, email outbox, counselling, question bank, AI practice | database: `supabase/migrations/2026122500020*`, `apps/api/tests/sql` | done | 32 database tests. Not yet applied to the development project |
| 2 | Research: hosting, AI providers, error tracking, email | research (no repo files) | done | Decisions 31 to 33 |
| 3 | Research: company hiring processes and sourced questions | content-research: `content/question-bank` | done | 199 draft questions, six companies. About half are from preparation-site collections, not candidate accounts; see its README |
| 4 | API: counselling, email outbox with calendar files, settings | backend-counselling: `app/modules/counselling.py`, `staff_counselling.py`, `admin_settings.py`, `app/integrations/email.py`, `app/core/ics.py`, `app/core/outbox.py` | in progress | |
| 5 | API: companies, question bank, import script | backend-questionbank: `app/modules/companies.py`, `staff_question_bank.py`, `scripts/import_question_bank.py` | in progress | |
| 6 | API: AI mock interview and extempore behind a provider interface | backend-ai: `app/modules/ai_practice.py`, `app/integrations/ai` | in progress | Built against a fake provider; no key yet |
| 7 | Screens: counselling (student, trainer, admin) | web-student, web-admin | not started | |
| 8 | Screens: companies and question bank, review queue | web-student, web-admin | not started | |
| 9 | Screens: mock interview and extempore with in-browser speech | web-student | not started | |
| 10 | Hardening: backups to R2 with a tested restore, error tracking, request logs, end-to-end tests, load test and indexes | backend, qa, lead | not started | |
| 11 | Launch: old-data migration script with dry run, README, deployment guide, admin guide | backend, lead | not started | |
| 12 | Independent security review and QA of Phase 3; staging security scan | security-reviewer, qa | not started | |

## Blocked

| What | Waiting for |
| --- | --- |
| Verifying upload and playback against real Cloudflare R2 | R2 bucket and keys. Until then, built and tested against a local S3-compatible stand-in |
| Sending sign-up and password-reset emails to real addresses | An email provider |
| Real AI replies in mock interview and extempore | A Groq (or Gemini) API key. Until then both show "Coming soon" |
| Booking confirmation emails actually sent | An email provider and a domain. Until then they wait in the outbox |
| Old-data migration run on real data | The dump of the old database. The script and its dry run are tested on a copy built from the old schema |
| Backups to R2 run for real | R2 bucket and keys |
| Automated security scan of the deployed site | A staging deployment (hosting choice: decision 31) |
| Error tracking switched on | A Sentry account (free) |

## Performance budget

Measured with Lighthouse, emulating a mid-range Android phone on slow 4G.

| Measure | Budget | Measured |
| --- | --- | --- |
| Largest content visible | 2.5 s | not measured yet |
| Main thread blocked | 300 ms | not measured yet |
| Layout shift | 0.1 | not measured yet |
| JavaScript on a student page (compressed) | 170 kB | not measured yet |
| Admin code loaded on student pages | none | not measured yet |
