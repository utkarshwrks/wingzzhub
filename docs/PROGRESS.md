# Phase 2 progress

Each task follows the same loop: database migration → API routes and attack tests → typed client regenerated → student and admin screens → independent security review and QA → fixes → commit.

Status words: **done**, **in progress**, **blocked**, **not started**.

| # | Task | Status | Notes |
| --- | --- | --- | --- |
| 0 | Groundwork: shared components, test storage, performance measurement | done | Components, upload helper, device check. Performance measured: see the table below |
| 1 | Content structure: courses, modules, lessons, levels, draft/publish, reorder | done | Built, reviewed for security, fixes in. Browser QA done; its findings fixed |
| 2 | Media: direct upload to storage with progress and resume, signed playback, video resume | done | Built and proven end to end against a local S3-compatible server. Browser QA done; its findings fixed. Not yet run against real R2 |
| 3 | Lesson progress and course completion | done | Built. Browser QA done; its findings fixed |
| 4 | Quizzes: server-side timing and scoring, autosave, bulk paste, results, export | done | Built. Browser QA done; its findings fixed |
| 5 | Leaderboard and last week's toppers | done | Built. Browser QA done; its findings fixed |
| 6 | Students: search, filters, reset password, devices, upgrade user, edit enrolments | done | Built. Browser QA done; its findings fixed |
| 7 | Fees and payments, CSV export, course reports, student fee page | done | Built. Browser QA done; its findings fixed |
| 8 | Reviews: resume upload, LinkedIn submission, review queue | done | Built. Browser QA done; its findings fixed |
| 9 | Library and library manager | done | Built. Browser QA done; its findings fixed |
| 10 | Admin team with roles, audit log screen, dashboard additions | done | Built. Browser QA done; its findings fixed |
| 11 | Hardening: section-8 risk tests, performance budget, full review, docs | done | Security reviews and browser QA done and their findings fixed (two QA items left open on purpose: see below). Performance budget measured twice (before and after a round of reductions): blocking time, layout shift and "no admin code" pass; scripts are 160 to 193 kB gzip against 170 kB (four pages over; all under as Brotli); load time is not shown to be met until measured with a database near the API |

Phase 2 state: an independent browser QA of every Phase 2 screen found 1 blocker, 4 major and 19 smaller defects; 22 are fixed with tests. Two are open: a blocked student who signs in fresh sees "Incorrect email or password" (Supabase checks the block before the password, so saying more would reveal the account), and "Last week's toppers" includes quizzes that closed in the last seven days up to now. All Phase 2 migrations are applied to the development Supabase project. An end-to-end script (39 checks) passes against the development project with a local stand-in for R2. Not done: nothing has run against real R2.

# Phase 3 progress

Started on the owner's instruction to continue after Phase 2 without waiting for plan approval. Plan, with the agent and folders for each task:

