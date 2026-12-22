# WINGZHub — Project Overview and Code Analysis

_Written 23 Dec 2026 from a full read of the source at commit `f451c6f` ("Part 8: content system")._

## 1. What this project is

WINGZHub is the private learning web app of **WINGZ Academy**, an English / communication / placement coaching institute. It has two audiences:

- **Students** log in to read course notes, open files, take the weekly quiz, submit their resume and LinkedIn profile for trainer review, browse a reading library and see their fee status.
- **Admins (academy staff)** manage students, courses, fees and payments, upload content, build quizzes, review submissions and manage the admin team.

There is no public sign-up. Every account is created by an admin, and the student receives a generated password that must be changed on first login.

## 2. Tech stack

| Layer | What is used |
|---|---|
| UI | React 19, React Router 7 (`BrowserRouter`) |
| Build | Vite 8, `@vitejs/plugin-react` |
| Lint | oxlint (react + oxc plugins) |
| Backend | Supabase: Auth (email + password), Postgres, Storage, one Edge Function |
| Styling | One hand-written stylesheet, `src/index.css` (about 1,000 lines, CSS variables, black/white/grey theme) |
| Language | Plain JavaScript (JSX), no TypeScript |
| Tests | None |

The app is a pure single-page frontend. All data access goes straight from the browser to Supabase using the public (publishable) key.

## 3. How to run it

```bash
npm ci          # install (node_modules must be installed on the machine that runs it)
npm run dev     # dev server at http://localhost:5173
npm run build   # production build into dist/
npm run lint    # oxlint
```

`.env.local` must contain:

```
VITE_SUPABASE_URL=https://<project>.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
```

If either value is missing, `src/lib/supabase.js` exports `null` and the app shows "Supabase keys missing" errors instead of crashing.

**Current state on this machine (23 Dec 2026):**

- `npm run dev` works.
- The production build compiles: 121 modules into one 615 kB JavaScript bundle (168 kB gzipped).
- `npm run lint` reports 7 warnings and 0 errors.
- Nobody has logged in locally yet, because no test account exists (see section 9).

## 4. Folder structure

```
index.html              page shell, loads src/main.jsx
public/                 logo.png (1.26 MB), favicon.svg, icons.svg
src/
  main.jsx              mounts React, BrowserRouter, AuthProvider
  App.jsx               all routes
  index.css             all styling
  context/AuthContext.jsx   session, student profile, admin flag, enrollments
  lib/                  supabase client, admin function call, fee/date/student helpers, device id
  hooks/                useAccess, useAdminData, usePayments, useMySubmissions
  data/                 pages.js (courses + topics), library.js (library sections), demo.js (placeholder data)
  components/           layout, route guards, shared UI
  pages/                Home, Login, MyFees
  pages/quiz/           Quiz, Leaderboard
  pages/library/        LibraryPage
  pages/placement/      ResumePage, LinkedinPage
  pages/admin/          13 admin screens
```

About 6,500 lines of JS/JSX and 1,000 lines of CSS.

## 5. Routes

| Path | Screen | Who |
|---|---|---|
| `/login` | Login | Everyone |
| `/` | Home dashboard | Logged in |
| `/<course>` (5 courses) | Course overview with level tabs and topic cards | Enrolled students, admins |
| `/<course>/<topic>` (30 topics) | Topic page with notes, files, links | Enrolled students, admins |
| `/campus-placement/resume` | Resume upload and feedback | Campus Placement students |
| `/campus-placement/linkedin` | LinkedIn link submission and feedback | Campus Placement students |
| `/library/newsletter`, `/articles`, `/youtube`, `/novels` | Library lists | Logged in |
| `/quiz` | Weekly quiz | Logged in |
| `/leaderboard` | Leaderboard (**demo data only**) | Logged in |
| `/my-fees` | Fee summary and payment history | Logged in |
| `/admin` | Dashboard | Admin |
| `/admin/students`, `/new`, `/:id` | Student list, add, detail | Admin |
| `/admin/fees` | Fees table with CSV export | Admin |
| `/admin/courses`, `/:id` | Per-course reports | Admin |
| `/admin/content` | Content manager | Admin |
| `/admin/reviews` | Resume and LinkedIn review queue | Admin |
| `/admin/quizzes`, `/:id` | Quiz list and editor | Admin |
| `/admin/library` | Library manager | Admin |
| `/admin/team` | Admin team | Admin |

Course and topic routes are generated from `src/data/pages.js`, so adding a course or topic there creates its routes, sidebar entries and Content Manager options automatically.

## 6. How the main features work

### 6.1 Login and access control

