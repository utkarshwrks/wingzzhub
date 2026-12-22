# Security

Security is the first priority of this rebuild, ahead of features and speed. This document lists the threats considered, each control, where it lives, and how it is tested. It also says plainly what is **not** done yet.

Status words used below:

- **Tested**: an automated test fails if the control breaks.
- **Verified**: checked by hand against the development project in a real browser; not yet an automated test.
- **Built, untested**: the code exists but nothing has exercised it yet.
- **Not built**: designed, not implemented.

## Threat model

**What we protect:** paid course content; quiz answer keys and scores; students' personal data (name, email, phone, fees); admin powers; the service's availability on free tiers.

**Who might attack:**

| Attacker | What they try | Main defence |
| --- | --- | --- |
| Anyone on the internet | Read data with the public key; guess ids; flood sign-in | Nothing is reachable without a verified session; deny-by-default database; rate limits and CAPTCHA |
| A signed-in free user | Open paid content without enrolling | Enrolment and feature checks in the API, repeated by row-level security |
| An enrolled student | Read other students' data; get quiz answers; call admin routes; share their login; copy and share content | Per-caller scoping in API and database; answer keys in a separate table; device limit; watermark, access log and flags |
| A blocked or expired student | Keep using a session that is still technically valid | Account status and session checked on every request |
| A malicious website | Make a signed-in admin's browser perform actions (CSRF); frame the app (clickjacking); inject script (XSS) | SameSite cookies, Origin and header check; frame-ancestors 'none'; strict CSP, no raw HTML, httpOnly session |
| Someone who reads our JavaScript | Find secrets, rules or admin logic | There are none in it |

**Assumption:** the web front end is fully public. Anything it contains, an attacker has.

**Out of scope for Phase 1:** attacks on Supabase, Cloudflare or the hosting provider themselves; a compromised admin account (mitigated only by the audit log; two-factor sign-in for admins is recommended, see "Known gaps").

## Controls

### 1. Nothing valuable in the browser

| Control | Where | Status |
| --- | --- | --- |
| Only the Supabase URL and publishable key are public | `apps/web/src/env.ts`; server settings are in `env.server.ts`, which cannot be bundled for the browser | **Tested**: `tests/unit/no-secrets.test.ts` allows only five named public settings; CI greps the built bundle for secret names |
| Service key, signing keys, database URL live only in the API's environment | `apps/api/app/core/config.py` | **Tested**: same grep; the web app has no such settings at all |
| No answer keys, scoring, pricing or access rules in front-end code | Web components receive already-decided results as props | **Tested** for answer keys (`test_quiz_questions_never_include_the_answer`). Scoring and pricing endpoints are Phase 2 |
| No public source maps, no debug logs | `next.config.ts` (`productionBrowserSourceMaps: false`, `removeConsole`) | **Tested**: e2e "the production build ships no source maps"; lint forbids `console.log` |
| Production bundle is minified | Next.js default | **Verified** |
| Admin screens are not rendered for non-admins | `apps/web/src/app/admin/layout.tsx` | **Verified**: a student opening `/admin` gets "not found"; see limitation below |
| Secret scanning fails the build | `.github/workflows/ci.yml`, `.gitleaks.toml` | **Built, untested**: could not be run locally and the repository has no remote yet |

**Limitation, stated honestly.** Next.js serves script files as public static files. The server never sends a non-admin a page that references the admin scripts, but someone who guesses a script's hashed file name could download it. Those files contain form layout and labels only: no data, no secrets, no rules. Every admin action is enforced by the API. Fully hiding the files would need them served through an authenticated route, which is not done.

### 2. Authentication

