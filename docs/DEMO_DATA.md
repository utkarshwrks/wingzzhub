# Demo data

A believable academy to show people: students, fees, lessons, quizzes with results, counselling sessions and a small library. It is for **development and staging only**. It must never be loaded into the live site, and the script refuses to do so.

Everything in it is invented. The people do not exist, the emails end in `@wingzhub.dev` (which receives no mail), the phone numbers are in the unused range `+91 90000 0xxxx`, and the two meeting links are placeholders that open nothing.

## What it contains

| What | How many | Notes |
| --- | --- | --- |
| Students | 14 | One is the showcase student (below). One is blocked, with a reason; she has paid nothing and has never signed in. |
| General users | 2 | Signed up, not enrolled: they see what "all logged-in users" see. |
| Trainers | 2 | A spoken English and IELTS trainer, and a placement coach, each with a bio. |
| Enrollments | 27 | Every student is in one or two of the five courses. One enrollment ended 5 days ago; one ends in 6 days. |
| Payments | 33 | Fees of ₹4,500 to ₹12,000 a course, paid in instalments by cash, UPI, bank transfer, card and cheque. Five students have paid in full, eight still owe something, one has paid nothing. |
| Lessons | 61 | Two or three under each of the 30 course topics. Each has a short summary and plain-text notes. |
| Quizzes | 8 | 75 questions, each with one right answer and a one-line explanation. Four are closed with 6 or 7 attempts each, two are open now, one opens next week and one is a draft. |
| Library | 12 | Links to free public pages: articles, newsletters, videos and novels. |
| Counselling | 8 sessions | Three upcoming, three completed, two cancelled (one by the student, one by the trainer). Both trainers have weekly hours in the evenings and on Saturday, India time; one has a day off next week. |
| Lesson opens | about 900 | What the app records each time a student opens a lesson, from the day they joined: a weekly rhythm with days off, and a run of 12, 9, 6 and 5 days in a row ending today for the first four students. This is what the dashboard's heatmap and streak are drawn from. |
| Activity log | about 100 entries | The entries the app itself would have written for the rows above: accounts created, payments recorded, quizzes created and published, library items added, and one sign-in for each person who has used the site. |

The same people appear everywhere. The student who tops a quiz is also in the fees table and may have a counselling session.

**The showcase student** is the student sign-in in `apps/api/.dev-accounts.json`. It becomes "Aditi Sharma": enrolled in Spoken English (fee paid) and Campus Placement (₹5,000 still due), with lessons completed in both, three quiz results, one open quiz not yet taken, one past and one upcoming counselling session. The seed does not set or change this account's password. If the one saved in `.dev-accounts.json` no longer works (the account was asked to choose a new one at some point), reset it from Admin > Students.

**No demo account is asked to choose a new password**, so a visitor lands on the home page and the passwords saved in `.dev-accounts.json` stay true. The one exception is the student who has never signed in: she is shown as "Not signed in yet", as a real new student would be.

**One sign-in shared by several visitors.** A student may be signed in on two devices. A third browser is refused until an admin removes a device (Admin > Students > the student) or the seed runs again, which forgets the demo accounts' devices. Give each visitor their own demo student where possible.

**Dates** are counted from the day the seed runs and cover about the last ten weeks. Nothing is dated in the future except what is meant to be: the open and scheduled quizzes, the upcoming sessions, the trainer's day off, access end dates and fee due dates.

## What is deliberately absent

- **Files and videos.** Lessons have text only, and no resume has been submitted. File storage is a local stand-in today and will be Cloudflare R2 later; a file row seeded now would be a broken link. A lesson opens and reads normally without one.
- **Resume and LinkedIn reviews.** A resume needs a stored file, and a LinkedIn review needs the address of a real person's profile. Both queues start empty.
- **AI practice.** No sessions are seeded.
- **Question bank.** The imported company guides and questions are left exactly as they are, with their review state.
- **Emails.** No mail about a demo session is queued, and a seed removes any mail still waiting for a demo account, so nothing is sent to `@wingzhub.dev` when email is switched on.
- **College and year of study.** The profile has no field for them.