1. `Login.jsx` calls `supabase.auth.signInWithPassword`.
2. `AuthContext.jsx` loads three things for the logged-in user: the `students` row, whether the user is in `admins`, and their `enrollments`.
3. `ProtectedRoute.jsx` then applies these gates in order:
   - not logged in → redirect to `/login`
   - non-admin with no student row → "Profile not found"
   - `status = 'blocked'` → "Access blocked"
   - `status = 'expired'` or `access_till` in the past → "Access expired"
   - `must_change_password` → forced `ChangePassword` screen (calls `auth.updateUser`, then the `mark_password_changed` function)
   - students are wrapped in `DeviceGuard`; admins skip it
4. `AdminRoute.jsx` redirects non-admins away from `/admin/*`.

### 6.2 Device limit ("login security")

- `lib/device.js` creates a random device id and keeps it in `localStorage`.
- `DeviceGuard.jsx` calls `register_device` on load. The function answers `ok` or `limit` (maximum 2 devices per student).
- Every 45 seconds and on window focus it calls `check_session`. If the answer is `false`, the student is signed out with the message "your account was opened on another device". So only one device is active at a time.
- Admins can remove one device or reset all devices from the student's detail page (`DevicesCard.jsx`).

### 6.3 Watermark

For students, `Layout.jsx` overlays a repeating diagonal watermark with the student's name and phone (or email) across every page, to discourage sharing screenshots of paid content.

### 6.4 Courses, levels and content

- Five courses: Spoken English, Communication, Verbal Ability, Campus Placement, IELTS Preparation. Each has 5 to 7 topics.
- Each topic has three levels: Basic, Intermediate, Advanced. An enrolled student gets all three levels of that course (`useAccess.js`).
- `TopicPage.jsx` loads rows from the `content` table for the current page path and level, where `published = true`, ordered by `sort_order`.
- A content item can have notes, an external link, and an uploaded file. Notes use a tiny safe formatter (`RichText.jsx`): `# ` for a heading, `- ` for a bullet. Files are opened through signed URLs that last 2 minutes.
- Admins manage all of this in `ContentManager.jsx` (add, edit, reorder, hide/show, delete; files up to 10 MB of fixed types).

### 6.5 Weekly quiz

- Admin creates a quiz (course, level, open/close time, duration) in `Quizzes.jsx`, then adds questions in `QuizEditor.jsx` one by one or by pasting a block of text in a fixed `Q: / A) / B) / C) / D) / Answer:` format. The quiz is visible to students once "Published" is ticked.
- Student side (`Quiz.jsx`): the list shows each quiz as Upcoming, Live, In progress, Submitted, Closed or Time over.
- Pressing Start calls the `start_quiz` database function, which returns the questions and the remaining seconds. Submitting calls `submit_quiz` with the answers and gets back the score. Scoring happens on the server.
- One attempt per student. The countdown auto-submits at zero, and the browser warns before leaving the page mid-quiz.
- The admin's quiz editor shows ranked results (score, then faster time).
- `ToppersBanner.jsx` on the Home page shows last week's toppers from the `recent_toppers` function.

### 6.6 Resume and LinkedIn review

- Students upload a resume (PDF/DOC/DOCX, max 5 MB) to the `resumes` storage bucket, or paste a LinkedIn URL. Each creates a row in `submissions` with status `pending`.
- Admins see the queue in `Reviews.jsx`, open the file or link, write feedback, and mark it reviewed. The student sees the feedback on the same page they submitted from.

### 6.7 Library

Four sections (newsletter, articles, YouTube channels, novels), each a list of titled external links from the `library_items` table. Admins add, hide and delete items in `LibraryManager.jsx`.

### 6.8 Fees

- Each enrollment carries a fee. Payments are recorded by admins (amount, optional course, mode, date, note) on the student's detail page.
- `lib/fees.js` and `lib/students.js` compute total / paid / due and a status badge (No fee set, Not Paid, Partially Paid, Cleared).
- Students see their own summary and payment history on `/my-fees`. There is no online payment; the page tells students to pay by UPI, bank transfer or cash and send the receipt.
- Admins get a dashboard (totals, top 5 pending, access expiring within 7 days), a filterable fees table with CSV export, and per-course reports.

### 6.9 Student and admin management

- **Add student** (`AddStudent.jsx`): name, email, phone, generated 10-character password, access-till date, next due date, courses with a fee each. Creation goes through the `admin-users` Edge Function, and the login details are shown once for copying.
- **Student detail** (`StudentDetail.jsx`): edit details and courses, block/unblock, reset password, manage devices, add and delete payments.
- **Admin team** (`AdminTeam.jsx`): create another admin (also through `admin-users`) or remove one. You cannot remove yourself or the last admin.

## 7. Backend the frontend depends on

**None of this is in the repository.** It exists only inside the Supabase project. The list below is inferred from the calls the frontend makes.

### Tables

