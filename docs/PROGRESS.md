# Phase 2 progress

Each task follows the same loop: database migration → API routes and attack tests → typed client regenerated → student and admin screens → independent security review and QA → fixes → commit.

Status words: **done**, **in progress**, **blocked**, **not started**.

| # | Task | Status | Notes |
| --- | --- | --- | --- |
| 0 | Groundwork: shared components, test storage, performance measurement | in progress | |
| 1 | Content structure: courses, modules, lessons, levels, draft/publish, reorder | in progress | Database contract being written |
| 2 | Media: direct upload to storage with progress and resume, signed playback, video resume | not started | |
| 3 | Lesson progress and course completion | not started | |
| 4 | Quizzes: server-side timing and scoring, autosave, bulk paste, results, export | not started | |
| 5 | Leaderboard and last week's toppers | not started | |
| 6 | Students: search, filters, reset password, devices, upgrade user, edit enrolments | not started | |
| 7 | Fees and payments, CSV export, course reports, student fee page | not started | |
| 8 | Reviews: resume upload, LinkedIn submission, review queue | not started | |
| 9 | Library and library manager | not started | |
| 10 | Admin team with roles, audit log screen, dashboard additions | not started | |
| 11 | Hardening: section-8 risk tests, performance budget, full review, docs | not started | |

## Blocked

| What | Waiting for |
| --- | --- |
| Verifying upload and playback against real Cloudflare R2 | R2 bucket and keys. Until then, built and tested against a local S3-compatible stand-in |
| Sending sign-up and password-reset emails to real addresses | An email provider |

## Performance budget

Measured with Lighthouse, emulating a mid-range Android phone on slow 4G.

| Measure | Budget | Measured |
| --- | --- | --- |
| Largest content visible | 2.5 s | not measured yet |
| Main thread blocked | 300 ms | not measured yet |
| Layout shift | 0.1 | not measured yet |
| JavaScript on a student page (compressed) | 170 kB | not measured yet |
| Admin code loaded on student pages | none | not measured yet |
