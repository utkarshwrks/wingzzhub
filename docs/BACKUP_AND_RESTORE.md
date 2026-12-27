# Backup and restore

The database is backed up once a day to the private Cloudflare R2 bucket, encrypted. This page says what is in a backup, how to bring one back, and what is still unproven.

Why we do this ourselves: the Supabase free plan has no backups you can restore yourself (decision note 4 in `DECISIONS.md`). If you move to a paid plan, keep these backups anyway; they are independent of Supabase.

## What is in a backup

| In the backup | Not in the backup |
|---|---|
| Every table of schema `app`: profiles, enrollments, payments, courses, lessons, quizzes and attempts, submissions, bookings, question bank, AI practice sessions, audit log, settings, and the rest | Files in R2: lesson videos, PDFs, resumes. Only their database records are saved. R2 keeps the files; nothing copies them elsewhere |
| Sign-in accounts: `auth.users` and `auth.identities`, including password hashes, when the backup's database user can read them (the Supabase `postgres` user can) | Sign-in sessions. After a restore everyone signs in again |
| The list of applied migrations and a fingerprint of the table layout | The table definitions, functions and security policies. Those are `supabase/migrations` in git, and a restore applies them first |
| | Anything else Supabase manages: Auth settings, email templates, API keys, storage buckets of Supabase itself |

The backup takes every table in schema `app` without a list of names, so tables added later are included automatically. That covers job listings, sync history, career profiles, matches and explanations, and the search index (`ai_chunks`) with its vectors. `tests/test_backup_restore.py` fails if a table is not brought back.

**The search index is derived data.** If a restore is missing it, or a backup predates a change of embedding model, rebuild it from the source text: `uv run python -m scripts.index_content --rebuild`. It queues every published source, open listing and career profile in use and embeds only what has no current vector. Job listings themselves can also be fetched again with `python -m scripts.sync_jobs`.

The script prints whether sign-in accounts were included ("Sign-in accounts included: yes"). If it says NO, a restore into a new project brings back all the data but nobody can sign in until accounts are recreated. Check this line on the first real run.

## How it works

`apps/api/scripts/backup_db.py`:

1. Reads every table inside one read-only snapshot, so the tables agree with each other. It cannot write.
2. Writes them as CSV into one file with a manifest: row count and SHA-256 checksum per table, and the migration version.
3. Compresses the file (gzip), then encrypts it before it leaves the machine.
4. Uploads it as `backups/YYYY/MM/DD/<time>-<migration>-<random>.wzbak`, downloads it again and compares size and SHA-256.
5. Only then deletes old backups.

**Format.** The scripts write their own format instead of calling `pg_dump`. Reasons: `pg_dump` must be the same major version as the server (Supabase runs Postgres 17, the GitHub runner ships 16); a `pg_dump` of a Supabase project does not restore cleanly into another one because of the schemas Supabase owns; and this format carries checksums that the restore checks table by table. The table definitions are already in git. If you want a `pg_dump` as well for peace of mind, run one by hand now and then; nothing here depends on it.

**Encryption.** AES-256-GCM in 64 KiB chunks (the STREAM construction, as used by Google Tink and `age`), with a fresh key per file derived from the backup key by HKDF-SHA256. A changed, cut-off or reordered file fails to decrypt; it is never half-restored. The code is `apps/api/app/core/backup.py`, using the `cryptography` package that is already installed.

**Retention.** The newest backup of each day is kept for 14 days, of each week for 8 weeks, of each month for 6 months, and the 3 newest backups are never deleted. About 26 files at most. Change with `BACKUP_KEEP_DAILY_DAYS`, `BACKUP_KEEP_WEEKLY_WEEKS`, `BACKUP_KEEP_MONTHLY_MONTHS`, `BACKUP_KEEP_RECENT`. Only objects under `backups/` whose name has exactly the backup pattern are ever deleted.

**When pruning stops.** A name in a bucket proves nothing: anyone who can write to the bucket could add an object named like a newer backup, and "keep the newest of the day" would then delete the real one. So the script deletes **nothing** when it finds something it would not have made itself:

- an object under `backups/` whose name is not exactly a backup name (a note, a manual dump, a half-uploaded file);
- a backup dated in the future;
- more than 6 backups in one day (`BACKUP_MAX_PER_DAY`);
- a backup it is about to keep that does not decrypt with `BACKUP_ENCRYPTION_KEY`. Before deleting anything, it downloads and checks every backup that stays.