| Table | Columns the code uses |
|---|---|
| `students` | `id` (same as the auth user id), `full_name`, `email`, `phone`, `status` (active / blocked / expired), `access_till`, `next_due_date`, `course` (text label), `total_fee`, `must_change_password`, `device_id` (active device), `created_at` |
| `admins` | `user_id` |
| `enrollments` | `student_id`, `course`, `fee`; unique on (`student_id`, `course`) |
| `payments` | `id`, `student_id`, `amount`, `course` (nullable), `mode`, `paid_on`, `note` |
| `content` | `id`, `course`, `page_path`, `level`, `title`, `body`, `file_url`, `file_path`, `file_name`, `sort_order`, `published` |
| `library_items` | `id`, `kind`, `title`, `url`, `description`, `author`, `published`, `created_at` |
| `quizzes` | `id` (numeric), `title`, `course`, `level`, `starts_at`, `ends_at`, `duration_minutes`, `published` |
| `quiz_questions` | `id`, `quiz_id`, `position`, `question`, `options` (array of 4), `correct_index` |
| `quiz_attempts` | `id`, `quiz_id`, `student_id`, `started_at`, `submitted_at`, `score`, `total`, `time_seconds` |
| `submissions` | `id`, `student_id`, `kind` (resume / linkedin), `file_path`, `file_name`, `url`, `status` (pending / reviewed), `feedback`, `reviewed_at`, `created_at` |
| `student_devices` | `student_id`, `device_id`, `label`, `first_seen`, `last_seen` |

### Database functions (RPC)

| Function | Arguments | Returns |
|---|---|---|
| `register_device` | `p_device_id`, `p_label` | `'ok'` or `'limit'` |
| `check_session` | `p_device_id` | boolean |
| `mark_password_changed` | none | nothing |
| `recent_toppers` | none | rows with `quiz_id`, `quiz_course`, `quiz_level`, `topper_name`, `topper_score`, `topper_total` |
| `start_quiz` | `p_quiz_id` | `{ questions: [{ id, question, options }], remaining_seconds }` |
| `submit_quiz` | `p_quiz_id`, `p_answers` (map of question id to option index) | `{ score, total }` |

### Edge Function

`admin-users`, called with a JSON body and returning `{ ok, id?, error? }`:

- `create_student`: `full_name`, `email`, `phone`, `password`, `course`, `enrollments`, `access_till`, `next_due_date`
- `create_admin`: `full_name`, `email`, `password`
- `reset_password`: `user_id`, `password`

### Storage buckets

- `content-files` — paths like `<courseId>/<timestamp>-<name>`; opened by signed URL.
- `resumes` — paths like `<userId>/<timestamp>-<name>`; opened by signed URL.

## 8. Code analysis

### What is done well

- **Clear structure.** Routes, sidebar and admin dropdowns are all generated from one data file, so the app stays consistent.
- **Careful async handling.** Every data-loading effect guards against stale responses with an `active` flag and a request key.
- **No HTML injection path.** Admin-written notes go through a plain-text formatter; nothing uses `dangerouslySetInnerHTML`. External links use `rel="noopener noreferrer"`.
- **Sensitive operations are server-side.** Account creation, password resets, quiz start and quiz scoring all run in Supabase, not in the browser.
- **Files are private.** Content files and resumes are opened only through short-lived signed URLs.
- **Good small details.** CSV export guards against spreadsheet formula injection; upload cleanup on failed saves in the Content Manager; confirmation prompts on every destructive action; passwords generated with `crypto.getRandomValues`.

### Things that are unfinished or broken

1. **Leaderboard shows fake data.** `pages/quiz/Leaderboard.jsx` renders the hardcoded list from `data/demo.js` (including "Demo Student"). The real results exist in `quiz_attempts` and are already ranked in the admin quiz editor, but students never see them.
2. **Backend source is missing from the repo.** There are no SQL migrations, no security policies and no Edge Function code. The app cannot be rebuilt, reviewed or run against a fresh Supabase project from this repository alone.
3. **29 empty files.** Old per-topic stubs such as `pages/verbal/Vocab.jsx` and `pages/interview/Questions.jsx` are 0 bytes and imported nowhere.
4. **Leftover template files.** `README.md` is the default Vite text; `src/assets/hero.png`, `src/assets/vite.svg` and `public/icons.svg` are not referenced; most of `data/demo.js` is unused.
5. **No tests, no CI, no `.env.example`, no deployment config.** `BrowserRouter` also needs the host to rewrite all paths to `index.html`, which is not set up anywhere in the repo.

### Risks to verify in Supabase (cannot be confirmed from the frontend)

The browser talks to the database directly, so the real security is in the row-level security (RLS) policies, which are not in this repo. Each of these needs checking there:

1. **Admin-only writes.** Admin screens write to `students`, `enrollments`, `payments`, `admins`, `content`, `quizzes`, `quiz_questions`, `library_items`, `student_devices` and `submissions` straight from the browser. `AdminRoute` only hides the screens. RLS must reject these writes from non-admins.
2. **Blocked and expired students.** Blocking and expiry are checked only in `ProtectedRoute` in the browser. Unless RLS also checks status and `access_till`, a blocked student with a valid session can still read content through the API.
3. **Quiz answers.** `quiz_questions` contains `correct_index`. Students must not be able to select from that table directly, only through `start_quiz`.
4. **Enrollment scoping.** The student quiz list requests every published quiz, and topic pages request content by page path. The "enrolled courses only" rule is applied in the browser, so RLS must enforce it too.
5. **Students reading each other's data.** `students`, `payments`, `submissions` and the `resumes` bucket must be restricted to the owner (and admins).

### Likely bugs and weak spots in the frontend

1. **Total fee may go stale.** Fee totals are read from `students.total_fee`, but editing a student's courses only updates the `enrollments` rows. Unless a database trigger recalculates `total_fee`, the dashboard and the student's fee page show the old total after an edit.
2. **Saving a student is not atomic.** `saveStudent` makes up to three separate writes (student row, enrollments upsert, enrollments delete). If the second or third fails, the data is left half-updated.
3. **Quiz answers are lost on refresh.** Answers live only in memory. A student who refreshes can resume with the remaining time, but starts with no answers selected.
4. **Profile load errors look like "Profile not found".** `fetchProfile` in `AuthContext.jsx` ignores errors, so a network failure shows the student a message telling them to contact the academy.
5. **Removing an admin leaves a student row.** Admins also have a row in `students`. Removing someone from `admins` keeps that row, so they turn into a student with no courses and start appearing in the Students list.
6. **Device id is easy to reset.** It is stored in `localStorage`; clearing site data makes a new "device". If storage is unavailable, every such browser shares the id `unknown-device`.
7. **Orphaned resume files.** If the `submissions` insert fails after the upload succeeds, the file stays in the bucket (the Content Manager cleans up in the same situation; the resume page does not).
8. **No self-service password reset.** The login page only says to contact the academy.

### Performance and maintainability

- **One 615 kB bundle.** All admin screens ship to every student. Lazy-loading the admin routes would cut the student download substantially.
- **1.26 MB logo.** `public/logo.png` is loaded on the login screen and navbar at about 100 px. It should be resized and compressed.
- **Admin pages load everything.** `useAdminData` fetches all students, payments and enrollments on every admin page and filters in the browser. Fine for a few hundred students, slow beyond that.
- **Duplicated helpers.** `makePassword` is copied in 3 files and `courseTitle` in 4. Inline `style={{...}}` objects are used heavily alongside the stylesheet.
- **Hidden dead code.** `Quizzes.jsx` contains a reload button inside a `display: none` div.
- **Lint warnings (7).** `Date` called during render in `Footer.jsx`; state set synchronously inside effects in `AuthContext.jsx` (2); `useAuth` exported from a component file; three unnecessary regex escapes in `QuizEditor.jsx`.
- **No TypeScript or prop validation.** Column names are spread as strings across many files, so a database rename would break screens silently.

## 9. Repository and local state

- **History:** 7 commits, all on 19 Dec 2026, on branch `master`: Part 1 (courses and admin panel), Part 2 (fees, admin team), Part 3 (library), Part 4 (resume and LinkedIn review), Part 5 (login security), Part 7 (IELTS, course reports), Part 8 (content system). There is no commit labelled Part 6.
- **Uncommitted changes:** git lists 56 modified files, but 50 of them differ only in line endings (Windows CRLF vs LF). The other 6 only have comments removed.
- **Moved from Windows:** the project folder was read-only and `node_modules` held Windows binaries. Dependencies were reinstalled for macOS on 22 Dec 2026 and the project folder was made writable on 23 Dec 2026 so this file and `dist/` can be created.
- **No test login:** `.env.local` points at the live WINGZ Supabase project, and accounts can only be created by an existing admin. The options are an account from an existing admin, or a separate development Supabase project.

## 10. Suggested next steps, in order

1. Get the SQL schema, security policies, database functions and `admin-users` function source from whoever built the backend, and commit them under `supabase/`.
2. Verify the five security points in section 8 against those policies.
3. Set up a separate development Supabase project so testing never touches live student data.
4. Replace the demo leaderboard with real results from `quiz_attempts`.
5. Confirm how `students.total_fee` is kept in sync, and fix it if it is not.
6. Delete the 29 empty files and unused assets; write a real README and `.env.example`.
7. Lazy-load the admin routes and compress the logo.
8. Normalise line endings (add a `.gitattributes`) so git stops reporting every file as modified.