| # | Task | Agent and folders | Status | Notes |
| --- | --- | --- | --- | --- |
| 1 | Database: settings, email outbox, counselling, question bank, AI practice | database: `supabase/migrations/2026122500020*`, `apps/api/tests/sql` | done | 32 database tests. Applied to the development project |
| 2 | Research: hosting, AI providers, error tracking, email | research (no repo files) | done | Decisions 31 to 33 |
| 3 | Research: company hiring processes and sourced questions | content-research: `content/question-bank` | done | 199 draft questions, six companies. About half are from preparation-site collections, not candidate accounts; see its README |
| 4 | API: counselling, email outbox with calendar files, settings | backend-counselling: `app/modules/counselling.py`, `staff_counselling.py`, `admin_settings.py`, `app/integrations/email.py`, `app/core/ics.py`, `app/core/outbox.py` | done | 114 tests. Email senders tested with fakes only |
| 5 | API: companies, question bank, import script | backend-questionbank: `app/modules/companies.py`, `staff_question_bank.py`, `scripts/import_question_bank.py` | done | 120 tests. The six content files import as 199 drafts with nothing skipped |
| 6 | API: AI mock interview and extempore behind a provider interface | backend-ai: `app/modules/ai_practice.py`, `app/integrations/ai` | done | 190 tests against a scripted provider. Never run against a real provider |
| 7 | Screens: counselling (student, trainer, admin) | web-student, web-admin | done | Built, unit tested, browser QA done and its findings fixed |
| 8 | Screens: companies and question bank, review queue | web-student, web-admin | done | Built, unit tested, browser QA done and its findings fixed |
| 9 | Screens: mock interview and extempore with in-browser speech | web-student | done | Built, unit tested, browser QA done with a scripted AI provider. Speech tested against simulated browser APIs only; never run with a real microphone or a real provider |
| 10 | Hardening: backups to R2 with a tested restore, error tracking, request logs, end-to-end tests, load test and indexes | backend, qa, lead | done | Backups with a tested restore; error tracking (off until a key is set); request logs; load test (the fix was the policies, not indexes: migration 304); end-to-end flows for login, student creation, lesson, quiz and booking (docs/E2E_TESTS.md), run locally, not in CI. Video playback could not be checked end to end on a production build with local storage |
| 11 | Launch: old-data migration script with dry run, README, deployment guide, admin guide | backend, lead | done | Migration script with dry run, tested on a copy rebuilt from the old code. README, deployment guide, admin guide written. Nothing deployed |
| 12 | Independent security review and QA of Phase 3; staging security scan | security-reviewer, qa | in progress | Security review (0 Critical, 0 High, 8 Medium, 12 Low) and browser QA done; all Medium findings and all QA defects fixed. The fixes have not been re-reviewed or re-tested in a browser by an independent pass. Staging scan waits for a staging site |

# Client features, phase 2 progress

AI foundation, the Writing section and GD brainstorming. Rules: [CLIENT_FEATURES_RULES.md](CLIENT_FEATURES_RULES.md). Choices: decision 37. Branch `client-features`.

| # | Task | Status | Notes |
| --- | --- | --- | --- |
| 1 | Embeddings behind one interface, with a stand-in for tests | done | Gemini over httpx, 768 wide; off unless `EMBEDDING_PROVIDER=gemini` |
| 2 | Chunk store, indexing outbox with retries, one retrieval function | done | Migration 701; `app/core/indexer.py`, `chunking.py` |
| 3 | Grounded generation, redaction before every call, limits, call log | done | `app/core/grounded.py`; limits in Settings |
| 4 | AI health panel | done | `/admin/ai`: queue, failures with retry, today's use against the caps |
| 5 | Evaluation set and script | done | `evals/ai_fixture.json`, `scripts/eval_ai.py`, `tests/test_ai_eval.py`. With the stand-ins: recall at 5 is 1.0, schema-valid share 1.0 |
| 6 | Picture uploads for prompts | done | Migration 702; JPEG, PNG, WebP from the bytes, 1 MB, staff only |
| 7 | Writing: Essay, Story, timed PPDT, AI review, one revision, My writing | done | Migration 703; `writing`, `staff_writing` |
| 8 | GD brainstorming and My GD notes | done | Migration 704; `gd` |
| 9 | Student and staff screens, navigation, settings, audit labels | done | `/writing`, `/writing/[id]`, `/gd`, `/gd/[id]`; `/admin/writing`, `/admin/ai` |
| 10 | Demo data | done | `content/demo/writing.json` |
| 11 | Checks and review | done | See below |

**Features and their default modes.** Writing section, PPDT and GD brainstorming: enrolled students.

**Tests.** API: 1,340 before, 1,414 after. Web unit: 1,692 before, 1,742 after. End-to-end smoke: 29 before, 38 after.

**JavaScript on each new student page** (gzip of the built files a first load requests, against the 170 kB budget; Brotli in brackets):

| Page | Size |
| --- | --- |
| `/writing` | 166.3 kB (143.1) |
| `/writing/[id]` | 168.1 kB (144.6) |
| `/gd` | 169.0 kB (145.5) |
| `/gd/[id]` | 169.5 kB (145.9) |

All are inside the budget, the GD pages by about 1 kB. The editor and the PPDT flow load only when an attempt is open.

