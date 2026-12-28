# Deployment guide

How to put WINGZHub on the internet for the first time, on free tiers.

**Status: written, not yet carried out.** Nothing has been deployed. The steps for Supabase, the API image and the migrations use commands that run in development every day; the Cloudflare and Cloud Run steps follow each provider's documentation and have not been run for this project. Expect to adjust them the first time.

The hosting choice and its reasons are in [DECISIONS.md](DECISIONS.md), decision 31: the web app on Cloudflare Workers, the API on Google Cloud Run in Mumbai. Cloud Run needs a billing account with a card on file even though the usage is free. If you do not want that, Render's free tier is the runner-up for the API (it sleeps after 15 minutes).

Do staging first, with its own Supabase project, then repeat for production.

## What you need before you start

| Thing | Free? | Used for |
| --- | --- | --- |
| A new Supabase project in **Mumbai (ap-south-1)** | Yes | Database and sign-in. Never reuse the old live project |
| A Cloudflare account | Yes | Web hosting, R2 file storage, Turnstile CAPTCHA |
| A Google Cloud account with billing enabled | Free tier, card required | The API |
| A domain name | Paid (the one cost) | The site address and sending email |
| A Resend account (or any SMTP mailbox) | Yes, 100 emails a day | Sign-up, password reset and booking emails |
| A Groq API key | Yes | AI practice. Optional: without it the feature shows "Coming soon" |
| A Sentry account | Yes | Error tracking. Optional, not wired in yet |

## 1. Supabase

1. Create the project in Mumbai. Save the database password in a password manager.
2. Authentication settings: turn on email confirmation and refresh-token rotation, set the site URL and redirect URLs to your domain, add the Turnstile secret, and set up custom SMTP (Resend) so sign-up emails go to real addresses.
3. Apply the database. From `apps/api`, with `MIGRATION_DATABASE_URL` pointing at the new project (use the session pooler address) and `PRODUCTION_SUPABASE_REF` set to its reference:

   ```bash
   uv run python -m scripts.migrate status --production
   uv run python -m scripts.migrate apply --production --confirm-target <project ref>
   ```

   The script prints the target host and project first and refuses to write unless `--confirm-target` matches. It also refuses any remote database while `PRODUCTION_SUPABASE_REF` is unset.
4. Set a password for the API's database role, as the migration user:

   ```sql
   alter role wingz_api with login password '<a long random password>';
   ```

   `DATABASE_URL` for the API uses this role, never the `postgres` user.

## 2. Cloudflare R2

1. Create a private bucket (for example `wingz-files`). Do not enable public access.
2. Create an API token limited to that bucket with object read and write.
3. Add a CORS rule so browsers can upload directly:

   ```json
   [
     {
       "AllowedOrigins": ["https://<your domain>"],
       "AllowedMethods": ["PUT", "GET", "HEAD"],
       "AllowedHeaders": ["content-type"],
       "ExposeHeaders": ["ETag"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

4. Add a lifecycle rule that aborts incomplete multipart uploads after one day.
5. For backups, create a second bucket and a second token limited to it (required: backups refuse to share the media bucket). The backup secrets go in a GitHub Environment named `backups`, restricted to `main`. See [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md).

## 3. The API on Cloud Run

`apps/api/Dockerfile` builds the image. Deploy it to region `asia-south1` with these settings, all as secrets or environment variables on the service. `apps/api/.env.example` describes each one.

| Setting | Value |
| --- | --- |
| `ENVIRONMENT` | `production` |
| `DATABASE_URL` | The `wingz_api` role on the new project (transaction pooler) |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_JWT_SECRET` | From the new project |
| `PRODUCTION_SUPABASE_REF` | The new project's reference |
| `WEB_ORIGINS` | `https://<your domain>` |
| `PROXY_SHARED_SECRET` | A long random value; the web app gets the same one |
| `MEDIA_SIGNING_KEY` | A long random value |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | From step 2 |
| `RESEND_API_KEY`, `EMAIL_FROM` | For booking emails. Optional |
| `OUTBOX_WORKER_KEY` | 32 or more random characters, if the API should send waiting emails by itself |
| `GROQ_API_KEY` | Optional |
| `EMBEDDING_PROVIDER`, `GEMINI_API_KEY` | Optional. `gemini` with a key turns on meaning-based search for AI reviews; left out, search matches words only |
| `INDEXER_WORKER_KEY` | 32 or more random characters, if the API should index staff notes, job listings and career-profile summaries by itself |
| `JOBS_WORKER_KEY` | 32 or more random characters, if the API should fetch job listings on a schedule and read uploaded resumes |
| `HIMALAYAS_API_KEY` | Optional. The jobs API works without a key at low volume |
| `JOBS_SYNC_INTERVAL_SECONDS` | Optional. Seconds between syncs inside the API; 21600 (six hours) by default, 0 to use a scheduler instead |

