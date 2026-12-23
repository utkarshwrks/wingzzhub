# End-to-end tests

Two sets of browser tests live in `apps/web/tests/e2e`. Both use Playwright with a phone-sized browser (Pixel 7).

| Set | Files | What it needs | Runs in CI |
| --- | --- | --- | --- |
| Smoke test | `smoke.spec.ts`, `playwright.config.ts` | Nothing: it builds the web app with made-up settings and checks what a signed-out visitor can reach | Yes |
| Flows | `flows/*.flow.ts`, `playwright.flows.config.ts` | A complete running stack: web app, API, Supabase Auth, database and file storage, plus an admin account | No (see below) |

This page is about the flows.

## What each flow covers

Every flow is a journey a real person makes, with checks on what they see and on what must not be possible.

| File | Journey | What must not be possible |
| --- | --- | --- |
| `01-admin-student-creation.flow.ts` | The admin opens Students, adds a student with a new email, a phone number and one course with a fee, and is shown a temporary password once. The student signs in with it, must choose their own password, and lands on a home page that shows the course | Seeing the temporary password again (on the student's record or by reopening the form). Skipping the password change by opening another page or calling the API. A student opening an admin page or the admin API. Signing in with the temporary password after the change |
| `02-login.flow.ts` | A student signs in and reaches the student home. A page opened while signed out sends the visitor to login and back to that page afterwards. The admin signs in and reaches the admin home | Telling a wrong password from an unknown email (both get one message). Reaching a page with Back after signing out, or with the old cookies. Being sent to another website by a return address in the login link |
| `03-lesson-playback.flow.ts` | The admin adds a module and a lesson to the course, uploads a small video and a PDF in the lesson editor, and publishes. The enrolled student opens the lesson from Courses, sees the player under a watermark with their name and phone, marks the lesson complete and sees the course at 100%. A second test plays the video, checks the time moves on, and that the place reached is saved and offered again after a reload | Downloading: the browser's own video controls, picture-in-picture, the right-click menu and any file link are absent. A student of another course opening the lesson, getting a file link, or using the enrolled student's link. A signed-out visitor doing any of these |
| `04-quiz.flow.ts` | The admin makes a quiz, pastes three questions, opens it now for the course and publishes. The student starts it, answers, refreshes (answers and timer are kept), submits, and sees the score and the answers they chose. The admin sees the attempt and unpublishes the quiz | Seeing which answers were right, the correct answers or the explanations while the quiz is open: checked in the page text and in every API answer the page received. Starting a second attempt |
| `05-booking.flow.ts` | The admin adds a trainer in Team and sets the trainer's meeting link and weekly hours in the trainer editor. The student picks the trainer, a day and a time, confirms with a double tap, and sees one upcoming session with a Join link to the trainer's meeting. The student downloads the calendar file (the start and end are checked as UTC instants) and cancels; the time is offered again. The trainer is then removed | Two bookings from a double tap. Booking the same time again. Seeing the meeting link before booking, or after cancelling |

`run.setup.ts` runs first: the admin signs in, and two published courses and one enrolled student are made for the run. `run.teardown.ts` runs last and puts them out of use. The helpers are in `flows/support`.

The video is made by the test itself: Chromium's own `MediaRecorder` records six seconds of a canvas (a real WebM of about 60 kB), and the test then writes the length into the file, because a recording has none and the player needs it to seek and resume. The PDF is written by hand, one page. Made-up bytes would not do: the API reads the start of every upload and refuses a file that is not what its name says.

## How to run them

Start the stack first (web app, API, storage). The flows start nothing. Then, in `apps/web`:

```
E2E_ADMIN_EMAIL=... E2E_ADMIN_PASSWORD=... pnpm test:e2e:flows
pnpm test:e2e:flows 04-quiz        # one flow (the setup still runs first)
```

| Variable | Meaning |
| --- | --- |
| `E2E_ADMIN_EMAIL`, `E2E_ADMIN_PASSWORD` | An admin account on the stack. Without both, every flow is skipped with a message, so the command passes where there is no stack |
| `E2E_BASE_URL` | Where the web app is. Default `http://localhost:3000`. It must be the address the app itself is set up with (`NEXT_PUBLIC_SITE_URL`): the app refuses changes that come from any other origin, so `http://127.0.0.1:3000` fails against an app set up as `localhost` |
| `E2E_LOCAL_HTTP_STORAGE` | Set to `1` only when the web app is a production build and file storage is a local plain-http stand-in. See "Local production build" below |

Keep the admin's details out of the shell history and out of files in the repository: export them from a password manager or from a small script kept outside the repository.

A full run takes seven to eight minutes against the development database, which is far away (decision 29): 16 tests, of which the playback test is skipped on a local production build. The flows run one at a time, on purpose: a student may use one device at a time, and the flows share the admin's session.

**Against staging.** Point `E2E_BASE_URL` at the staging site and use a staging admin. Leave `E2E_LOCAL_HTTP_STORAGE` unset: with real https storage the upload needs no special handling and the playback test runs. Do not run the flows against production: they create accounts, courses, a quiz and a trainer.

**Local production build.** A production build (`pnpm build && pnpm start`) accepts only https file storage: the page's security policy blocks an upload to a plain-http address, and the web server refuses to pass on the API's redirect to one. With the local S3 stand-in (plain http) the upload therefore cannot work in a real browser and no file can play. `E2E_LOCAL_HTTP_STORAGE=1` tells the flows about this: the admin's upload runs with the page policy lifted, and the playback test is skipped with a message. Everything else in flow 3 still runs (the player, the watermark, the missing download controls, progress, and who is refused). A development server (`pnpm dev`) allows plain-http storage, so there the variable is not needed and playback runs.

**Sign-in limit.** The web server allows ten sign-in attempts per address every five minutes. One run makes about eleven. When the limit is met, the sign-in helper waits for the next five-minute window and tries again, so a run can pause for a few minutes. This is the limit working, not a hang.

**Passwords.** Nothing is recorded: trace, video and screenshots are off, because several pages show a temporary password. Student passwords are random and are kept only in `apps/web/tests/e2e/flows/.auth/`, with the saved sessions. That folder and `test-results/` are git-ignored. Do not upload either as a CI artifact.

## What the flows have found

- **A lesson page loaded twice at once can time out.** After "Mark as complete" the page refreshes itself. When the test reloaded the page in the same instant, the lesson was being loaded twice together for one student, and about one time in six the second load showed "We could not load this page". The API log shows why: that call (`GET /lessons/{id}`) answered correctly but took 9.6 and 11.1 seconds against a usual 2.3, and the web server gives all of a page's API calls together ten seconds (`AbortSignal.timeout(10_000)` is set once per page load in `apps/web/src/lib/api/server.ts`). The API logged no error. The flow now waits for the page's own refresh before reloading, as a person would, so it no longer meets this. Why the second load is so slow is not known (it may only happen with a distant database), and it is not fixed.
- **A production build cannot upload to or play from plain-http storage.** This is intended (see "Local production build"), but it means upload and playback cannot be checked end to end on a production build until there is https storage.

## Why they are not in CI yet

CI has no stack to run them against. The smoke test works there because it needs no backend. The flows need real sign-in: the web server signs in through Supabase Auth, and the API checks Supabase's tokens. To run them in CI, one of these is needed:

1. **A local Supabase stack in the CI job**, started with the Supabase CLI (`supabase start`, which needs Docker). The job would apply the migrations, create one admin account, start the API and an S3 stand-in, build and start the web app against them, and run the flows. Nothing is shared between runs and nothing is left behind. This is the better choice. It adds a few minutes to the job.
2. **A dedicated Supabase project for tests** (not the development or the live project), with its keys and an admin account stored as CI secrets. Simpler to set up, but runs leave data behind (see below), two runs at once can disturb each other, and the free tier pauses an unused project.

Either way the job would use a development-mode web server or https storage, so that the upload and playback are covered (see "Local production build").

## What a run leaves behind

The app has no way to delete a student, and it keeps anything that has history. A run cleans up what it can and puts the rest out of use. Everything is named `E2E-flow ...`, and every email is `e2e-flow.<something>@wingzhub.dev`, a domain that receives no mail.

| Left behind by each run | State after the run |
| --- | --- |
| 3 students (the run's student, flow 1's newcomer, flow 3's outsider) with their enrolments and unpaid fees | Blocked |
| 2 courses, with one module and one lesson (a video and a PDF in storage, about 60 kB) | Unpublished |
| 1 quiz with three questions and one attempt | Unpublished |
| 1 booking | Cancelled by the student |
| 1 trainer account | Bookings switched off, removed from the team |
| Audit log rows, device rows and outbox emails for the above | Kept |

The last test (`run.teardown.ts`) fails if it could not unpublish the run's courses or block the run's student, so a missed clean-up is seen. If a run stops half-way, the clean-up for that flow may not have happened: look for `E2E-flow` in Students, Content, Quizzes and Team. Nothing a run makes is visible to real students except, while the run lasts, two course names in the course list.