**Not verified:** Gemini embeddings and Groq reviews against the real services (no keys were used; tests use stand-ins); picture upload against real Cloudflare R2; the migrations on a hosted database.

**To do by hand:** apply migrations `20261230000701` to `…704` to the hosted database; set `GROQ_API_KEY`; optionally `EMBEDDING_PROVIDER=gemini` with `GEMINI_API_KEY`; set `INDEXER_WORKER_KEY` and store its hash ([DEPLOYMENT.md](DEPLOYMENT.md)); attach a picture to the demo PPDT prompt and publish it.

# Client features, phase 3 progress

Internships and jobs matched to the resume, and hardening across the three phases. Rules: [CLIENT_FEATURES_RULES.md](CLIENT_FEATURES_RULES.md). Choices: decision 38. How it works: [AI_AND_SEARCH.md](AI_AND_SEARCH.md). Branch `client-features`.

| # | Task | Status | Notes |
| --- | --- | --- | --- |
| 1 | Job sources behind one adapter interface | done | Himalayas (official API), academy openings, one documented empty slot switched off. No scraping; LinkedIn and Indeed are plain search links |
| 2 | Outbound allow-list | done | `app/core/outbound.py`: job sources and AI providers only, no redirects |
| 3 | Sync: budget, idempotent, backoff, closing rules, cap, dedupe | done | Migration 801; `app/core/jobs_sync.py`, `scripts/sync_jobs.py`, a loop in the API, **Sync now** |
| 4 | Resume to career profile: upload, paste or form | done | Migration 802; `resume_text.py` (child process, `pypdf`), `careers_worker.py`, `career_profile.py` |
| 5 | Matching: one chunk per listing and profile, hybrid rank, strength bands, Recent | done | `app.refresh_job_matches`; no model call |
| 6 | "Why this fits" on demand | done | `job_fit.py`; grounded, schema-checked, stored once, limited |
| 7 | Student screens | done | `/opportunities`, `/opportunities/[id]`, `/opportunities/profile` |
| 8 | Staff and admin screen | done | `/admin/opportunities`: openings, sources and sync, all listings |
| 9 | Feature access, navigation, settings, audit labels | done | Feature `opportunities` |
| 10 | Demo data | done | The showcase student's career profile only. No listing is seeded, by the owner's instruction |
| 11 | Evaluation | done | `evals/jobs_fixture.json`, `scripts/eval_jobs.py`, `tests/test_jobs_eval.py`: recall@10 1.00 and precision@5 1.00 with the stand-in embedder and with words alone |
| 12 | Load, latency, query plans | done | `LOAD_TEST.md`: 5,000 listings, `/opportunities` p50 32 ms, p95 86 ms |
| 13 | Backups and rebuild | done | New tables are in the backup; `index_content --rebuild` rebuilds the index from source text |
| 14 | Security review of the three phases | done | 0 Critical, 0 High, 2 Medium and 5 Low, all fixed (migration 803). `SECURITY.md` section 12 |

**Feature and its default mode.** Internships and jobs (`opportunities`): enrolled students.

**Tests.** API: 1,414 before, 1,507 after. Web unit: 1,742 before, 1,784 after. End-to-end smoke: 38 before, 44 after.

**JavaScript on each new student page** (gzip of the built files a first load requests, against the 170 kB budget):

| Page | Size |
| --- | --- |
| `/opportunities` | 157.6 kB |
| `/opportunities/[id]` | 165.7 kB |
| `/opportunities/profile` | 168.3 kB |

The uploader on the profile page loads only when a student chooses a file.

**Not verified:** the Himalayas API over the real network (tests use scripted responses); the similarity bands with a real embedding model (no key in development); resume upload against real Cloudflare R2; the migrations on a hosted database.

**To do by hand:** check Himalayas' terms; apply migrations `20261231000801` to `…803` to the hosted database; set `JOBS_WORKER_KEY` and store its hash under the name `jobs` (`DEPLOYMENT.md`); optionally `HIMALAYAS_API_KEY`; schedule `python -m scripts.sync_jobs` if the API host sleeps; with embeddings on, run `python -m scripts.eval_jobs` and enter the three values it prints in Settings; run one sync on staging and read the counts.