| Control | Where | Status |
| --- | --- | --- |
| Signature, expiry, issuer and audience verified on every request | `app/core/security.py` | **Tested**: `test_bad_tokens_are_rejected`, `test_unsigned_token_is_rejected`; **Verified** against real Supabase tokens (ES256 via JWKS) |
| Session in Secure, httpOnly, SameSite cookies; nothing in localStorage | `apps/web/src/lib/supabase/server.ts`, `src/proxy.ts` | **Verified** in a browser (cookie flags; page script cannot see a token). **Tested**: source scan forbids browser storage and browser-side Supabase clients. `Secure` is on in production builds only, because local development uses http |
| Short-lived access tokens with refresh rotation | Supabase Auth default (1 hour, rotating refresh tokens); refreshed in `src/proxy.ts` | **Built**: relies on Supabase settings; keep "refresh token rotation" on in the dashboard |
| Logout ends access immediately | `app.auth_context()` checks the session row | **Tested**: `test_logout_ends_access_immediately`. **Verified** on the development project |
| Blocking a student ends access immediately | Same check, on account status; plus a ban at Supabase | **Tested**: `test_blocking_ends_access_on_the_next_request`. **Verified** in a browser |
| Email verification for self sign-up | Supabase Auth setting; links handled by `/auth/confirm` and `/auth/callback` | **Verified** on the development project: the setting is on, an unconfirmed account cannot sign in, the link works once and is refused on reuse. Sending the email itself is **untested**: it needs an email sender (DECISIONS.md, open question 3) |
| CAPTCHA on sign-up, sign-in and reset | `features/auth/turnstile.tsx`; verified by Supabase | **Built, untested**: off until keys are added |
| Rate limits on sign-in, sign-up, reset | `AttemptLimiter` in `lib/auth/actions.ts` (per IP), plus Supabase Auth's own limits | **Tested** (limiter logic). The limiter's memory is per web server instance |
| Admin-created accounts must change the temporary password | `must_change_password`, enforced in `CtxDep` | **Tested**: `test_forced_password_change_blocks_everything_else`. **Verified** in a browser |
| Sign-in and reset forms do not reveal which emails exist | Same message for wrong email and wrong password; reset always says "if that email has an account" | **Verified** |
| Post-login redirect cannot leave the site | `safeNextPath` | **Tested** |

### 3. Authorization

| Control | Where | Status |
| --- | --- | --- |
| Roles come from the database, never from the token or metadata | `app.auth_context()`, `handle_new_user` trigger | **Tested**: `test_role_claims_in_the_token_are_ignored`, `test_student_cannot_promote_themselves` |
| One shared dependency for role, feature and enrolment | `app/auth/context.py` | **Tested**: `test_non_admins_are_rejected_by_every_admin_route` walks every admin route; `test_every_route_except_health_requires_authentication` walks every route |
| Every query scoped to the caller | Row-level security policies | **Tested**: `test_student_sees_only_their_own_rows`, `test_student_cannot_read_another_student` |
| Blocked and expired students rejected by API and database | `app.is_active()`, `app.has_course_access()` | **Tested**: `test_blocked_student_sees_nothing_at_the_database`, `test_expired_or_paused_enrollment_gives_no_access` |
| RLS on every table, deny by default | `…000500_row_level_security.sql` | **Tested**: `test_every_table_has_row_level_security`, `test_without_a_caller_the_api_role_sees_nothing`. **Verified** on the development project (29 tables, 0 without RLS) |
| API uses a least-privilege role | `wingz_api` | **Tested**: `test_api_role_is_not_privileged`. **Verified**: not superuser, no bypass-RLS, cannot read `auth.users` |
| Browser-facing database roles can touch nothing | Revokes in the RLS migration | **Tested**: `test_browser_facing_roles_cannot_touch_the_schema`. **Verified**: Supabase's data API returns nothing for our tables |
| Random UUIDs for all public ids | Table definitions | **Tested**: `test_all_ids_are_random_uuids` |

### 4. Input and files

| Control | Where | Status |
| --- | --- | --- |
| Strict validation, unknown fields rejected | `RequestModel` (`extra="forbid"`) | **Tested** |
| Parameterised queries only | asyncpg bound parameters; ruff `S608` | **Tested**: `test_sql_injection_attempts_are_inert` |
| Presigned URLs last minutes and are issued only after an access check | `app/modules/catalog.py`, `core/media_tokens.py` | **Tested** against a fake store: expired, tampered, other user, other session, enrolment ended. **Not verified** against real R2 |
| Storage locations never sent to the browser | Lesson responses carry asset ids, not keys | **Tested**: `test_lesson_response_never_reveals_where_files_are_stored` |
| Uploads: real file type checked by content, size limits, random names, private bucket | Random storage keys and a private bucket are in the design | **Not built**: there is no upload endpoint in Phase 1. It must include content sniffing and size limits when added |

### 5. Web and API hardening

| Control | Where | Status |
| --- | --- | --- |
| Content Security Policy with per-request nonce; no inline script; browser may connect only to its own origin | `lib/security.ts`, `src/proxy.ts` | **Tested**: unit tests and e2e "security headers are set" |
| HSTS, no framing, strict referrer policy, nosniff | `next.config.ts`; API middleware | **Tested** (web, e2e). API headers **tested** in `test_health.py` |
| CORS limited to our own domain | `app/main.py` (`WEB_ORIGINS`) | **Tested** |
| CSRF protection for cookie sessions | Gateway Origin + header check; SameSite=Lax | **Tested**: unit tests, e2e forged request. **Verified** in a browser (403) |
| User and admin text never rendered as raw HTML | React escaping; lint rule `react/no-danger`; source scan | **Tested** |
| Rate limits per user and per IP; request size limit; capped page sizes | `core/ratelimit.py`, `core/middleware.py`, `core/schemas.py` | **Tested** |
| In production: API docs off, generic errors, no stack traces | `app/main.py`, `core/errors.py` | **Tested**: `test_errors_never_leak_internals` |
| Gateway forwards only well-formed API paths | `isForwardablePath` | **Tested** |

