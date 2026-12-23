# Migrating the old app's data

`apps/api/scripts/migrate_old_data.py` copies students, enrollments, payments, content, library items, quizzes and submissions from the old app's database into the new one. It can be run as often as you like: a dry run by default, and a real run never touches a row it has already migrated.

**Read this first.** The old database was never in the repository. What the script expects is rebuilt from the old frontend's code (`docs/OLD_APP_OVERVIEW.md`, section 7) and written down in `apps/api/tests/fixtures/old_schema/schema.sql`. The real dump may differ. The script checks the tables and columns it needs before doing anything and stops with a list if they are missing, but only a dry run on the real dump proves it. See "When the real dump arrives" at the end.

## The rules it follows

- **The old database is only read.** The connection is read-only and Postgres itself refuses a write.
- **Never use the live project as the source.** Restore its dump into a scratch database and use that. The script refuses the project in `PRODUCTION_SUPABASE_REF` as a source unless you pass `--source-is-production`; pass it only if you have decided to, and it is still only read.
- **It says where it is about to write, and you say it back.** Before anything else the script prints the host and the Supabase project reference of the source and of the destination (never a password). `PRODUCTION_SUPABASE_REF` must be set in `apps/api/.env`: without it the script refuses any database that is not on this machine, because it could not tell the live project from another. A real run against a database that is not on this machine also needs `--confirm-target <project ref>`, repeating the reference that was printed (or the host, when it prints "project ref: unknown"). The live project needs `--production` as well.
- **Database URLs come from the environment.** `OLD_DATABASE_URL` and `MIGRATION_DATABASE_URL`. `--source <url>` still works, but an argument, password included, can be read by other users of the machine and stays in the shell history; the script prints a note when you use it.
- **A dry run is the default.** It does everything a real run does inside one transaction and then rolls it back, so its report is what the real run will do. A real run needs `--i-understand-this-writes`.
- **All or nothing.** The real run is one transaction. If it stops, nothing was written.
- **Nothing is invented, nothing is dropped quietly.** A row that cannot be moved is listed with its old id and a reason. Totals are checked: per student, the old payments and the new ones must add up exactly, or the run stops.
- **No personal data on screen or in the report.** Old ids, counts and reason codes only. The files manifest does hold file names; keep it private. The report, the manifest and the auth map are created readable by your user alone, and writing one again replaces the old file.
- **An account the script did not create is used only with your approval.** See step 4.
- **Old passwords are never copied.**

## Steps

Run everything from `apps/api`.

### 1. Restore the old dump into a scratch database

Any Postgres you can throw away: a local one, or a temporary Supabase project.

```bash
createdb old_wingz
pg_restore --no-owner --dbname old_wingz old-dump.dump     # or: psql old_wingz < old-dump.sql
export OLD_DATABASE_URL=postgresql://localhost/old_wingz
```

The destination is `MIGRATION_DATABASE_URL`, the same privileged connection `scripts.migrate` uses, with the migrations applied. Rehearse against the development project before the live one. Take a backup of the destination first (`docs/BACKUP_AND_RESTORE.md`).

### 2. Create the sign-in accounts

Profiles in the new app belong to Supabase Auth users, and those can only be created through Supabase, not by SQL. This step creates one account per old student in the **new** project, each with a long random password that is not kept anywhere, and writes a map from old student id to new user id.

```bash
# What it would do
uv run python -m scripts.migrate_old_data --create-auth-users --auth-map-out auth-map.json
# Do it (uses SUPABASE_URL and SUPABASE_SECRET_KEY of the new project).
# The first attempt prints the project reference and stops; repeat it in --confirm-target.
uv run python -m scripts.migrate_old_data --create-auth-users --auth-map-out auth-map.json \
    --i-understand-this-writes --confirm-target <project ref>
```

It can be repeated; students already in the map are skipped. A student whose email already has an account in the new project is counted separately and matched by email in the next step. Students with no email, a duplicate email, or who were admins are skipped here and reported by the migration.

**Students who were blocked in the old app** get an account too, so that their payments and history can be migrated, but it is created banned in Supabase Auth: it cannot sign in and a password-reset link does not work, from the first moment. (Without this the account would be usable until step 5 marks the profile blocked.) If Supabase does not confirm the ban, the script deletes the account again and reports that student as failed with `ban_not_applied`. The screen says how many were created this way. Unblocking such a student later in Admin → Students lifts the ban, as for any blocked student. A student whose status the script does not recognise is treated the same way here; the migration then rejects the row (`unknown_status`), and the banned account can be deleted in Supabase → Authentication.

If instead you restored the old project's `auth.users` into the new project, skip this step and use `--match-auth-by-email` alone.

### 3. Dry run

```bash
uv run python -m scripts.migrate_old_data --auth-map auth-map.json --match-auth-by-email \
    --report report.json --files-manifest files.json
```

**Accounts matched by email.** `--match-auth-by-email` pairs an old student with an account that already exists in the new project under the same email. The script did not create that account, so somebody else chose its password: if a stranger had signed up with a student's address before the migration, the pairing would hand them that student's records. Two things stand in the way:

- An account whose email was never confirmed in Supabase Auth is never used. It is listed under `auth_matches.not_used_email_unconfirmed` in the report, and the student is reported as `no_auth_user`. If the account is genuine, confirm it in Supabase → Authentication, or delete it and let step 2 create one.
- Every other pairing is listed under `auth_matches.to_approve` (old student id → new user id), and **a real run refuses to start while any is unapproved**. For each one, open the user in Supabase → Authentication and check it is an account the academy made or that the student is known to own. Then save the ones you accept, in the same form, as a file:

  ```json
  { "<old student id>": "<new user id>", "...": "..." }
  ```

  and add `--approve-matches approved.json` to the dry run and to the real run. Leave out any you do not accept and delete or fix that account first: the run refuses while one is left over. An approval counts only for the exact account it names.

Accounts created in step 2 are in `auth-map.json` and need no approval.

### 4. Review the report

The screen shows, per kind of row: how many were in the source, how many would be migrated, how many are already migrated, how many are rejected, and how many have warnings; then the reasons with counts. `report.json` lists every rejected row and every warning with its old id.

Every source row is in exactly one of: migrated, unchanged, rejected. For each rejected row decide: fix it in the scratch database and run again, or accept that it stays behind. Common reasons:

| Reason | Meaning |
|---|---|
| `missing_email`, `invalid_email`, `duplicate_email` | The student cannot have an account. Fix the email in the scratch database |
| `no_auth_user` | No account for this student in the new project (step 2 did not create one), or the only account with that email has no confirmed email |
| `auth_email_mismatch`, `destination_is_staff` | The account in the map is not this student's, or is an admin or trainer |
| `is_admin_account` | Old admins also had a student row. Create staff in the new app's Team screen |
| `student_not_migrated`, `quiz_not_migrated` | The row belongs to something that was itself rejected |
| `unknown_student`, `unknown_quiz`, `unknown_course`, `unknown_topic` | The row points at something that does not exist |
| `non_positive_amount`, `bad_amount`, `negative_fee` | Zero, negative, or with fractions of a paisa |
| `bad_date`, `missing_date` | Not a date, before 2000, or a payment dated in the future |
| `unknown_answer`, `bad_options`, `duplicate_position` | A quiz question whose marked answer is not one of its options, and similar |
| `bad_linkedin_url`, `missing_file` | A LinkedIn link that is not an https LinkedIn address; a resume with no file |
| `already_in_destination` | The student already has this course in the new app. It is not overwritten |
| `refused_by_destination` | A rule of the new database refused the row; the detail names the rule |

Warnings are rows that were migrated but deserve a look: `duplicate_phone`, `phone_not_migrated` (too short or long for the new app; left empty), `mode_mapped_to_other` (unknown payment mode; the old word is kept in the note), `course_without_enrollment` (payment kept as a general payment), `link_not_https` (lesson moved without its link), `expired_without_end_date` (enrollment moved as paused), `not_submitted` (an unfinished quiz attempt), `has_rejected_questions`.

### 5. Real run

The same command as the dry run (including `--approve-matches` if any account was matched by email), plus `--i-understand-this-writes` and `--confirm-target <project ref>`, the reference the dry run printed for the destination. Add `--production` if the destination is the live project.

```bash
uv run python -m scripts.migrate_old_data --auth-map auth-map.json --match-auth-by-email \
    --approve-matches approved.json --report report.json --files-manifest files.json \
    --i-understand-this-writes --confirm-target <project ref>
```

Run it again afterwards if you like: it reports everything as unchanged and writes nothing. If you fix a rejected row in the scratch database, the next run picks up just that row.

### 6. Copy the files

The script does not copy files; it has no access to the old storage. `files.json` lists every file that still has to be copied:

- **Resumes** (`old_bucket: resumes`): the migrated submission already points at `new_storage_key` in the R2 bucket. Download each `old_path` from the old Supabase Storage and upload it to that key. Until then, opening that resume in the new app fails.
- **Lesson files** (`old_bucket: content-files`, `new_storage_key: null`): the lesson was migrated without its file. Download the file and attach it to the lesson in Admin → Content, which checks the file as any new upload.

Do this before students are invited. A script for the resume copy can be written once the old project's storage credentials are available; it is not written yet.

### 7. Spot checks

- Pick five students: fees total, payments list, courses and access dates match the old app.
- Open two migrated lessons and one quiz's results.
- Admin → Reviews shows the old submissions with their feedback.
- Sign in as one migrated student after resetting the password (below).

### 8. Let students in

Every migrated student is marked "must change password". Their account has a random password nobody knows, so for each student use Admin → Students → Reset password, hand over the temporary password, and they choose their own on first sign-in.

## What each thing becomes

The script writes as the owner of the tables. The guard triggers of the new schema restrict the API's own role (`wingz_api`) and already let the owner through, so no trigger is disabled, row-level security stays on, and nothing in schema `app` is altered. The script's own bookkeeping lives in a separate schema, `migration`, which the API cannot see.