# Client features, phase 1 progress

Content sections, their staff screens and the vocabulary games. No AI. Rules: [CLIENT_FEATURES_RULES.md](CLIENT_FEATURES_RULES.md). Choices: decision 36. Branch `client-features`.

| # | Task | Status | Notes |
| --- | --- | --- | --- |
| 1 | Shared banks: GD topics, word bank with bulk paste, practice sets (reading and parajumble) scored by the database | done | Migration 601; `staff_gd_topics`, `staff_words`, `staff_practice`, `practice` |
| 2 | Notice board: one board a week, draft and published, student view with archive, "Topics of the week" on the home page | done | Migration 602; the home card is part of the one dashboard statement |
| 3 | CAT corner, with a corner field on courses | done | Migration 603 |
| 4 | Movies, managed by admins | done | Migration 604 |
| 5 | MBA corner: case studies, presentation topics, effective presentations, PDFs through the upload register | done | Migrations 605 and 606. Seeded "Coming soon" until an admin picks the MBA course |
| 6 | Fun Fact: Meaning Match, Fill the Blank, Word Scramble; points, streak, weekly top ten | done | Migration 607; daily cap in Settings |
| 7 | Student screens and navigation | done | Ten routes; none added to the phone tab bar |
| 8 | Staff screens | done | `/admin/notice-board`, `practice`, `gd-topics`, `words`, `mba` for trainers and admins; `/admin/movies` for admins |
| 9 | Demo data | done | `content/demo/weekly.json`, `corners.json` |
| 10 | Checks and review | done | See below |

**Tests.** API: 1,126 before, 1,340 after. Web unit: 1,626 before, 1,692 after. End-to-end smoke: 10 before, 29 after (every new page and a sample of the new routes signed out; the notice board and Fun Fact screens pass the accessibility and contrast checks in both themes at phone width).

**JavaScript on each new student page** (gzip of the built files a first load requests, against the 170 kB budget; Brotli in brackets):

| Page | Size |
| --- | --- |
| `/notice-board`, `/notice-board/words`, `/notice-board/gd-topics/[id]` | 157.5 kB (135.3) |
| `/practice/[id]` | 166.7 kB (143.5) |
| `/cat` | 157.5 kB (135.3) |
| `/mba`, `/mba/case-studies/[id]` | 163.4 kB (140.5) |
| `/movies`, `/movies/[id]` | 157.5 kB (135.3) |
| `/fun-fact` | 167.5 kB (144.2) |

All are inside the budget. The import-graph test (`admin-only-imports.test.ts`) confirms no staff screen code is loaded by a student page. These sizes are of the files alone; Lighthouse adds a few kB of response headers, which would put `/practice` and `/fun-fact` at or just over the line by that measure.

**Not done, by design:** the Writing section and GD brainstorming with AI review (phase 2); internships and jobs (phase 3). **Not verified:** MBA PDF upload against real Cloudflare R2 (the same gap as every other upload: built and tested against the in-memory store).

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

Measured with Lighthouse, emulating a mid-range Android phone on slow 4G. First measured on 23 December 2026 with no code changed; the recommended fixes were then applied and everything was measured again the same way, on the same day and machine. "Before" and "after" below are those two runs.

| Measure | Budget | Before | After | Result |
| --- | --- | --- | --- | --- |
| Largest content visible | 2.5 s | Simulated: 3.0 to 3.2 s on five of the seven student pages. Applied: 3.4 to 4.9 s | Simulated: 2.26 to 2.56 s (four pages at or under 2.5 s, three at 2.56 s). Applied: 2.4 to 4.9 s | **Not met in this setup.** What is left is the server waiting for a database on another continent (see below) |
| Main thread blocked | 300 ms | 0 to 13 ms (10x CPU: 48 to 159 ms) | 0 to 12 ms (10x CPU: 27 to 104 ms) | **Pass** |
| Layout shift | 0.1 | 0 on six pages, 0.012 on counselling | 0 on all seven | **Pass** |
| JavaScript on a student page (compressed) | 170 kB | 226 to 244 kB (gzip) | 160 to 193 kB (gzip, as Lighthouse counts it); 132 to 159 kB as Brotli | **Met on three pages, not on four** by the gzip measure (lesson 178, AI practice 186, question bank 189, counselling 193). **All seven are under 170 kB as Brotli**, which the local server does not serve |
| Admin code loaded on student pages | none | none | none | **Pass** |