## Where the content lives

`content/demo/` holds plain JSON that can be edited without touching code:

- `people.json`: students, general users, trainers, enrollments and payments
- `lessons.json`: lesson titles, summaries and notes
- `quizzes/*.json`: one file per quiz, with its questions, answers, explanations and attempts
- `library.json`: library links
- `counselling.json`: trainer bios, weekly hours and sessions

In a quiz file, `answer` is the text of the right option, word for word. After any edit, check the files:

```bash
cd apps/api
uv run python -m scripts.seed_demo lint
```

It reports, among other things, a question whose answer is not exactly one of its options, two options that are the same, a missing explanation, a payment larger than the fee, and an email or phone number outside the invented ranges.

## Loading it

Run from `apps/api`. The script uses `MIGRATION_DATABASE_URL` from `apps/api/.env`, prints the database host and project reference before doing anything, and does nothing without `--apply`.

```bash
uv run python -m scripts.seed_demo reset     # dry run: counts per table, before and after
uv run python -m scripts.seed_demo reset --apply --yes-delete-test-data --confirm-target <project ref>

uv run python -m scripts.seed_demo seed      # dry run: what would be loaded
uv run python -m scripts.seed_demo seed --apply --confirm-target <project ref>
```

**`reset`** deletes everything tests and try-outs left behind, in one transaction. It keeps:

- the five courses and their 30 topics, and any lesson under those topics
- feature access, settings, upload rules and extempore topics
- the question bank: companies, rounds and questions
- service keys and the record of applied migrations
- the two sign-ins named in `apps/api/.dev-accounts.json` (the admin and the student), with their passwords

Everything else goes: every other account (from Supabase Auth too), other courses and topics, quizzes and attempts, enrollments and payments, sessions and trainer hours, uploads, lesson files, library items, submissions, AI sessions, devices, the activity log and waiting emails. A question that was reviewed by a deleted account keeps its status; only the reviewer's name is cleared. Files already in storage are not removed by this script.

**`seed`** loads the demo set. It is safe to run again: it refreshes the set and moves every date to be relative to today, without adding duplicates. Run it again before a demonstration so the "open" quizzes are open and the "upcoming" sessions are ahead. A re-run also puts the demo accounts back as they were: their fees, quiz attempts, lesson progress and sessions are rebuilt, so anything a visitor did while signed in as one of them is undone, and their remembered devices and security flags are cleared. Anyone signed in as a demo account at that moment is sent back to the sign-in page and signs in again. Against a hosted database a run takes about a minute.

Accounts that do not exist yet are created in Supabase Auth with a random password. The passwords are written to `apps/api/.dev-accounts.json` (under `demo_students`, `trainers` and `demo_general_users`) and nowhere else: not printed, not logged. That file is not in git. Accounts that already exist keep their password.

Students see counselling, company guides, the question bank and AI practice only when those features are open (Admin > Features). After a fresh set of migrations they are "coming soon"; the seed says so when it finishes, and does not change them.

## Safety

- The live project (`PRODUCTION_SUPABASE_REF`) is always refused. Unlike the other operator scripts there is no `--production` flag.
- A database whose project cannot be identified is refused, and so is a run with `ENVIRONMENT=production`.
- Writing to a database that is not on this machine needs `--confirm-target <project ref>`, exactly as printed. `reset` also needs `--yes-delete-test-data`.
- Accounts are created only in the Supabase project the database belongs to (`SUPABASE_URL` must be the same project).
- If a new table is added to the schema, `reset` stops until `scripts/seed_demo.py` says whether that table is kept or emptied.

The tests are in `apps/api/tests/test_seed_demo.py`. They run against a throwaway database with a stand-in for Supabase Auth.