### 6. Content protection

| Control | Where | Status |
| --- | --- | --- |
| Signed media URLs tied to user and session, short expiry | Decision 27 | **Tested** (see section 4) |
| Watermark with the student's name and phone on pages | `components/shell/watermark.tsx`, on every student page | **Tested** (content and escaping). **Verified** in a browser |
| Watermark over video | | **Not built**: there is no video player yet |
| Device limit (2 devices, one at a time) | `app.register_device()`, `DeviceDep` | **Tested**: `test_student_is_limited_to_two_devices_and_one_at_a_time` |
| Every lesson and file access logged | `app.log_access()` | **Tested**: `test_every_lesson_and_file_open_is_logged` |
| Unusual patterns flagged | More than 25 different lessons in 10 minutes raises a flag; hitting the device limit raises a flag | **Tested**: `test_opening_many_lessons_quickly_raises_a_flag`. The admin screen to review flags is Phase 2; the dashboard shows the count |
| Encrypted streaming vs plain signed files | Compared in DECISIONS.md (28); recommendation: plain signed files | To be confirmed |

No technical measure stops a determined enrolled student from recording their screen. The aim is that sharing is inconvenient and traceable.

### 7. Logging and dependencies

| Control | Where | Status |
| --- | --- | --- |
| Sign-ins logged | `POST /me/session` writes `auth.sign_in` to the audit log | **Tested** |
| Failed permission checks logged | `log_denied` (structured log with reason, route template, user id) | **Tested** |
| Every admin write logged | `ctx.audit()` in each admin write; the audit log is append-only for the API role | **Tested**: `test_audit_log_is_append_only_and_admin_readable` and per-route assertions |
| Passwords, tokens and full personal data never logged | Logs carry the route template (not the URL), user id and request id | **Tested** in `test_units.py`. Reviewed by reading the code; there is no automated scan of all log calls |
| Lockfiles | `uv.lock`, `pnpm-lock.yaml`; CI installs with `--frozen` | Done |
| Dependency audit in CI | `pip-audit`, `pnpm audit` | Ran locally on 23 Dec 2026: no known vulnerabilities in either. In CI: **built, untested** |
| Automatic update alerts | `.github/dependabot.yml` | **Built, untested**: activates when the repository is on GitHub |

## Attack tests

`apps/api/tests/test_attacks.py` calls the API the way an attacker would, with real signed tokens, against a real Postgres with the real migrations.

| Attack | Test | Result |
| --- | --- | --- |
| Student calls admin routes | `test_non_admins_are_rejected_by_every_admin_route` (every admin route, as user, student and trainer) | 403 |
| Student reads another student's data | `test_student_cannot_read_another_student` | 403 / not visible |
| Student fetches quiz answers | `test_quiz_questions_never_include_the_answer`; `test_answer_keys_are_invisible_to_students_at_the_database` | No answer field; 0 rows |
| Student opens content they are not enrolled in | `test_student_cannot_open_a_lesson_of_another_course`, `test_general_user_cannot_open_any_lesson` | 403 / 404 |
| Reusing an expired media URL | `test_expired_media_link_is_refused` | Refused |
| Using someone else's media URL | `test_media_link_cannot_be_used_by_another_user_or_session` | Refused |
| Blocked student with a still-valid session | `test_blocking_ends_access_on_the_next_request` | 403 |
| Forged or unsigned token | `test_unsigned_token_is_rejected`, `test_bad_tokens_are_rejected` | 401 |
| Self-promotion to admin | `test_student_cannot_promote_themselves`, `test_user_cannot_change_their_own_role_through_profile_update` | Refused |
| SQL injection strings | `test_sql_injection_attempts_are_inert` | Treated as text |

Totals at the time of writing: API 108 tests, web 128 unit tests, 9 end-to-end checks, all passing locally.

In addition, these were run by hand against the development Supabase project. A new account whose sign-up metadata claimed `role: admin` came out as a plain `user`. With a real student's token: calling Supabase's own data API for our tables (nothing returned), opening `/admin` (not found), calling the admin API through the gateway (403), and using the session after logout (401).

## OWASP Top 10 (2021)