### How it was measured

- **When and on what.** 23 December 2026, on the production build (`next start`) of the code at that date, on a laptop, against the API with the development database and the local storage stand-in.
- **Tool.** Lighthouse 13.9.1 (run from a scratch folder with `npm`, not added to the project), driving Playwright's Chromium, performance category only. Three runs a page with an empty cache each time; the tables give the median. Signed-in pages were loaded with a student's (or the admin's) session cookies.
- **Phone and network.** Lighthouse's default mobile profile: Moto G Power screen (412 x 823), 4x CPU slowdown, slow 4G (150 ms round trip, 1.6 Mbit/s down, 750 kbit/s up). Nothing was loosened.
- **Two ways of throttling, both reported.** "Simulated" is Lighthouse's standard method and the one the budget names: the page is loaded at full speed and the phone is modelled. It does not model a page whose content arrives late in a streamed response, which all our signed-in pages are, so it flatters them. "Applied" (`--throttling-method=devtools`) really slows the browser down (562 ms added to every request, 1.47 Mbit/s, 4x CPU) and shows what a person would wait.
- **The CPU figure is generous on this machine.** The laptop scores about 4,600 on Lighthouse's benchmark, far above the desktop the 4x figure assumes, so 4x here is faster than a real mid-range phone. The blocking time was therefore measured again at 10x. It still passes.
- **No TLS and gzip, not Brotli.** The local server is plain http and compresses with gzip. A real host adds a TLS handshake (one or two round trips, 150 to 300 ms on this network) and usually serves Brotli.
- **Two JavaScript figures, labelled.** "gzip" is what Lighthouse reports: the bytes sent for every script a first load requests, as this server compresses them, including about 0.7 kB of response headers a file. "Brotli" is the same script files compressed with Brotli at its highest setting (what a host does once, at build or at its edge), without headers. It was computed from the files; no page was served that way.
- **Changes in the test data between the two runs.** The same student, course and lesson were used. The home page's server time moves by a tenth of a second from run to run, and single runs of the slower pages vary by up to a second; treat differences in server time below 0.3 s as noise.

### Page by page, before and after

The development database is in Ireland and the API calls it from India: about 165 ms for every round trip, and a request makes several (decision 29). **Server time here is far worse than it would be in production in Mumbai.** To keep geography apart from the app, the table gives the server's part on its own: how long the whole page took to arrive with no throttling at all (median of five). The first byte always arrives within about 10 ms, because the page frame is sent at once and the content follows when the API has answered.

Each cell is before → after.

| Page | Server: whole page, no throttling | Largest content, simulated | Largest content, applied | Blocked, 4x / 10x CPU | Layout shift | JavaScript, gzip (Lighthouse) | JavaScript, Brotli |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Login | 0.00 → 0.00 s | 0.75 → 0.75 s | 1.46 → 1.47 s | 0 / 0 → 0 / 0 ms | 0 → 0 | 225.8 → 167.8 kB | 187.2 → 137.9 kB |
| Student home | 2.18 → 2.16 s | 3.16 → 2.41 s | 4.56 → 2.36 s | 0 / 48 → 12 / 104 ms | 0 → 0 | 226.2 → 160.4 kB | 187.4 → 132.1 kB |
| Course outline | 2.70 → 2.71 s | 3.01 → 2.26 s | 3.87 → 2.95 s | 0 / 67 → 0 / 63 ms | 0 → 0 | 226.2 → 160.4 kB | 187.4 → 132.1 kB |
| Lesson (with a video) | 3.97 → 4.03 s | 3.16 → 2.56 s | 4.25 → 4.19 s | 0 / 54 → 0 / 59 ms | 0 → 0 | 240.3 → 178.2 kB | 198.7 → 146.0 kB |
| Quiz list | 2.93 → 2.99 s | 3.01 → 2.26 s | 3.37 → 2.91 s | 0 / 53 → 0 / 68 ms | 0 → 0 | 226.2 → 160.4 kB | 187.4 → 132.1 kB |
| Question bank | 3.06 → 3.55 s | 3.08 → 2.41 s | 4.82 → 4.89 s | 13 / 98 → 0 / 64 ms | 0 → 0 | 241.5 → 189.2 kB | 199.7 → 156.0 kB |
| Counselling | 1.12 → 2.95 s | 0.75 → 2.56 s | 1.76 → 3.31 s | 4 / 159 → 0 / 53 ms | 0.012 → 0 | 243.8 → 192.8 kB | 201.8 → 158.6 kB |
| AI practice landing | 1.02 → 2.35 s | 3.01 → 2.56 s | 4.85 → 2.38 s | 4 / 100 → 0 / 27 ms | 0 → 0 | 237.6 → 186.2 kB | 197.0 → 153.2 kB |
| Admin dashboard (no budget) | 0.95 → 0.99 s | 3.19 → 2.90 s | 4.54 → 4.11 s | 17 → 30 ms / not run | 0 → 0 | 234.5 → 188.4 kB | not computed |
| Admin students (no budget) | 1.04 → 1.14 s | 3.05 → 2.67 s | 4.19 → 3.80 s | 7 → 18 ms / not run | 0 → 0 | 235.3 → 187.9 kB | not computed |

How to read it:

- **Three rows look worse and are better for the person using the page.** Counselling, question bank and AI practice used to send an empty frame quickly and then fetch their content from the browser after all the scripts had loaded. Their content now comes in the page itself, so the server takes longer to finish the page (it is doing the waiting the browser used to do) and the browser makes no request of its own for that content (AI practice makes one, to re-check whether the tool is open). Under applied throttling the question list used to arrive at about 7.6 s and the open counselling times at about 6.7 s; both now arrive with the page, at about 4.9 s and 3.3 s. Counselling's "largest content" figure rose from 1.76 s to 3.31 s only because its introduction line used to be painted before any data; what the page is for arrives about 3.4 s sooner.
- **The app's own part of the first paint is still 1.5 to 1.8 s** on slow 4G (it was 2.4 s on the home page and is now 1.75 s): the frame, the stylesheet and the first text.
- **What is left above 2.5 s is waiting for the server.** Pages show their content when the API has answered, 2.2 to 4.0 s after the request even with no throttling. With a database a few milliseconds away that wait should fall to a few hundred milliseconds. **This has not been measured and must be measured again on the production stack.**
- **The lesson page's server time did not improve** (3.97 → 4.03 s). It no longer lists all courses, but it still has to ask the API two things one after the other (the lesson, then the course the lesson names), where before it asked for the list and then for both. See "What is left".
- The lesson page was measured as it opens, with the player's Play button showing. The video is not fetched until Play is pressed, and it cannot play at all in this setup (a production build refuses plain-http storage), so video start-up time is not in these figures.
- Navigation requests made in advance fell from 20 to 2 on the home page, and from 6 to 13 before to 0 to 7 now on the others.

### Admin code on student pages

None, checked again on the new build. Across login and the seven student pages the browser requested 25 different script files. The built files that hold admin screens were found by searching every built script for admin-only text ("Record payment", "Delete this question?", "Reset password", "Block student", "Add to the team", "Paste questions", "Add weekly hours", "Search students by name"): nine files. None of the nine is among the 25. This covers first loads of the pages measured, not every student page.

### What was changed, and what each change saved

Sizes are gzip, measured on the built files after each group of changes.

| Change | Saved |
| --- | --- |
| Account menu and More sheet built by hand instead of with Radix UI (the dropdown with its positioning library, and the dialog). Same keyboard behaviour, focus handling and screen-reader roles, covered by unit tests | 36 kB replaced by under 4 kB, on every page |
| Class-name merging library replaced by a small resolver that handles the conflicts this code base has (checked against the library on all 719 class strings in the source before it was removed) | about 9 kB on every page |
| Data-fetching library loaded only by the pages and layouts that use it, not by the root layout | about 9 kB on home, course outline, quiz list and every other page that only shows server-rendered content |
| Three groups above together | 215.7 → 165.3 kB on the lightest pages |
| Validation library kept out of the browser (the public settings are checked by hand-written code with the same messages) | 31.7 kB on login |
| Logo as a fixed 96 px image instead of the image component; button "slot" helper written by hand; device check uses plain `fetch`; upload helper loaded at sign-out | about 12 kB on every page: 165.3 → 153.4 kB |
| Lesson "mark complete" without the data-fetching library | about 9 kB on the lesson page |
| Counselling's dialogs (cancel, reschedule, confirm) loaded when first reached for | about 16 kB on counselling |
| Navigation links, the logo link and the home page's tiles fetch their page in advance only on hover, touch or keyboard focus | no script saving; 20 → 2 requests on the home page |
| First data of AI practice, question bank and counselling fetched on the server, in parallel, and handed to the screen | content no longer waits for the scripts |
| Home and lesson ask the API for their data at the same time as "who is signed in" | within measurement noise here |

Three packages are no longer dependencies: `tailwind-merge`, `@radix-ui/react-dropdown-menu`, `@radix-ui/react-slot`.

### What is left

**JavaScript, by the gzip measure, on four pages (178 to 193 kB against 170 kB).**

1. *The framework alone is about 140 kB gzip, not the 110 kB stated earlier.* React DOM (72.2 kB) and the Next.js router (36.7 kB) are 109 kB; the framework's other runtime files (server-component client, layout router, module loader) add about 31 kB and are on every page. Lighthouse adds about 7 to 10 kB of response headers on top. That leaves under 25 kB for the whole application on a page.
2. *The application's own code in the frame is now about 8 kB* (shell, menus, toasts, icons).
3. *The four pages over the line are the interactive ones.* Each adds the data-fetching library (about 12 kB), the API client (about 3 kB) and its own screen (10 to 25 kB). Removing the data-fetching library from them would mean rewriting caching, retries and refetching by hand on the busiest screens; that was judged a correctness risk and was not done.
4. *The quiz runner's dialog is still loaded with the quiz page* rather than on demand, on purpose: a confirmation that fails to load during a timed quiz is worse than 16 kB.

The owner's options: **(a)** restate the budget as "170 kB as the host serves it (Brotli)", which every student page already meets with 11 to 38 kB to spare, once it is confirmed that the production host serves Brotli; or **(b)** keep the gzip wording and accept 178 to 193 kB on the four interactive pages. Getting those four under 170 kB gzip on this framework would need the rewrite in point 3.

**Largest content: server time.**

1. *Geography:* 2.2 to 4.0 s before a page's content exists in this setup. Nothing in the web app can change that.
2. *The lesson page still makes two API calls in sequence.* The web app knows the course only by its address name (slug) and the API can fetch a course only by id. One of these API changes would let the page ask once, or twice in parallel, and should roughly halve its server time: a "course by slug" endpoint, or the lesson response carrying its course outline. The course outline page has the same shape (list all courses to find the id, then fetch the course) and would gain from the first. This is API work and was out of scope.
3. *Pages behind a feature check* (question bank, counselling, AI practice) wait for "who is signed in" before asking for their data, so that nobody is asked for data they may not see. That costs one round trip and was kept.

### Recommended next steps

- Serve Brotli at the host and confirm it in the response headers. Decide between options (a) and (b) above.
- Measure again on the production stack (API and database in Mumbai, https, Brotli) before launch. Until then the 2.5 s budget is not shown to be met.
- Add a course-by-slug endpoint to the API, then make the lesson and course outline pages use it.
- Check the hand-built account menu and More sheet on a real Android phone and in Safari on an iPhone; they were tested in desktop Chromium emulating a phone, and by unit tests.