The API refuses to start in production if the origins are not https, if the shared secret is missing, or if the demo AI provider is selected. API documentation pages are off in production.

If you set `OUTBOX_WORKER_KEY`, store its hash once, as the migration user:

```sql
insert into app.service_keys (name, key_hash)
values ('outbox', encode(sha256(convert_to('<the key>', 'UTF8')), 'hex'))
on conflict (name) do update set key_hash = excluded.key_hash;
```

The same for `INDEXER_WORKER_KEY`, under the name `indexer`:

```sql
insert into app.service_keys (name, key_hash)
values ('indexer', encode(sha256(convert_to('<the key>', 'UTF8')), 'hex'))
on conflict (name) do update set key_hash = excluded.key_hash;
```

And for `JOBS_WORKER_KEY`, under the name `jobs`:

```sql
insert into app.service_keys (name, key_hash)
values ('jobs', encode(sha256(convert_to('<the key>', 'UTF8')), 'hex'))
on conflict (name) do update set key_hash = excluded.key_hash;
```

Migration `20261230000701` needs the `vector` extension, which Supabase provides. Without a worker key, an admin can press **Index now** on the AI health page and **Sync now** on the Internships and jobs page.

**Job listings.** The API host must be allowed to call `https://himalayas.app`. The API calls only that host and the AI providers; the list is in `app/core/outbound.py`. On a host that sleeps when idle, the loop inside the API does not run: add a scheduled job that runs `python -m scripts.sync_jobs` every six hours and `python -m scripts.index_content --all` after it. The first sync fills the list; until then students see an empty list, never invented listings.

Cloud Run stops idle instances, so the background email loop only runs while a request is being served. For reliable sending, add a Cloud Scheduler job (three are free) that runs `python -m scripts.send_outbox` every few minutes.

Set a budget alert of a small amount on the Google Cloud billing account.

## 4. The web app on Cloudflare Workers

The web app is a standard Next.js app. Cloudflare runs it through the OpenNext adapter, which is not added to the project yet: add it when you deploy, following Cloudflare's Next.js guide.

| Setting | Value |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | From the new project. These two are the only public values |
| `NEXT_PUBLIC_SITE_URL` | `https://<your domain>` |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | From Turnstile |
| `API_URL` | The Cloud Run service address |
| `PROXY_SHARED_SECRET` | The same value as the API |
| `STORAGE_ORIGINS` | `https://<account id>.r2.cloudflarestorage.com` |
| `TRUSTED_IP_HEADER` | `CF-Connecting-IP` |

Never set `DESIGN_PREVIEW` on a public site.

## Staging, as deployed on 24 Dec 2026

| Part | Where | Address |
| --- | --- | --- |
| Web app | Vercel, free plan, functions in Frankfurt (`apps/web/vercel.json`) | `https://wingzhub.vercel.app` |
| API | Render, free plan, Frankfurt, Docker, root directory `apps/api` | `https://wingzhub-api.onrender.com` |
| Database and sign-in | The development Supabase project (Ireland), through its session pooler | |

Railway was the first choice for the API but its trial had expired and it needs a paid plan (decision 34), so the API is on Render's free plan (decision 35).

- Render stops a free service after 15 minutes without a request. `.github/workflows/uptime.yml` asks the health address every five minutes, day and night, and the web app asks it whenever any page is opened (at most once a minute). Running all month uses 744 of the 750 free hours Render gives a workspace, so no second free service can run beside it. GitHub's scheduler can run late, so the first visitor after a gap may still wait about a minute.
- GitHub's scheduler proved unreliable (two runs in seven hours on the first night), so the same health check also runs from the development database every five minutes in the same hours: a `pg_cron` job named `wingzhub-api-uptime-check` that calls the health address with `pg_net`. Remove it with `select cron.unschedule('wingzhub-api-uptime-check');` when the API moves to a host that does not stop idle services.
- Both redeploy by themselves on every push to `main`. The Vercel project's Root Directory is `apps/web`; with it empty, every Vercel build fails with "No Next.js version detected". A manual deploy is `vercel deploy --prod` from the repository root.
- Not connected on staging: file storage (no uploads or video), email, AI practice, CAPTCHA.
- Still to do in the Supabase dashboard: Authentication, URL Configuration, set the Site URL to the Vercel address and add it to the redirect list.