| Item | Result | Notes |
| --- | --- | --- |
| A01 Broken access control | **Addressed, tested** | Shared dependencies, RLS as second layer, route-walking tests |
| A02 Cryptographic failures | **Addressed** | TLS everywhere in production (HSTS); passwords handled only by Supabase Auth; media links signed with HMAC-SHA256; no secrets in code. Temporary passwords are shown once and never stored |
| A03 Injection | **Addressed, tested** | Bound parameters only; strict validation; no raw HTML; CSP |
| A04 Insecure design | **Addressed** | Threat model above; deny by default; server decides everything |
| A05 Security misconfiguration | **Mostly addressed** | Headers, docs off in production, generic errors, config validated at start-up. Depends on dashboard settings (email confirmation, token rotation) that code cannot enforce: listed under "Before going live" |
| A06 Vulnerable components | **Addressed** | Lockfiles, audits, Dependabot. CI not yet run |
| A07 Identification and authentication failures | **Mostly addressed** | Verified tokens, immediate revocation, rate limits, forced password change, 10-character minimum. CAPTCHA and leaked-password checks need switching on. No two-factor sign-in for admins yet |
| A08 Software and data integrity | **Addressed** | Locked dependencies; CI runs with read-only permissions; migrations are versioned and recorded |
| A09 Logging and monitoring failures | **Partly addressed** | Audit log, access log, denied-request logs and flags exist. Nobody is alerted yet: there is no notification when a flag is raised, and the review screen is Phase 2 |
| A10 Server-side request forgery | **Not applicable so far** | The API fetches no user-supplied URLs. Lesson links are stored and shown, not fetched; they must be https |

## OWASP API Security Top 10 (2023)

| Item | Result | Notes |
| --- | --- | --- |
| API1 Broken object level authorization | **Addressed, tested** | Every object read is filtered by RLS on the caller's id |
| API2 Broken authentication | **Addressed, tested** | See section 2 |
| API3 Broken object property level authorization | **Addressed, tested** | Response models list fields explicitly (no answer keys, no storage keys); request models reject unknown fields; a trigger guards role and status columns |
| API4 Unrestricted resource consumption | **Addressed, tested** | Rate limits, 1 MB request limit, page size capped at 100, query timeouts. Limits are per instance |
| API5 Broken function level authorization | **Addressed, tested** | `AdminDep` on every admin route; test walks all routes |
| API6 Unrestricted access to sensitive business flows | **Partly addressed** | Sign-up is rate limited; CAPTCHA is ready but off. Device limit and access flags cover content scraping |
| API7 Server-side request forgery | **Not applicable so far** | As A10 |
| API8 Security misconfiguration | **Mostly addressed** | As A05. CORS restricted; docs off in production |
| API9 Improper inventory management | **Addressed** | One versioned API (`/api/v1`); `openapi.json` is generated and checked in CI; the old Supabase edge function and direct table access are not part of the new system |
| API10 Unsafe consumption of APIs | **Addressed** | The only upstream APIs are Supabase Auth and R2, called with fixed URLs, timeouts, and errors mapped to generic messages |

## Known gaps

In rough order of importance:

1. **CI has never run.** The repository has no GitHub remote, so "CI green" is not yet true. Every step except the secret scan and the Docker build was run locally and passes.
2. **CAPTCHA, Google sign-in and real email sending are not switched on.** They need accounts and keys (DECISIONS.md, "To switch on").
3. **No file uploads and no real storage.** Content-type sniffing and size limits must be part of the upload endpoint when it is written.
4. **No video player, so no video watermark.**
5. **Nobody is notified of security flags.**
6. **No two-factor sign-in for admins.** Supabase Auth supports authenticator apps for free; recommended before go-live.
7. **Rate-limit counters are in memory**, per server instance, and reset on restart.
8. **Admin script files are public static files** (section 1 limitation).
9. **Rotate the development project's secret key and database password** before the project is used for anything beyond local development.

## Before going live

- Create the production Supabase project in Mumbai; apply migrations with `--production`; set a fresh `wingz_api` password.
- In the Supabase dashboard: confirm email verification is on; refresh token rotation on; enable leaked-password protection if available on the plan; add Turnstile; set the site URL and redirect URLs; turn off the unused data API if the dashboard allows it.
- Set `ENVIRONMENT=production`, real `WEB_ORIGINS`, and a strong `PROXY_SHARED_SECRET` and `MEDIA_SIGNING_KEY` in the API; the API refuses to start in production without them.
- Never set `DESIGN_PREVIEW` on the live web app.
- Make the first admin by hand: sign up, then `update app.profiles set role = 'admin' where email = '…';` using the migration user.