The new backup is still made and verified. The log says "Retention: NOTHING was deleted" with the reason as a count, and the run ends with exit code 3, so the workflow run fails and GitHub emails the owner. To see which objects are meant, run `uv run python -m scripts.backup_db --verbose` on your own machine, look at the bucket in the Cloudflare dashboard, remove what does not belong, and run again. Nothing is lost while pruning is stopped; the bucket only grows by one small file a day.

This also happens after you change the backup key: the old backups no longer decrypt with the new key, so pruning stops until you delete them by hand (see "The key").

**What the log shows.** Totals only: the number of tables, rows and bytes, the migration version, the name of the new backup. Not the database host and not the row count of each table, because the Actions log of a public repository is public. `--verbose` adds those, and the names of deleted backups; use it on your own machine only.

## The key

`BACKUP_ENCRYPTION_KEY` is 32 random bytes. Make one:

```bash
cd apps/api
uv run python -m scripts.backup_db --generate-key
```

Keep it in two places: the secret `BACKUP_ENCRYPTION_KEY` in the GitHub Environment `backups` (below), and the owner's password manager. GitHub never shows a secret again after you save it, so the password manager is the only copy you can read.

**If the key is lost, every backup is lost.** Nobody can recover it. If the key leaks, make a new one, replace the secret, and delete the old backups by hand once a new one exists; old files stay readable with the old key, and until they are gone the script will not prune (it cannot read them with the new key, so it deletes nothing).

## Setting it up (once)

1. In Cloudflare R2, create a private bucket for backups only, for example `wingz-backups`. It **must** be a different bucket from lesson media: the script refuses to run with the media bucket (`R2_BUCKET`) and never falls back to it. Pruning deletes objects, so it must never run where uploads are written, and the media token must not be able to touch backups.
2. Create an R2 API token limited to that bucket with read and write access.
3. In Supabase, copy the **session pooler** connection string of the `postgres` user (port 5432 on the `pooler.supabase.com` host). The direct connection is IPv6 only and does not work from GitHub's runners; the transaction pooler (port 6543) does not work for backups.
4. In GitHub, create the **Environment** that holds the secrets. This is what stops a workflow on any other branch from reading them:
   1. Settings → Environments → New environment. Name it exactly `backups`.
   2. Under "Deployment branches and tags" choose "Selected branches and tags" and add the one rule `main`.
   3. Under "Environment secrets" add the six secrets below. Put them **here**, not under Settings → Secrets and variables → Actions: a repository secret can be read by any workflow on any branch. If they are already there from an earlier setup, delete them there after adding them here.

| Secret | Value |
|---|---|
| `BACKUP_DATABASE_URL` | the session pooler connection string |
| `BACKUP_ENCRYPTION_KEY` | the key from above |
| `R2_ACCOUNT_ID` | Cloudflare account id |
| `BACKUP_R2_ACCESS_KEY_ID` | the token's access key id |
| `BACKUP_R2_SECRET_ACCESS_KEY` | the token's secret |
| `BACKUP_R2_BUCKET` | the bucket name |

   If the environment does not exist when the workflow first runs, GitHub creates an empty one with no branch rule. The job then finds no secrets and skips with a notice; open the environment and add the branch rule before adding the secrets.

5. Actions → "Database backup" → Run workflow. Read the log: the totals, "Sign-in accounts included", "Uploaded and verified", "Retention".

The workflow (`.github/workflows/backup.yml`) runs daily at 02:00 India time. Until the secrets exist it prints a notice and does nothing. When a backup fails, the run fails and GitHub emails the repository owner; the same happens (exit code 3) when the backup worked but old backups could not be pruned safely. GitHub pauses scheduled workflows after 60 days without any commit; it emails first, and one click re-enables it.

How the workflow protects the secrets: they are given only to the one step that runs the backup, not to the checkout, the installer or the dependency install; the two GitHub Actions it uses are pinned to an exact commit (the release is in a comment next to it), so a moved tag cannot swap in other code; nothing is restored from a cache; and the checkout does not leave a GitHub token on disk. To update an action, look up the commit of the new release tag on GitHub and change the hash and the comment together.

To run a backup from a laptop instead, put the same values in the environment (the script uses `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` for the token) and run `uv run python -m scripts.backup_db --verbose`. `--no-upload --out file.wzbak` writes a local file only.

## Restoring, step by step

A restore always goes into a **new, empty database**. The script refuses a database that holds data.

1. **Check the backup first.** No database needed:
   ```bash
   cd apps/api
   export BACKUP_ENCRYPTION_KEY=...   # from the password manager
   # plus the R2_* values and BACKUP_R2_BUCKET, to download from the bucket
   uv run python -m scripts.restore_db --from backups/2026/12/23/<name>.wzbak --verify-only
   ```
   It prints the date, the migration version and the row count of every table.