## 3b and 4b. The owner's choice: API on Railway, web app on Vercel

Chosen by the owner on 23 Dec 2026 instead of sections 3 and 4 (see decision 34 for what it costs). Use either pair, not both.

### The API on Railway

1. New project, "Deploy from GitHub repo", pick this repository.
2. In the service's Settings: **Root Directory** `apps/api`. Railway then reads `apps/api/railway.json`, which builds the Dockerfile, checks `/api/v1/health` and keeps one replica. Keep it at one: rate limits are held in memory.
3. **Region**: the one nearest the database, because each request makes several database round trips. For the development project (Ireland) that is EU West; for a production project in Mumbai it is Southeast Asia (Singapore).
4. Variables: the same table as section 3. Do not set `PORT`; Railway provides it. `WEB_ORIGINS` is the Vercel address, `https://...`, with no trailing slash.
5. Settings, Networking, "Generate Domain". That address is `API_URL` for the web app. The API only answers requests that carry `PROXY_SHARED_SECRET`, so the address being public is expected.
6. Email loop: Railway keeps the container running, so `OUTBOX_WORKER_KEY` alone is enough; no scheduler is needed.

### The web app on Vercel

1. "Add New Project", import this repository, **Root Directory** `apps/web`. Framework (Next.js), pnpm and Node 22 are detected from the project.
2. Settings, Functions, **Function Region**: the one nearest the API (Dublin or Frankfurt for EU West; Singapore for Southeast Asia). The default is in the United States, which would add about half a second to every page.
3. Environment variables: the same table as section 4, with two differences: `TRUSTED_IP_HEADER` is `x-vercel-forwarded-for`, and `API_URL` is the Railway address. `NEXT_PUBLIC_SITE_URL` must be exactly the address people open (forms from any other address are refused), so set it after the first deploy shows the address, then redeploy.
4. Never set `DESIGN_PREVIEW`.

### Then, on Supabase

Authentication, URL Configuration: set **Site URL** to the Vercel address and add `https://<vercel address>/**` to the redirect list. Without this, the links in sign-up and reset emails point at localhost.

### Check it

- `https://<railway address>/api/v1/health` answers; `/docs` does not exist.
- The site's login page loads, sign-in works, and a student page shows data.
- `curl -I https://<vercel address>/login` shows the security headers (`Content-Security-Policy`, `Strict-Transport-Security`, `X-Frame-Options`).

## 5. First admin

Sign up on the site with the owner's email, confirm it, then as the migration user:

```sql
update app.profiles set role = 'admin' where email = '<owner email>';
```

After that, everything is done from the admin screens. See [ADMIN_GUIDE.md](ADMIN_GUIDE.md).

## 6. Checks before real students use it

1. Sign up, sign in, sign out, reset a password, with real email.
2. As admin: upload a video and a PDF to a lesson, publish, and watch it as an enrolled student on a phone. Confirm a student of another course and a general user cannot.
3. Upload a 200 MB file on a slow connection, interrupt it, and continue.
4. Book a counselling session and confirm both emails arrive with a calendar file that opens.
5. With a Groq key set: run one mock interview and one extempore from start to feedback.
6. Run a backup, then restore it into a throwaway project ([BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md)).
7. Run an automated security scan (OWASP ZAP baseline) against the staging address, fix every finding, and rerun the attack tests: `cd apps/api && uv run pytest`.
8. Go through "Before going live" and "Known gaps" in [SECURITY.md](SECURITY.md).

## 7. Moving the old data

Follow [MIGRATING_OLD_DATA.md](MIGRATING_OLD_DATA.md). The script defaults to a dry run and must never be pointed at the old live project without a deliberate decision.

## Updating later

Push to `main`; CI must be green. Apply new migrations with `scripts.migrate apply --production --confirm-target <project ref>` **before** deploying the API that needs them. Redeploy the API, then the web app.
