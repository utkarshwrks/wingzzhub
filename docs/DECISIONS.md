# Decisions

Each entry: what was decided, and why. Unresolved items are at the end under "Open questions".

Free-tier figures below were correct when written (December 2026). Providers change them; check the provider's pricing page before relying on a number.

## Shape of the system

**1. One API service, one database, no queues.**
A few thousand students do not need more. Module boundaries inside the API (`app/modules/*`, which do not import each other) keep the option of splitting later without paying for it now.

**2. The browser never talks to Supabase or the database. All data goes through FastAPI.**
The old app let the browser query tables directly, so every access rule had to be a database policy and any mistake was reachable from the browser console. Now there is one place that decides.

**3. All tables live in a schema called `app`, not `public`.**
Supabase's auto-generated data API serves the `public` schema to anyone holding the publishable key. Keeping our tables out of `public`, and giving the `anon` and `authenticated` roles no rights on `app`, means that API has nothing to serve. Verified on the development project: a signed-in student calling it directly gets "table not found" and "schema not exposed".

**4. The API connects as `wingz_api`, a role with no superuser and no bypass-RLS rights.**
Least privilege. If the API is ever tricked into running the wrong query, row-level security still applies to it. The role cannot read `auth.users`. Migrations run as a different, more powerful user that the running API never has.

**5. Row-level security carries the caller's identity through a transaction setting.**
Each request runs in one transaction and sets `app.user_id` and `app.session_id` for that transaction only. Policies read them through helper functions. This gives a real second layer without one database role per user. Because the setting is transaction-local, it works behind a connection pooler and cannot leak between requests.

**6. Raw SQL with asyncpg and bound parameters, no ORM.**
The security model is written in SQL (policies, functions); queries that are also SQL are easier to read against it. Every value is a bound parameter, never formatted into the query text; a lint rule (ruff `S608`) and a test guard this.

**7. Roles come from the database on every request.**
The token says who the caller is; `app.profiles` says what they are. A role written into sign-up metadata or a token claim is ignored, and a test proves it.

**8. Logout and "block student" take effect on the next request.**
Access tokens stay valid until they expire, so checking the signature alone would leave a blocked student signed in for up to an hour. Every request also checks that the session row still exists and that the account is active. Blocking also bans the user at Supabase, so they can neither sign in nor refresh a token. Cost: one database round trip per request, which is merged with the identity lookup.

**9. Fee totals are derived.**
No stored total to drift out of step with payments. Two views add up enrolments and payments on read. A test fails if a `total_fee` column is ever added.

**10. Quiz answer keys sit in their own table.**
A policy on a separate table is simpler to get right than hiding one column. Students have no policy on it at all; a test tries to read it as a student at the database level.

**11. Idempotent writes use an `Idempotency-Key` header.**
On a poor mobile connection, a retried "add student" must not create two accounts. The temporary password is never stored, so a replayed request returns the same student with `temporary_password: null`.

**12. Rate limits are kept in the API's memory.**
There is one API instance, so a shared store (Redis) would be a paid or extra moving part for no gain. Limits: per IP, per user, and a tighter one for sensitive actions. If the API is ever run as several instances, this must move to a shared store; until then it is correct.

**13. The API trusts `X-Forwarded-For` only with a shared secret.**
Otherwise anyone could send a fake address and dodge per-IP limits. The web server sends the secret with every call.

**14. A guard refuses the live project.**
`PRODUCTION_SUPABASE_REF` holds the live project's id. The API and the migration script refuse to start against it unless explicitly running in production mode. Tests refuse any database host that is not local.

**15. Tests run on a throwaway local Postgres.**
`pgserver` on a laptop, a service container in CI. Supabase Auth is replaced by a fake. Tests are fast, free, and cannot damage a hosted project.

## Web

**16. Session in httpOnly cookies, with Supabase called only from the web server.**
The usual Supabase setup keeps tokens where page JavaScript can read them. Here the sign-in form posts to our server, which talks to Supabase and sets cookies marked httpOnly, Secure and SameSite=Lax. An injected script cannot steal the session. Verified in a real browser: the page's JavaScript sees no token in cookies or storage.

**17. A same-origin gateway (`/api/v1/*` on the web app) instead of calling the API from the browser.**
Because the browser cannot read its token, something must attach it. The gateway does, on the server. Side benefits: the API's address is not public knowledge, CORS is not needed for the app, and the CSP can restrict the browser to its own origin.