| Old | New | Notes |
|---|---|---|
| `students` | `app.profiles` (updated; the row is created by Supabase Auth's sign-up trigger) | Name and phone copied; `must_change_password = true`. `blocked` → blocked, with reason "Blocked in the old app". `expired` is not an account status in the new app: it becomes the end date of the enrollments |
| `enrollments` | `app.enrollments` | Fee copied. `access_until` and `next_due_on` come from the student's `access_till` and `next_due_date`. The old app kept no start date: the day the student was created is used (or the end date if that is earlier). The role becomes `student` through the existing trigger |
| `payments` | `app.payments` | Amount, date, mode and note as they were; backdated days are allowed by the schema. Linked to the enrollment when the old payment named a course the student has. Payments are only added, never changed or deleted; `recorded_by` is empty |
| `content` | `app.lessons` under the module and level of its `page_path` | Notes become the lesson body. An https link becomes a link asset. A file goes to the files manifest |
| `library_items` | `app.library_items` | https links only |
| `quizzes`, `quiz_questions` | `app.quizzes`, `app.quiz_questions`, `app.quiz_answer_keys` | The correct answer goes to the answer-key table students cannot read |
| `quiz_attempts` | `app.quiz_attempts` | Score, total and time copied as recorded; the deadline is worked out by the table's own trigger. The old app kept no per-question answers, so none are created |
| `submissions` | `app.submissions` | Status, feedback and dates copied. Filed under Campus Placement, where the old app had them. A resume gets a reserved storage key (see step 6) |

## What is not migrated

- **Passwords.** By design.
- **Admins.** Create staff in the new app, so every admin account is a deliberate decision.
- **Devices** (`student_devices`). Students register their device again on first sign-in.
- **`students.total_fee` and `students.course`.** The new app works these out from enrollments.
- **Files.** Listed, not copied (step 6).
- **Per-question quiz answers.** The old app did not keep them.

## Rolling back

- **Before the real run:** nothing to undo. Dry runs write nothing.
- **A real run that stops:** nothing was written.
- **After a real run, if the result is wrong:** restore the backup you took in step 1 into a fresh database and switch to it (`docs/BACKUP_AND_RESTORE.md`). This is the clean way and the reason for taking that backup.
- **Removing migrated rows by hand** is possible because `migration.id_map` lists the new id of every migrated row, but payments are append-only in the new app and should be voided, not deleted, once the app is in use. Prefer the restore.
- Sign-in accounts created in step 2 are not removed by a database restore. Delete them in Supabase → Authentication if you start over, or keep them: step 2 skips existing ones.

## When the real dump arrives

These are assumptions. Check each against the dump before trusting a dry run:

1. Tables are in schema `public` (otherwise pass `--source-schema`) and are named `students`, `admins`, `enrollments`, `payments`, `content`, `library_items`, `quizzes`, `quiz_questions`, `quiz_attempts`, `submissions`.
2. Column names are those in `docs/OLD_APP_OVERVIEW.md` section 7. Column types do not matter to the script.
3. `students.id` is the Supabase Auth user id. `admins.user_id` marks staff.
4. `enrollments.course`, `payments.course` and `quizzes.course` hold the course id (`spoken-english`, `communication`, `verbal-ability`, `campus-placement`, `ielts-preparation`). The course title is accepted too.
5. `content.page_path` is `/<course>/<topic>` with the topic ids of the old `src/data/pages.js`; `level` is Basic, Intermediate or Advanced.
6. `payments.mode` is Cash, UPI, Bank Transfer, Card or Other; `paid_on` is a date. Deleted payments are simply absent (the old app deleted them).
7. `quiz_questions.options` is an array of text and `correct_index` counts from 0.
8. `quiz_attempts` has one row per student and quiz, and no per-question answers anywhere.
9. `submissions.kind` is resume or linkedin; `status` is pending or reviewed; `file_path` is the object path in the `resumes` bucket.
10. `enrollments` has no id column; the script identifies an enrollment by student and course.
11. The old database may have had triggers or extra columns (for example a `created_at` on payments) that the frontend never showed. Extra columns are ignored.

If a table or column the script needs is missing, it stops and names it. Change the mapping in `apps/api/app/core/old_data.py` (each function names the old columns it reads), update the fixture in `apps/api/tests/fixtures/old_schema`, and run the tests.

## Not yet proven

- A run on the real dump. The dry run passes on the reconstructed copy only.
- Creating accounts through the real Supabase Admin API. Tested against a stand-in. That includes creating a blocked student's account already banned (`ban_duration` in the create call): if Supabase ignores it there, the script applies the ban in a second call and deletes the account if that fails too, but neither path has run against Supabase.
- Reading `auth.users.email_confirmed_at` in the destination, which decides whether an account may be matched by email. Tested with a stand-in column. If it cannot be read, nothing is matched by email.
- Copying files out of the old Supabase Storage. Not written.
