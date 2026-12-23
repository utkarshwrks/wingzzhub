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
| 11 | Hardening: section-8 risk tests, performance budget, full review, docs | done | Security reviews and browser QA done and their findings fixed (two QA items left open on purpose: see below). Performance budget measured: fails on script size and, in this setup, on load time |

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

| Measure | Budget | Measured | Result |
| --- | --- | --- | --- |
| Largest content visible | 2.5 s | 3.0 to 3.2 s on five of the seven student pages; 0.75 s on login and counselling. With the throttling really applied: 3.4 to 4.9 s | **Fail in this setup.** Most of it is the server waiting for a database on another continent (see below); the app's own part is within budget on server-rendered pages and is not on pages that fetch after loading |
| Main thread blocked | 300 ms | 0 to 13 ms. At a harsher 10x CPU slowdown: 48 to 159 ms | **Pass** |
| Layout shift | 0.1 | 0 on six pages, 0.012 on counselling | **Pass** |
| JavaScript on a student page (compressed) | 170 kB | 226 to 244 kB (gzip) | **Fail**, by 56 to 74 kB on every page |
| Admin code loaded on student pages | none | none | **Pass** |

### How it was measured

- **When and on what.** 23 December 2026, on the production build (`next start`) of the code at that date, on a laptop, against the API with the development database and the local storage stand-in.
- **Tool.** Lighthouse 13.9.1 (run from a scratch folder with `npm`, not added to the project), driving Playwright's Chromium, performance category only. Three runs a page with an empty cache each time; the table gives the median. Signed-in pages were loaded with a student's (or the admin's) session cookies.
- **Phone and network.** Lighthouse's default mobile profile: Moto G Power screen (412 x 823), 4x CPU slowdown, slow 4G (150 ms round trip, 1.6 Mbit/s down, 750 kbit/s up). Nothing was loosened.
- **Two ways of throttling, both reported.** "Simulated" is Lighthouse's standard method and the one the budget names: the page is loaded at full speed and the phone is modelled. It does not model a page whose content arrives late in a streamed response, which all our signed-in pages are, so it flatters them. "Applied" (`--throttling-method=devtools`) really slows the browser down (562 ms added to every request, 1.47 Mbit/s, 4x CPU) and shows what a person would wait.
- **The CPU figure is generous on this machine.** The laptop scores about 4,600 on Lighthouse's benchmark, far above the desktop the 4x figure assumes, so 4x here is faster than a real mid-range phone. The blocking time was therefore measured again at 10x. It still passes.
- **No TLS and gzip, not Brotli.** The local server is plain http and compresses with gzip. A real host adds a TLS handshake (one or two round trips, 150 to 300 ms on this network) and usually serves Brotli, which is 10 to 15% smaller. The JavaScript sizes below are gzip.

### Server time against the app's own cost

The development database is in Ireland and the API calls it from India: about 165 ms for every round trip, and a request makes several (decision 29). **Server time here is far worse than it would be in production in Mumbai.** To keep geography apart from the app, the table gives the server's part on its own: how long the whole page took to arrive with no throttling at all (median of five). The first byte always arrives within 10 ms, because the page frame is sent at once and the content follows when the API has answered.

| Page | Server: whole page, no throttling | Frame painted (applied) | Largest content, simulated | Largest content, applied | Blocked, 4x / 10x CPU | Layout shift | JavaScript (gzip) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Login | 0.00 s | 1.46 s | 0.75 s | 1.46 s | 0 / 0 ms | 0 | 225.8 kB |
| Student home | 2.18 s | 2.37 s | 3.16 s | 4.56 s | 0 / 48 ms | 0 | 226.2 kB |
| Course outline | 2.70 s | 1.46 s | 3.01 s | 3.87 s | 0 / 67 ms | 0 | 226.2 kB |
| Lesson (with a video) | 3.97 s | 1.76 s | 3.16 s | 4.25 s | 0 / 54 ms | 0 | 240.3 kB |
| Quiz list | 2.93 s | 1.76 s | 3.01 s | 3.37 s | 0 / 53 ms | 0 | 226.2 kB |
| Question bank | 3.06 s | 1.77 s | 3.08 s | 4.82 s | 13 / 98 ms | 0 | 241.5 kB |
| Counselling | 1.12 s | 1.76 s | 0.75 s | 1.76 s | 4 / 159 ms | 0.012 | 243.8 kB |
| AI practice landing | 1.02 s | 1.77 s | 3.01 s | 4.85 s | 4 / 100 ms | 0 | 237.6 kB |
| Admin dashboard (no budget) | 0.95 s | 1.78 s | 3.19 s | 4.54 s | 17 ms / not run | 0 | 234.5 kB |
| Admin students (no budget) | 1.04 s | 1.75 s | 3.05 s | 4.19 s | 7 ms / not run | 0 | 235.3 kB |

How to read it:

- **The app's own part of the first paint is 1.5 to 1.8 s** on slow 4G (2.4 s on the home page): the frame, the stylesheet and the first text. That is inside the 2.5 s budget with little to spare, before any data has arrived.
- **On the server-rendered pages the rest is waiting for the server.** Home, course, lesson and quiz list show their largest content when the page's data arrives, 2.2 to 4.0 s after the request even with no throttling. With a database a few milliseconds away that wait should fall to a few hundred milliseconds, which would bring these pages to roughly 2 s. **This has not been measured and must be measured again on the production stack.**
- **Three pages would still be slow with a fast server**, because their content is fetched by the browser after all the JavaScript has loaded: AI practice (server 1.0 s, content at 4.9 s), question bank (the list arrives at about 7.6 s) and counselling. Counselling's 1.76 s is misleading: the largest element is the introduction, which is in the frame; the open times, which are the point of the page, arrive at about 6.7 s.
- The lesson page was measured as it opens, with the player's Play button showing. The video is not fetched until Play is pressed, and it cannot play at all in this setup (a production build refuses plain-http storage), so video start-up time is not in these figures.

### Admin code on student pages

None. Across login and the seven student pages the browser requested 26 different script files. The built files that hold admin screens were found by searching every built script for admin-only text ("Record payment", "Delete this question?", "Reset password", "Block student", "Add to the team", "Paste questions", "Add weekly hours", "Search students by name"): nine files. None of the nine is among the 26. The admin pages load three scripts that no student page loads. This covers first loads of the pages measured, not every student page.

### Why two budgets fail

**JavaScript: 226 to 244 kB against 170 kB.**

1. *The framework alone is 110 kB.* `22p8r-rj8127y.js` (React DOM, 72.8 kB) and `1h6qlfw__8v-j.js` (the Next.js router, 37.3 kB) are on every page. That leaves 60 kB for everything else, and Lighthouse reports 25 to 30 kB of the React file unused on each page.
2. *Menu and dialog code (Radix UI) is loaded on every page: 37 kB.* `3ui2tc8-c9v2c.js` (20.2 kB) is the dropdown menu with its positioning library, and `1lzwj5gau26io.js` (17.1 kB) is the dialog. They come with the app frame (account menu, More menu), so a page pays for them before anyone opens a menu.
3. *Shared helpers and page code make up the other 79 kB or more.* The largest are the API client (`3iy8ryctcukys.js`, 15.1 kB), class-name merging (`1zj8vm0qimefn.js`, 10.2 kB) and the data-fetching library with toasts and icons (`290te0r4s1fm3.js`, 9.8 kB); eight or more smaller files follow. Login also loads the validation library (`1_d81oj3vo8_y.js`, 31.7 kB).

**Largest content: over 2.5 s.**

1. *Server time, which is geography here:* 1.0 to 4.0 s before the page's content exists. The lesson page is the slowest (3.97 s) because it asks the API three things in two steps, one after another: the list of courses, then the course and the lesson.
2. *Content fetched after the scripts:* under applied throttling the last script finishes at 3.2 to 3.8 s, and only then do AI practice, question bank and counselling ask the API for what they show.
3. *Link prefetching competes with the content:* every page fetches each link in the navigation twice as soon as it loads (the home page makes about 20 such requests). On this network each costs a round trip of half a second and shares the line with the page's own data.

The largest element is always text (a heading, a course name or an introduction line), never an image. The only render-blocking resource is the stylesheet (9.3 kB). No web fonts are loaded.

### Recommended fixes (none applied; application code was not changed)

- Load the account menu, the More menu and dialogs only when first opened (`next/dynamic`), or build the two menus without Radix. Worth up to 37 kB on every page.
- Replace class-name merging with plain joining where no classes conflict (10 kB), and keep the data-fetching library off pages that only show server-rendered content (about 10 kB).
- Serve Brotli at the host. Worth 10 to 15% with no code change.
- Together the first two could bring the lightest pages (226 kB) to about 170 kB, and Brotli would take that lower. That is an estimate, not a measurement. If it falls short, the budget cannot be met on this framework, whose own floor is 110 kB, and should be restated.
- Render the first data of AI practice, question bank and counselling on the server, as the other pages do, so their content does not wait for the scripts.
- On the lesson page, find the course without listing all courses, and ask for course and lesson together.
- Turn off automatic prefetching for the navigation links, or prefetch on touch.
- Measure again on the production stack (API and database in Mumbai, https, Brotli) before launch. Until then the 2.5 s budget is not shown to be met.