**18. CSRF protection is an Origin check plus a custom header.**
Cookie sessions need it. A write through the gateway must come from our origin and carry `X-Requested-With: wingz-web`. Another site cannot do either. Sign-in forms are Next.js Server Actions, which have their own origin check.

**19. Auth forms use server actions; the admin form uses React Hook Form + Zod.**
Sign-in must work the moment the page appears on a slow phone, before scripts finish loading, so those forms are plain HTML forms posting to the server. The add-student form is richer (per-course fees) and benefits from client-side validation. In both cases the server validates again.

**20. System fonts, no web font.**
A display font was considered and left out. On mobile data a font is a visible delay for a small gain, and the identity is carried by the logo, the monochrome palette and the accent colour. Easy to add later.

**21. Accent colour: saffron (`#C2410C` light, `#FB923C` dark).**
It is the one colour besides black, white and greys (status colours aside). It passes AA contrast on every surface it is used on; a test checks this from the real CSS.

**22. Theme choice is stored in a cookie, not localStorage.**
The server can then render the right theme on the first paint with no flash and no inline script. It is the only cookie JavaScript can read, and it holds one word.

**23. Admin pages are gated on the server.**
`/admin` renders only after the API confirms the caller is an admin; everyone else gets "not found". See the limitation in SECURITY.md about static script files.

**24. Design preview pages (`/design/*`) exist only when `DESIGN_PREVIEW=1`.**
They show the student home and admin dashboard with made-up data, for review and for the accessibility tests. Unset on the live site, they return "not found".

**25. TypeScript 5.9, not 7.**
The tool that generates the typed API client (`openapi-typescript` 7) does not run on TypeScript 7 yet. Revisit when it does.

## Files and video

**26. All files go to a private Cloudflare R2 bucket, reached only by presigned URLs.**
R2's free tier: 10 GB stored, 1 million writes and 10 million reads a month, and no charge for downloads (egress). Download charges are what make video expensive elsewhere.

**27. Media links are two-step.**
The API gives the browser a link to itself, signed and bound to the asset, the user, the session and a short expiry. When that link is opened, the API re-checks access and only then redirects to a storage URL that lasts about a minute. A link copied to a friend fails (wrong session); a link kept for later fails (expired); a link used after the enrolment ends fails (access re-checked). All three are tested.

**28. Video: plain signed files now, not encrypted-segment streaming. Recommended; to be confirmed.**

| | Plain signed MP4 | Encrypted segments (HLS + AES-128) |
| --- | --- | --- |
| How it works | One file per video; the short-lived signed link above | Video cut into hundreds of small encrypted pieces; player fetches a key from our API |
| Stops a casual "copy the link" | Yes (link is bound to user and session, and expires) | Yes |
| Stops "right-click, save video" | Mostly: the link dies in a minute, but a download started in time completes | Yes for the casual user: there is no single file |
| Stops a determined enrolled student | No | No. The key is delivered to their browser; free tools can save the stream. Only DRM (Widevine/FairPlay) raises this bar, and that is a paid service |
| Stops screen recording | No | No |
| Free-tier cost | 1 read per view | Hundreds of reads per view. At ~400 segments, 10 million free reads is about 25,000 full views a month, enough for a few thousand students but worth watching |
| Preparing a video | Upload it | Must be transcoded and encrypted first. Needs a machine to run `ffmpeg`; no free hosted service does this. An admin's laptop or a manual step |
| Works on poor connections | Seeking works; one quality only | Better: can offer several qualities and switch |
| Complexity | Low | Meaningfully higher: key endpoint, player library, packaging pipeline |

Neither option stops a student who is determined to copy. What deters sharing is that it is traceable: the name-and-phone watermark over the video, the per-view access log, the two-device limit and the unusual-pattern flag. Those are in the design for both options. So the extra cost and complexity of encrypted segments buys protection only against the casual "save video" case.

Recommendation: start with plain signed files. Move to HLS later if adaptive quality on slow connections becomes the real need; that, more than protection, is its benefit. Cloudflare Stream would do all of this well, but it is paid, so it is not proposed.

## Hosting (free tiers)

**29. Region matters, and the development project is in the wrong one for production.**
The development Supabase project is in Europe (Ireland). From India, each database round trip from a development machine took about 165 ms, and an API request makes four to eight, so pages took 1 to 2 seconds in development. This is geography, not load. For production: create the Supabase project in **Mumbai (ap-south-1)** and host the API in or next to that region. Then a round trip is a few milliseconds.