2. **Create the new database.** A new Supabase project (or a local Postgres for a rehearsal).
3. **Apply the migrations** to it, up to the version the backup names:
   ```bash
   MIGRATION_DATABASE_URL=<new database url> uv run python -m scripts.migrate apply
   ```
4. **Restore:**
   ```bash
   export RESTORE_TARGET_DATABASE_URL=<new database url>
   uv run python -m scripts.restore_db --from backups/2026/12/23/<name>.wzbak
   # It prints the target's host and project ref and stops. If that is the database you mean:
   uv run python -m scripts.restore_db --from backups/2026/12/23/<name>.wzbak --confirm-target <project ref>
   ```
   Put the URL in `RESTORE_TARGET_DATABASE_URL` rather than on the command line: an argument, password included, is visible to other users of the machine and stays in the shell history. `--target <url>` still works and prints a note saying so. `PRODUCTION_SUPABASE_REF` must be set (it is in `apps/api/.env`); without it the script refuses any database that is not on this machine.

   It prints the host and the project ref, loads everything in one transaction, re-reads every table and compares row counts and checksums with the manifest, checks every foreign key, and prints a report. If anything is wrong it rolls back and the new database is as it was.
5. **Finish.** Run `uv run python -m scripts.migrate set-api-password`, point the API's `DATABASE_URL`, `SUPABASE_URL` and keys at the new project, deploy, sign in as an admin, and spot check: a student's fees, a quiz result, a lesson.

Flags:

- `--keep-existing-auth`: the project still has its sign-in accounts and only the app data was lost. The accounts are left alone and everything else is restored.
- `--force-version`: restore although the backup and the target are on different migrations. Only when you know the tables match.
- `--confirm-target <ref>`: needed for every target that is not on this machine. Repeat the project ref the script printed (or the host, when it prints "project ref: unknown"). It cannot be guessed in advance on purpose: you read what the script is about to write to, then say it back. A local Postgres needs none.
- `--production`: the target is the project named in `PRODUCTION_SUPABASE_REF`, or one whose project cannot be told from the URL (an IP address, a custom domain). Refused without it.

**Triggers and row-level security during a restore.** The restore connects as the owner of the tables, to whom row-level security does not apply; if that were ever not true the script fails instead of skipping rows. Rows are loaded with `session_replication_role = replica` for that one transaction, the standard Postgres switch for loading a dump: triggers that stamp dates or guard fields do not fire, so each row arrives exactly as saved. Nothing is dropped or disabled permanently, and every foreign key is checked before the transaction commits.

## Rehearse it

Restore the latest backup into a scratch database **once a month, and after every migration that changes tables**. A backup nobody has restored is a hope, not a backup. A rehearsal takes ten minutes: steps 1 to 4 above against a local Postgres or a throwaway Supabase project, then delete it.

The automated test (`apps/api/tests/test_backup_restore.py`) does this on every CI run with invented data: it fills a database across the main tables, backs it up, restores it into a second database and compares every table, and checks that a tampered file, a wrong key and a cut-off file are refused.

## Cost

R2's free plan is 10 GB for the whole account, shared with lesson media. Backups are small: the database of an academy with a few hundred students is a few megabytes, and compresses to well under one. Even at 20 MB a backup, 26 kept files are about 0.5 GB. The daily run uses a handful of the 1 million free write operations a month. GitHub Actions minutes are free for public repositories; a private repository gets 2,000 free minutes a month and this job uses about one a day. Check both numbers on your plan.

## Not yet proven

These could not be tested without the real services. Do them once before relying on the backups:

1. **A real run against R2.** Upload, verification, listing and deletion were tested against an in-memory bucket, not Cloudflare.
   **And a real run of the workflow.** The workflow file is checked as text by the tests, but it has not run on GitHub since it was moved to the `backups` environment and to pinned, newer releases of the two actions (`actions/checkout` v7.0.1, `astral-sh/setup-uv` v10.4.2). Run it once by hand and read the log.
2. **Reading `auth.users` on Supabase.** Tested with a stand-in `auth` schema. Confirm the log says "Sign-in accounts included: yes".
3. **Restoring sign-in accounts into a new Supabase project.** Supabase's own `auth` tables have more columns than the stand-in and may differ between projects created at different times; the restore stops with the column names if they do. Supabase must also allow the `postgres` user to set `session_replication_role`. Rehearse a full restore into a throwaway Supabase project before go-live.
4. **Postgres 17.** Tests ran on Postgres 16 locally. CI uses Postgres 17 and will run them there on the next push; that run has not happened yet.
