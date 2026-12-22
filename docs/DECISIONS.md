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

## To switch on (needs accounts and keys; all free)

| What | Steps |
| --- | --- |
| CAPTCHA | Create a Turnstile widget in Cloudflare. Put the **site key** in `NEXT_PUBLIC_TURNSTILE_SITE_KEY`. Put the **secret** in Supabase → Authentication → Bot and Abuse Protection. Note: once on, it applies to every sign-in on that project |
| Google sign-in | Create OAuth credentials in Google Cloud, add them in Supabase → Authentication → Providers → Google, add `<site>/auth/callback` to the allowed redirect URLs, set `NEXT_PUBLIC_GOOGLE_AUTH_ENABLED=true` |
| Email confirmation | On in Supabase. For links that also work when the email is opened on another device, set the email templates' link to `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email` (and `type=recovery` for the reset email). Supabase's built-in email sender is limited to a few emails an hour and is meant for testing; real use needs your own SMTP (see open question 3) |
| File storage | Create an R2 bucket (private) and an API token limited to it; fill the `R2_*` values in `apps/api/.env` |

## Open questions

1. **Web hosting.** Vercel's free "Hobby" plan is for non-commercial use, and WINGZ Academy is a business. Options that stay free: Cloudflare Pages/Workers (allows commercial use; needs an adapter for Next.js), or run the web app on the same free host as the API. Not chosen yet.
2. **API hosting.** Free hosts for a container either sleep when idle (first request after a quiet spell takes many seconds) or have small monthly allowances. Candidates: Google Cloud Run (free allowance, has a Mumbai region, scales to zero), Render free (sleeps), Koyeb free. Cloud Run in Mumbai is the suggestion, but it requires a billing account on file even if the bill is zero.
3. **Sending email.** Sign-up confirmation and password reset emails need an SMTP provider for real volumes. Several have free tiers (for example Resend, Brevo). This needs an account and a domain the academy controls.
4. **Supabase free plan pauses a project after about a week with no activity**, and has no self-serve backups. Fine for development; for the live academy, decide whether that risk is acceptable or whether the paid plan is worth it.
5. **Video approach** (decision 28): confirm plain signed files.
6. **Trainers.** They currently land on the student home and have no screens of their own. What should a trainer be able to do in Phase 2?