**30. CAPTCHA: Cloudflare Turnstile.**
Confirmed free: Cloudflare's plans page lists Turnstile's Free plan at no cost with up to 20 widgets. Supabase Auth verifies Turnstile tokens natively, so the check happens at Supabase on sign-up, sign-in and password reset.

**31. Hosting recommendation: Cloudflare Workers for the web app, Google Cloud Run in Mumbai for the API.**
Compared on 23 Dec 2026 from each provider's own pricing, limits and terms pages. Both picks allow commercial use on their free tier.

| Host | Free tier in brief | Region near India | Commercial use on free | Verdict |
| --- | --- | --- | --- | --- |
| Vercel Hobby | 100 GB transfer, 1M invocations | Not confirmed | **No**: "personal or non-commercial use" only | Excluded |
| Netlify Free | 300 credits a month, hard stop when used up | Not checked | Yes (stated in Netlify's announcement; the agreement itself could not be read) | Only for a very quiet launch |
| Cloudflare Workers Free (Next.js through OpenNext) | 100,000 dynamic requests a day, static files unlimited, no sleep, 5 scheduled triggers, 10 ms CPU per request | Edge network | No non-commercial clause. The site may not collect card details on its own pages | **Web app** |
| Google Cloud Run | 2M requests, 180,000 vCPU-seconds and 360,000 GiB-seconds a month; scales to zero; 3 free scheduled jobs | **Mumbai** | Yes | **API** |
| Render free | 0.1 CPU, 512 MB, sleeps after 15 minutes, about a minute to wake, no free scheduled jobs | Singapore (free availability there not stated) | No non-commercial clause; docs say not for production | Runner-up for the API |
| Fly.io | $5 of usage a month once a card is added; whole month billed if exceeded | Singapore | No restriction stated | Possible, with a billing trap |
| Railway Free | $5 of usage a month, sleeps, stops when used up | No choice | No restriction stated | No custom domain for containers |
| Koyeb free | One small instance | Frankfurt or Washington only | Docs say not for production | Too far from Mumbai |
| Oracle Always Free | Two small VMs plus Arm capacity, always on | Home region only | Not checked | Powerful, but a server to manage |
| Hugging Face Docker Spaces | Now needs a paid plan; blocks database ports | | | Excluded |
| Deno Deploy | Being shut down in April 2027 | | | Excluded |

Why these two: Cloud Run is the only free option in the same city as the production database, runs the existing Docker image unchanged and has free scheduled jobs for backups. Cloudflare has no cold start and generous request limits. The costs: Cloud Run needs a billing account with a card on file (set a budget alert; traffic leaving to India may incur small charges), and it starts cold after idle (seconds). On Cloudflare the 10 ms CPU limit and the experimental support for this app's `proxy.ts` must be load-tested before committing; if either fails, run the web app as a second container on Cloud Run. **Needs your decision**, because Cloud Run requires a card.

Cheapest paid step if free proves too slow: Cloudflare Workers Paid at $5 a month for the web; one always-on small instance for the API (Fly.io from about $2.19 a month in Singapore, or a minimum instance on Cloud Run to stay in Mumbai).

The real client address comes in `CF-Connecting-IP` on Cloudflare; set `TRUSTED_IP_HEADER` accordingly. The header on Cloud Run was not verified.

**32. AI provider: Groq first, Gemini as an optional second, both behind one interface.**
Read on 23 Dec 2026.

| | Groq free plan | Gemini free tier |
| --- | --- | --- |
| Models | `openai/gpt-oss-120b`, `openai/gpt-oss-20b` (the Llama models left the free plan in August 2026) | `gemini-3.5-flash-lite` and other Flash models |
| Limits | 10 requests a minute, **100 requests a day**, 8,000 tokens a minute, 200,000 tokens a day, per model, for the whole organisation | **Not published** for text models; visible only in the AI Studio dashboard once a key exists |
| Used for training | No: "not permitted to use Inputs or Outputs for training" | **Yes**, and "human reviewers may read, annotate, and process" it |
| Retention | Not kept by default; abuse logs up to 30 days; stored in the United States | Not stated |
| Rate-limit signal | HTTP 429 with `retry-after` | HTTP 429, no `retry-after` documented |
| Commercial use | Allowed | Allowed |
| Age | Account holder must be 18+ | Account holder 18+, and the app must not be "likely to be accessed by individuals under the age of 18" |

Decisions that follow:
- Groq is the default because it does not train on what students say and publishes its limits. Gemini is supported by an adapter but stays off unless you accept its free-tier data terms and restrict the feature to students aged 18 or over (or attach billing, which changes its data terms).
- Capacity on Groq's free plan is small and is shared by the whole academy: about 24 mock interviews a day (8 model calls each, two models) and about 100 extempore sessions a day (one call each). The per-student daily limit in the database therefore sits behind an academy-wide daily limit, and "busy, try later" will be a normal sight at peak times. Suggested per-student limits to start: 1 extempore a day, 1 mock interview a week. Paying Groq per use removes the cap; its current prices could not be read.
- Nothing personal is sent: no name, phone, email or student id. Spoken answers can contain a name or number, so emails and long digit runs are removed on the server before sending, and the screen tells students not to state personal details.
- Student input is untrusted. The model gets no tools and no data beyond the conversation, its reply is validated against a fixed shape, and it is shown as plain text.

**33. Error tracking and email.**
Sentry's free Developer plan (5,000 errors, 30 days, one user) for errors from both services, with personal data scrubbed before sending. Better Stack's free tier is "for personal use" and is not used. For email, Resend's free plan (3,000 a month, 100 a day) over SMTP for Supabase Auth and over its HTTP API for booking confirmations; creating hundreds of students in one day would exceed 100 emails, so invitations must be spread out or a second sender added. Both need accounts, and email needs a domain the academy controls. Until then, error tracking is off and emails wait in the outbox.

## To switch on (needs accounts and keys; all free)

| What | Steps |
| --- | --- |
| CAPTCHA | Create a Turnstile widget in Cloudflare. Put the **site key** in `NEXT_PUBLIC_TURNSTILE_SITE_KEY`. Put the **secret** in Supabase → Authentication → Bot and Abuse Protection. Note: once on, it applies to every sign-in on that project |
| Google sign-in | Create OAuth credentials in Google Cloud, add them in Supabase → Authentication → Providers → Google, add `<site>/auth/callback` to the allowed redirect URLs, set `NEXT_PUBLIC_GOOGLE_AUTH_ENABLED=true` |
| Email confirmation | On in Supabase. For links that also work when the email is opened on another device, set the email templates' link to `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email` (and `type=recovery` for the reset email). Supabase's built-in email sender is limited to a few emails an hour and is meant for testing; real use needs your own SMTP (see open question 3) |
| File storage | Create an R2 bucket (private) and an API token limited to it; fill the `R2_*` values in `apps/api/.env` |

## Open questions

1. **Hosting.** See decision 31: Cloudflare Workers for the web app and Google Cloud Run (Mumbai) for the API are recommended. Cloud Run needs a billing account with a card. Not chosen yet.
2. **AI provider.** See decision 32: Groq's free plan is the default; its capacity is about 24 mock interviews and 100 extempore sessions a day for the whole academy.
3. **Sending email and error tracking.** See decision 33: Resend and Sentry free plans are suggested; both need accounts, and email needs a domain the academy controls.
4. **Supabase free plan pauses a project after about a week with no activity**, and has no self-serve backups. Fine for development; for the live academy, decide whether that risk is acceptable or whether the paid plan is worth it.
5. **Video approach** (decision 28): confirm plain signed files.
6. **Trainers.** They currently land on the student home and have no screens of their own. What should a trainer be able to do in Phase 2?

**34. The owner chose Railway for the API and Vercel for the web app (23 Dec 2026), over the recommendation in decision 31.**
Recorded as the owner's decision, with what it costs, checked the same day on each provider's own pages:

- **Railway is not free past the trial.** The trial is a one-time $5 credit that expires after 30 days. After it, the Free plan gives $1 of usage a month and no custom domain, which will not keep an always-on API running; the Hobby plan is $5 a month including $5 of usage, with 2 custom domains.
- **Vercel Hobby is free but its terms limit it to personal, non-commercial use.** An academy that charges fees is commercial use, so the plan that fits the terms is Pro (paid). Hobby allows one function region and stops serving when its monthly allowance is used up.
- Neither has a Mumbai region for this setup: the nearest are Singapore (Railway) and Singapore or Mumbai for Vercel functions. The API must sit next to the database first, the web functions next to the API second.

Nothing in the code is tied to either host: the API is the same Docker image and the web app is a standard Next.js build, so moving to the hosts in decision 31 later is a settings change. `apps/api/railway.json` holds the Railway settings; Vercel needs no file.


**35. Staging API on Render's free plan, with an honest health check to keep it running (24 Dec 2026).**
The owner cannot pay for Railway now and will not accept a service that takes a minute to wake. Render's free plan needs no card but stops a service after 15 minutes without a request. A scheduled, labelled health check during the hours students use the site keeps it running, and the login page nudges it as a second line. The check is not disguised as a visitor: hiding it would be working around the host's rules and would risk the service being suspended. Limits accepted: a small shared machine (0.1 CPU, 512 MB), 750 free hours a month shared by every free service in the owner's Render workspace, and a possible one-minute wait if the scheduler runs late. The exit is unchanged: the same Docker image runs on Railway or Cloud Run.

**36. Client features, phase 1: what was chosen where the brief left room (27 Dec 2026).**
The brief is `docs/CLIENT_FEATURES_RULES.md`. Where it was silent, the choice that exposes less and keeps more on the server was taken:

- **One practice engine, apart from quizzes.** Reading and parajumble sets have their own tables and functions; the quiz engine is untouched. A student sees nothing of a set, not even its title, before the server starts an attempt. Starting again resumes an open attempt instead of making a second one, so no `Idempotency-Key` is needed. Retakes are allowed; the best score is worked out on read.
- **General sets are reached only through a live board.** A general reading set that is on no published, started board is a 404 for students. Parajumble sets are CAT only, because boards carry reading sets.
- **Late answers count for nothing.** A submit after the deadline (plus 30 seconds for a slow connection) closes the attempt with a score of zero for the unanswered part rather than an error, so the student still gets the review.
- **Staff previews do not count.** Attempts by trainers and admins are left out of a set's attempt count and average.
- **Bank rows on a board cannot be deleted** (409) until they are taken off it; a part that staff later unpublish is hidden from the published board rather than breaking it.
- **Students have no policy on the word bank.** Words reach them only through a board or a dealt round.
- **Fun Fact.** A round is 10 questions when the bank allows and never fewer than 4; with fewer the game is not offered. Wrong options come from the same level first. Fill the Blank needs the word, whole, in its example; Word Scramble needs a single word of 4 to 15 letters. An abandoned round (not submitted within 30 minutes) still uses one of the day's point slots and counts towards the cap, so abandoning cannot be used to look for an easy deal. Points count the first five rounds *started* on an India day. The weekly table is capped at ten rows by position, plus the caller's own row; staff do not appear.
- **MBA corner starts as "Coming soon".** The feature-access table has no way to hold "specific courses" with no course chosen that would differ from closed, so the seeded mode is the one that says so on screen. An admin switches it to "specific courses" and picks the course.
- **MBA PDFs get their own upload purpose and token purpose**, rather than reusing lesson assets, so a link minted for one kind of file can never open another. The file columns are writable only by database functions.
- **Movies are admin only**; the other content is under `/staff/*` with deletes kept for admins. The brief names the admin panel for movies and staff for the rest.
- **Links** are held to the stricter of the API's and the database's rules: https, no user name or password in the address, 500 characters.
- **Question editing is by text.** Staff type or paste every question of a set in one box, in the same format bulk paste reads. One format to learn, and a set can be copied out and back.
- **Trainer screens.** The admin-page guard test lists which areas admit trainers; the five weekly-content areas were added to that list. The test still fails for any other page that admits a trainer.

Not done in this phase, by design: the Writing section and GD brainstorming with AI review (phase 2), internships and jobs (phase 3).

**37. Client features, phase 2: what was chosen where the brief left room (28 Dec 2026).**

- **Embeddings have their own switch, off by default.** `EMBEDDING_PROVIDER=gemini` with `GEMINI_API_KEY` turns them on. Off, retrieval uses full-text search alone and every feature still works. Moving generation or embeddings to a paid plan is a change of environment values and of the limits in Settings.
- **The vector column is 768 wide.** A model of another width needs a migration; a new model or version of the same width re-indexes in the background and search switches when the new set is complete.
- **Free-plan limits.** 2 writing reviews and 6 GD replies a day for each student; 30 of each a day for the academy; 2 GD sessions a week. All are settings. They follow the capacity in decision 32.
- **Only staff-written text is indexed.** Student writing is stored as written, for its owner only, and redacted only in the copy sent to a provider.
- **Prompt pictures are sent by the API, not by a redirect to storage.** The Content Security Policy allows images from the site itself only, and a storage address would have gone on working after the PPDT viewing time.
- **PPDT.** It has its own feature row so it can be closed alone, and appears as a tab inside Writing, not in the navigation. A revision is not timed and does not show the picture again. If the connection fails after the picture is released, the attempt is spent.

**38. Client features, phase 3: internships and jobs (28 Dec 2026).**

- **Listings are genuine, always.** They come from the Himalayas jobs API and from openings staff post. Nothing is scraped, and no listing is seeded, not even in the demo set (the owner's instruction, which replaced the brief's 300 invented demo listings). Invented listings exist only in tests, the evaluation fixture and the load test, inside databases and transactions that are thrown away. The demo set carries one career profile and no listing.
- **Himalayas' API is followed as documented on 28 Dec 2026**: search by country, seniority and employment type, newest first, and one job checked by its own address. Their terms are treated as requirements: the apply link is used unchanged, every card links back to the listing, listings are shown on this site only, and expired ones are removed. Without a key the sync stays small: 10 pages and 40 re-checks a run, every six hours.
- **A third source is a documented empty slot.** It needs the owner's keys and the owner's check of that provider's terms, so the database refuses to switch it on.
- **One new dependency: `pypdf`** (pure Python) for PDF text. DOCX is read with Python's own zip and XML modules, so no DOCX library was added. Both run in a child process with no environment, 10 pages, 30 seconds and 30,000 characters.
- **The file is read in the background; the draft is made in the student's request.** The worker has no user, so it only turns a file into text. The one AI call that follows goes through the same redaction, limits and checks as every other, as the student.
- **Uploading a resume file keeps the Resume review rules unchanged.** A student to whom Resume review is not open pastes the text or uses the form. Opening file upload to everyone with Internships and jobs would have changed an existing access rule.
- **A new worker key, `JOBS_WORKER_KEY`** (service key `jobs`), for the sync and the resume reader, kept apart from the indexer's and the mail sender's so each can be revoked alone.
- **Matching is a database function and exact.** It compares a profile with every open listing (at most 5,000) and merges the vector and full-text rankings. It runs on the first read after a sync or an edit and is stored per profile version. No approximate index: at this size it would save nothing and would lose matches under the filters.
- **Strength is the better of similarity and shared skills.** The similarity bands are settings and depend on the embedding model; shared skills are counted in the database and work with embeddings off. A listing in no band is shown as "Recent", never as a match. No percentage is shown anywhere.
- **The bands are starting values until measured with the real model.** No embedding key exists in development, so `scripts.eval_jobs` has run with the stand-in only. It prints suggested bands when run with a real provider.
- **Closed listings are kept for 30 days, unseen.** Students stop seeing a listing the moment it closes. The row stays so that a listing which reappears is not counted as new, then it is deleted with its vector.
- **Email is a way to apply only for the academy's own openings**, shown as a checked `mailto:` link. Outside listings always need an https link.
- **Deleting a career profile needs no feature access.** A student can remove their data even after the section has been closed to them.
- **The outbound allow-list covers the job-source client and the AI providers.** Supabase Auth, file storage and email keep the fixed hosts they were configured with at start-up.
- **Switching a source off stops fetching and nothing else.** Listings already stored stay until they close by age or an admin hides them. Hiding them all at once would need a rule the brief did not ask for.
- **An unusable AI reply counts towards the day's limit for the career draft and the job-fit explanation** (from the security review). Their input is wholly the student's or a listing's, so a reply can be made to fail on purpose. Writing and GD reviews keep the earlier rule that a failed review uses nothing.
- **Prompts with attempts** cannot be deleted or change kind.
- **GD brainstorming lists every published topic**, through a function that checks the feature, without widening the table policy from phase 1. A turn whose review fails is not kept and uses no allowance. A session never reviewed is cleared when the next one starts. If a topic is deleted, its sessions close and the notes stay.
- **Idempotency.** Starting a GD session and adding a turn require an `Idempotency-Key`. A writing review needs none: it is stored once for each submission.
- **Token counts in the call log are estimates** where the provider reports none.
- **The gateway waits 25 seconds** for a writing review or a GD reply, as it does for AI practice.
- **The CI database image is `pgvector/pgvector`** in place of plain Postgres, chosen by the owner.
- **Existing tests changed** only where the phase adds rows they list: the pinned settings and the seed's table lists.
