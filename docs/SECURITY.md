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
| No answer keys, scoring, pricing or access rules in front-end code | Web components receive already-decided results. Quiz start, timing and scoring run in database functions; the browser sends only the chosen option | **Tested**: `test_quiz_questions_never_include_the_answer`, `test_early_finisher_cannot_learn_which_answers_were_right`, and the student quiz tests search every response of a running attempt for the key |
| No public source maps, no debug logs | `next.config.ts` (`productionBrowserSourceMaps: false`, `removeConsole`) | **Tested**: e2e "the production build ships no source maps"; lint forbids `console.log` |
| Production bundle is minified | Next.js default | **Verified** |
| Admin screens are not rendered for non-admins | `apps/web/src/app/admin/layout.tsx`; every admin page calls `requireAdmin()` or, for the review queue only, `requireStaff()` (`features/admin/require-role.ts`) | **Tested**: `tests/unit/admin-guard.test.ts` fails the build if any admin page lacks the check; `admin-people-roles.test.tsx`. **Verified**: a student opening `/admin` gets "not found"; see limitation below |
| Secret scanning fails the build | `.github/workflows/ci.yml`, `.gitleaks.toml` | **Tested** in CI: scans the whole history and the working tree on every push |

**Limitation, stated honestly.** Next.js serves script files as public static files. The server never sends a non-admin a page that references the admin scripts, but someone who guesses a script's hashed file name could download it. Those files contain form layout and labels only: no data, no secrets, no rules. Every admin action is enforced by the API. Fully hiding the files would need them served through an authenticated route, which is not done.

### 2. Authentication

| Control | Where | Status |
| --- | --- | --- |
| Signature, expiry, issuer and audience verified on every request | `app/core/security.py` | **Tested**: `test_bad_tokens_are_rejected`, `test_unsigned_token_is_rejected`; **Verified** against real Supabase tokens (ES256 via JWKS) |
| Session in Secure, httpOnly, SameSite cookies; no token or personal data in localStorage (the only entry is the upload note described under "Known gaps") | `apps/web/src/lib/supabase/server.ts`, `src/proxy.ts` | **Verified** in a browser (cookie flags; page script cannot see a token). **Tested**: source scan forbids browser storage and browser-side Supabase clients. `Secure` is on in production builds only, because local development uses http |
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
| Referral codes: the sign-up check is the one route besides health that needs no sign-in. It answers only "usable or not", is limited per address, and is reachable only through the web server. A code is claimed at the first sign-in and its limit holds under simultaneous claims; codes are admin only and a claim is written only by database functions | `app/modules/referrals.py`; `20261228000501_referral_codes.sql` | **Tested**: `test_referrals.py` (check, rate limit, simultaneous claims, row-level security) |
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
| Uploads go straight from the browser to a private bucket in parts | `app/modules/uploads.py`, `app/integrations/storage.py`, `app.uploads` register. The database picks a random storage name; the browser never chooses or sees it | **Tested** (`tests/test_uploads.py`, 50+ tests) against an in-memory store, and **verified** end to end against a local S3-compatible server. **Not verified** against real R2 |
| Real file type decided from the file's bytes, not its name or declared type | Magic numbers; for Word/PowerPoint/Excel files the zip directory is parsed and must list the real document entries; macro-enabled files and legacy `.doc`/`.ppt`/`.xls` are refused | **Tested**: `test_content_type_is_worked_out_from_the_bytes`, `test_fake_word_documents_are_refused_and_deleted`, `test_legacy_office_files_are_not_accepted_anywhere` |
| Size limits per kind of file | `app.upload_rules` (resume 5 MB, video 2 GB, audio 200 MB, PDF and other files 50 MB); each part address is signed for one exact size; real size re-checked after upload | **Tested**: `test_oversize_file_is_rejected`, `test_part_url_signs_the_content_length`. Whether R2 enforces the signed size is **not verified**; the check at completion is the second line |
| Who may upload what | Lesson files: admins only. Resumes: accounts with the resume-review feature, own uploads only | **Tested**: other people's uploads answer 404 on every upload route |
| No orphaned files | Every object storage is asked to hold has a row in `app.uploads`. A refused, cancelled, failed or deleted item is marked `discarded` and its object is deleted in the same request; a sweep clears uploads abandoned for 24 h (runs on ordinary admin requests, at most every 10 minutes) | **Tested**: `test_failed_resume_submit_leaves_the_upload_discarded`, `test_abandoned_uploads_are_swept_by_ordinary_admin_requests`, lesson and asset deletion tests. **Verified**: after the end-to-end run the bucket was empty |
| Links are https only | Lesson links, library items and LinkedIn URLs are validated by the API and again by the database; LinkedIn links must be on `linkedin.com` | **Tested**: `test_linkedin_link_host_is_checked_strictly` and the web's "strict LinkedIn link" tests |
| CSV exports cannot run formulas | Cells starting with `=`, `+`, `-`, `@`, tab or return get a leading `'`; every cell quoted | **Tested**: `test_csv_exports_neutralise_formulas_and_are_admin_only`, quiz export tests |
| Database errors never reach the caller | Rule violations map to fixed messages (`DATABASE_RULES`); data and constraint errors become a generic 422 | **Tested**: `test_database_refusals_become_a_plain_422`, `test_nul_character_is_refused_in_every_body_and_address` |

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
| Requests from other sites are refused, including reads | The gateway refuses any request whose `Sec-Fetch-Site` is not `same-origin` or `none`, so a link on another site cannot trigger an export or a logged lesson open | **Tested**: `tests/unit/gateway.test.ts`, `security.test.ts` |
| Gateway passes on a redirect only to file storage | A `Location` from the API is forwarded only when it points at a configured storage origin (`STORAGE_ORIGINS`) | **Tested**: `gateway.test.ts` "redirects from the API" |
| Request size capped before the body is read | `Content-Length` checked first, then a counting reader | **Tested**: `gateway.test.ts` "request size" |
| Client address cannot be forged | `TRUSTED_IP_HEADER` names the header the host sets; for `X-Forwarded-For` the entry is counted from the right (`TRUSTED_PROXY_HOPS`) | **Tested**: `security.test.ts` "client address". Must be set for the chosen host before launch |
| Signing out leaves nothing behind in the tab | Query cache cleared, upload notes removed, full page load to the login page | **Tested**: `session-cleanup.test.tsx` |
| Email links cannot silently switch accounts | An already signed-in browser that opens a confirmation link is asked first (`/auth/switch`); a link from another site cannot sign anyone out | **Tested**: `auth-routes.test.ts` |
| Bulk input cannot stall the API | Quiz paste parser runs in linear time, off the event loop, with a line-length cap | **Tested**: `test_paste_patterns_run_in_linear_time`, `test_parsing_a_paste_does_not_hold_up_other_requests` |

### 6. Content protection

| Control | Where | Status |
| --- | --- | --- |
| Signed media URLs tied to user and session, short expiry | Decision 27 | **Tested** (see section 4) |
| Watermark with the student's name and phone on pages | `components/shell/watermark.tsx`, on every student page | **Tested** (content and escaping). **Verified** in a browser |
| Watermark over video | `features/learn/media-player.tsx`: a moving name-and-phone overlay inside the player, kept in fullscreen because the wrapper, not the video, goes fullscreen | **Tested** in unit tests. Browser check pending in the QA pass |
| The video element cannot be reached with the mouse | No native controls; the video takes no pointer input and sits under a transparent layer, so the browser's "Save video as" menu (including Firefox's Shift+right-click) has nothing to act on. No fullscreen button on iPhone, where only bare-video fullscreen exists | **Tested** in unit tests (jsdom). **Not verified** on real Firefox or iPhone |
| Media links are bound to their purpose | A lesson link cannot open a submission file or the reverse | **Tested**: `test_media_token_is_bound_to_its_purpose` |
| Students cannot rename themselves | Name and phone on the watermark and leaderboard are set by the academy only; refused by the API and by a database trigger | **Tested**: `test_student_cannot_change_the_name_on_the_leaderboard` |
| Device limit (2 devices, one at a time) | `app.register_device()`, `DeviceDep` | **Tested**: `test_student_is_limited_to_two_devices_and_one_at_a_time` |
| Every lesson and file access logged | `app.log_access()` | **Tested**: `test_every_lesson_and_file_open_is_logged` |
| Unusual patterns flagged | More than 25 different lessons in 10 minutes raises a flag; hitting the device limit raises a flag | **Tested**: `test_opening_many_lessons_quickly_raises_a_flag`. There is no screen that lists flags yet; the dashboard shows the count |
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
| Dependency audit in CI | `pip-audit`, `pnpm audit` | Runs in CI on every push; no known vulnerabilities in either as of 23 Dec 2026 |
| Automatic update alerts | `.github/dependabot.yml` | Active on GitHub |

### 8. Counselling, question bank and AI practice (Phase 3)

| Control | Where | Status |
| --- | --- | --- |
| Double booking is impossible | Exclusion constraints on `app.bookings` for the trainer and for the student, inside the booking transaction, plus a locked check that a staff member is not trainer in one session and student in another at the same time; an `Idempotency-Key` stops one student's double tap | **Tested**: `test_many_students_asking_for_one_slot_make_exactly_one_booking`, `test_one_student_tapping_many_times_gets_one_booking`, `test_a_student_cannot_be_in_two_sessions_at_once` |
| Booking limits and cut-offs decided by the database | `app.book_slot`, `cancel_booking`, `reschedule_booking` read `app.settings`; nothing is decided in the browser | **Tested**: `test_every_limit_answers_with_its_own_code`, `test_a_move_that_fails_leaves_the_old_session_booked` |
| The meeting link reaches only the student who booked, only while booked | Returned by the database function for a `booked` session until one hour after it ends; never in slot lists | **Tested**: `test_the_meeting_link_and_the_booking_belong_to_the_student_who_booked`, `test_the_link_disappears_an_hour_after_the_session` |
| Booking cannot be used to flood a trainer or the mail quota | At most `counselling_max_bookings_per_day` (6) bookings or moves per student in 24 hours, cancelled ones included; booking changes are rate limited per person | **Tested**: `test_booking_and_cancelling_over_and_over_is_stopped_for_the_day`, `test_booking_changes_are_limited_to_a_few_a_minute_per_person` |
| Blocking a student releases their sessions | A trigger cancels the blocked student's coming sessions and tells the trainer; the meeting link is returned only while the student may still use counselling, from their current device | **Tested**: `test_blocking_a_student_frees_their_slot_and_tells_the_trainer`, `test_the_link_is_withheld_once_counselling_is_no_longer_open_to_the_student` |
| A meeting link cannot hide its real host | One rule in the API, the database constraint and the calendar file: https, a plain dotted ASCII host, no `user@`, no backslashes or control characters | **Tested**: `test_the_database_and_the_calendar_file_agree_on_what_a_plain_link_is` |
| The question bank, company guides and bookings are bound to the student's current device | `DeviceDep` on those routes | **Tested**: `test_the_guides_and_the_bank_are_only_for_the_students_current_device`, `test_sessions_and_their_link_are_only_for_the_students_current_device` |
| Trainers see only their own sessions, with names only | `/staff/counselling/*`; email and phone only in the admin view | **Tested**: `test_a_trainer_manages_only_the_sessions_booked_with_them`, `test_a_trainer_cannot_see_or_change_another_trainers_setup` |
| Calendar files and emails cannot be injected into | `app/core/ics.py` escapes all text, strips control characters and accepts only plain https links; email headers with line breaks are refused; HTML bodies escape every value; subjects carry no user text | **Tested**: `test_hostile_text_cannot_add_lines_or_components`, `test_only_a_plain_https_link_is_written`, `test_a_cancelled_event_never_carries_the_link_even_if_given_one` |
| Calendar files never expose the other person's address | Emailed files carry the academy's address and the recipient's own; the downloaded file carries none | Reviewed; see `tests/test_ics.py` |
| Email is sent from an outbox, at least once, never from the request | Claim, send with no transaction open, mark; stuck claims are re-offered after 10 minutes, five tries at most; stored errors hold a class name or status only | **Tested**: `test_the_worker_key_and_a_crash_in_the_middle` |
| The background sender has no user and no service role | It presents a key whose hash is in `app.service_keys`, which the API role cannot read | **Tested** in `tests/sql/test_phase3_database.py` |
| Unapproved questions and company guides are invisible to students | RLS shows students approved rows only, and a question of an unapproved company is hidden; every list, count, filter and error treats a draft as missing | **Tested**: `test_after_the_real_import_students_see_nothing_until_a_trainer_approves`, `test_unapproved_rows_leave_every_list_count_and_filter` |
| Everything imported is a draft; status changes only through review | A trigger forces `draft` on insert and refuses status edits outside `app.review_*` | **Tested**: `test_the_six_real_files_import_as_drafts_with_nothing_skipped`, `test_trainer_edits_a_question_but_cannot_touch_its_status`, `test_reimport_never_overwrites_an_edit_or_resurrects_a_rejection` |
| Model answers are not in lists | Answer, working and the correct option come only from the reveal call, which is recorded | **Tested** in `tests/test_companies.py` (raw response text is searched) |
| Questions are never called official | The API returns one fixed label, "Reported by candidates and preparation sites — not official"; there is no "official" field | **Tested** |
| Import and delete are admin only; sources must be https | `/admin/question-bank/*` | **Tested**: `test_import_is_admin_only_and_checks_what_it_is_given`, `test_trainers_review_and_edit_but_reach_no_admin_route` |
| The student's identity is not sent to an AI provider, and personal details they type are removed where they can be recognised | The request holds fixed instructions, the chosen role/company/topic and the conversation. No name, phone, email, user id, session id or IP is added by the API. Emails, links, long numbers (typed, spoken, or split by commas, line breaks and joining words), ids and the caller's own name, email and phone are removed before sending and before storing. A typed role or company that contains a name, a number or an instruction is refused, not repaired. **Limits:** see known gap 21 | **Tested**: `test_nothing_personal_is_sent_even_when_the_student_types_it`, `test_the_http_request_to_the_provider_carries_no_identity` |
| Student text can affect only the student's own practice session | The model has no tools, no data and no retrieval. Student answers, and the role and company they chose, are user content inside delimiters (`<candidate_answer>`, `<practice_setup>`). The reply must match a JSON schema and is rebuilt field by field as bounded plain text; anything containing the instructions' canary is thrown away; speech figures are computed by the server, never taken from the model | **Tested**: `test_injection_attempts_are_only_ever_delimited_candidate_text`, `test_a_tricked_question_is_thrown_away`, `test_markup_and_extra_fields_in_a_question_are_stripped`, `test_feedback_is_rebuilt_field_by_field_as_plain_bounded_text`, `test_extempore_feedback_cannot_overrule_the_server` |
| AI output is shown as plain text | The API strips tags, links and control characters; the web renders text nodes only | API **tested**; web tests listed with the screens |
| Daily limit per student and academy-wide daily budget in the database | `app.start_ai_session` claims the use. Every provider request is first claimed in the database: per provider and model for the whole academy (`app.claim_ai_provider_request`), and per session and per person for wasted calls (`app.claim_ai_model_call`: 8 a session, 16 a day). A use is refunded only when no provider accepted a request. Per-minute windows are in memory, per process | **Tested**: `test_daily_limit_stops_before_the_provider_is_called`, `test_academy_wide_budget_says_busy_without_calling_the_provider`, `test_provider_busy_at_start_refunds_the_daily_use` |
| No key means "Coming soon" | The feature is `coming_soon` by default; with the switch on but no key, `/me` still reports it as coming soon and every route answers 503 `ai_not_configured` | **Tested**: `test_coming_soon_by_default_every_route_refuses`, `test_feature_on_without_a_provider_is_not_configured` |
| Provider keys and error text never leave the API | Keys go in headers, never in addresses; provider error bodies are not returned or logged | **Tested**: `test_provider_errors_never_reach_the_client_or_the_logs` |
| The demo provider cannot run in production | `AI_PROVIDER=fake` stops the API from starting when `ENVIRONMENT=production` | Checked in `Settings._check` and the registry |
| Admin settings are bounded | `app.set_setting` enforces each key's range; changes are audited with old and new values | **Tested** in `tests/test_settings.py` |

| A slow AI provider cannot stall the API | At most `AI_MAX_CONCURRENT` (3) model calls at once, the rest answered "busy" at once; one call is cut off at `AI_TOTAL_TIMEOUT_SECONDS` (12); a request that cannot get a database connection in 5 seconds is told to retry | **Tested**: `test_too_many_ai_requests_at_once_are_turned_away_and_other_routes_answer`, `test_a_request_that_cannot_get_a_database_connection_is_told_to_retry` |
| Operator scripts cannot write to the live project by accident | `scripts/migrate.py` `target()` prints host and project, refuses any remote database while `PRODUCTION_SUPABASE_REF` is unset, and live writes, remote restores and old-data runs need `--confirm-target <ref>` | **Tested**: `tests/test_operator_safety.py` (52 cases, no connections) |
| Backups are encrypted and tamper-evident | gzip, then AES-256-GCM in chunks with a per-file key; a changed, cut-off or reordered file is refused; retention deletes nothing when it sees anything unexpected and always keeps the newest three | **Tested**: `tests/test_backup_restore.py` |
| Backup secrets reach one workflow step only | `.github/workflows/backup.yml`: secrets on the backup step, actions pinned to commits, no cache, a GitHub Environment `backups` | **Tested** by reading the file: `test_the_workflow_gives_secrets_to_one_step_only`. Never run on GitHub in this form |
| Error reports carry nothing personal | Sentry is off until `SENTRY_DSN` is set; each report is rebuilt from an allow-list (error type, redacted message, stack without variables, user id, request id, route template) | **Tested**: `tests/test_error_tracking.py` |
| Request logs hold no query strings, bodies or raw addresses | One JSON line per request; the client address is stored as a keyed hash | **Tested**: `tests/test_request_logs.py` |

An independent review of Phase 3 found no Critical or High issues, 8 Medium and 12 Low. All Medium findings are fixed with tests. It showed that three statements in an earlier version of this section were wrong (personal details could reach the AI provider through the typed role and company; one student could use up the academy's AI allowance; held connections could exhaust the pool); the rows above describe the code after the fixes. Still open from that review: trainers receive the code of admin-only buttons on two screens (the API refuses the actions), and an expired enrolment hides the meeting link but does not free the slot.

Student AI sessions are not written to the audit log: the database lets students write only sign-in and profile entries there. The session rows are the record.

### 9. The student dashboard and the request speed changes (24 Dec 2026)

`GET /api/v1/me/dashboard` returns the signed-in user's own progress. The speed work is described in [PERFORMANCE_API.md](PERFORMANCE_API.md); the rows below are what it must not have changed.

| Control | Where | Status |
| --- | --- | --- |
| The dashboard answers only about the caller | The route has no path, query or body parameter and refuses any query string (422). `app.my_dashboard()` takes no argument and reads only rows of `app.current_user_id()` | **Tested**: `test_there_is_no_way_to_ask_about_someone_else`, `test_another_students_activity_never_appears`, `test_the_function_answers_only_for_the_caller_of_the_transaction` |
| It carries no answer keys, no other person's details, no meeting link | Explicit response models; the function returns titles, counts, the caller's own scores and a trainer's display name. Every key in a full response is on an allow-list in the test | **Tested**: `test_the_response_holds_no_answer_keys_and_no_one_elses_details`, `test_upcoming_shows_my_next_session_without_its_link` |
| Course content follows enrolment and feature access | Courses, the next lesson and quiz titles appear only while `app.has_course_access` and `app.feature_allowed` say so. An ended, paused or cancelled enrolment shows none; the student's own counts and active days remain | **Tested**: `test_an_ended_or_paused_enrolment_shows_no_course_content`, `test_the_next_lesson_skips_what_is_done_and_what_is_not_published`, `test_no_rank_where_the_leaderboard_is_not_open_to_me` |
| A rank is shown only where the leaderboard already shows it | `app.can_see_quiz_results`; counted as `app.quiz_leaderboard` counts it (staff and blocked accounts are not ranked) | **Tested**: `test_recent_quizzes_are_my_last_five_with_my_rank` compares it with the leaderboard route |
| Blocked, signed-out and unfinished accounts are refused; students are bound to their current device | The shared sign-in check, then `DeviceDep`: the stricter of the two sibling rules, because the dashboard shows quiz results and sessions, which are device-bound elsewhere (`/me` and the course list are not) | **Tested**: `test_blocked_signed_out_and_unfinished_accounts_are_refused`, `test_a_student_is_answered_only_on_their_current_device` |
| The dashboard function is for the API role only and changes nothing | `SECURITY DEFINER` with an empty search path, `STABLE`, execute granted to `wingz_api` only, like `app.course_progress` | **Tested**: `test_the_function_is_for_the_api_role_only_and_changes_nothing` |
| The caller, their features and their device are read in one statement, on every request | `app.request_context` (replaces three statements). It answers only for the caller the transaction is bound to; the feature and device answers come from `app.feature_allowed` and `app.device_is_current` themselves. A feature the route did not declare is asked of the database when it is checked | **Tested**: `test_the_folded_feature_answer_is_the_databases_answer`, `test_the_folded_device_answer_is_the_databases_answer`, `test_request_context_answers_only_for_the_bound_caller`, `test_a_feature_the_route_did_not_declare_is_still_asked_of_the_database`; the existing blocking, sign-out, feature and device tests run unchanged |
| A verified token is remembered, and nothing else is | `TokenVerifier` keeps the SHA-256 of a token that passed, until it expires, at most 5,000. Expiry is checked on every request. Role, status and whether the session exists are still read from the database on every request, so signing out and blocking take effect on the next one. A token that failed is never kept | **Tested**: `test_a_token_is_verified_once_and_the_account_is_still_checked_every_time`, `test_a_remembered_token_still_expires_and_bad_tokens_are_never_remembered`, `test_the_memory_of_tokens_is_bounded` |
| A connection returns to the pool clean | The reset asyncpg sends after each request now travels with the COMMIT or ROLLBACK. It is skipped only when that message succeeded and nothing ran afterwards | **Tested**: `test_a_commit_carries_the_reset_and_nothing_survives_it`, `test_a_rollback_carries_the_reset_too`, `test_a_savepoint_does_not_reset_and_the_outer_commit_does`, `test_any_other_path_gets_the_pools_ordinary_reset`, `test_the_callers_identity_never_reaches_the_next_request` |
| The timing header and log fields hold numbers only | `Server-Timing` (durations and a round-trip count) on every response; the same numbers in the request log. No route, id, SQL or address | **Tested**: `test_every_response_says_where_the_time_went_and_nothing_else`, `tests/test_request_logs.py` |

Considered and not done, because each would have traded a control for speed: writing the caller's ids into SQL text so BEGIN could share a message with the first statement; remembering the caller's role, status or session between requests; binding the caller to the database session instead of the transaction; dropping the pool's reset.

The `Server-Timing` header lets whoever can read the API's response headers see how long the database and the sign-in check took. Total time was always visible to them. Whether the web gateway passes the header on to browsers is the gateway's choice.

### 10. Notice board, practice sets, corners, movies and Fun Fact (client features, phase 1)

Reviewed as an attacker would on 27 Dec 2026, after the build: 0 Critical, 0 High, 1 Medium, 9 Low. The Medium (full names on the academy-wide Fun Fact table) and four of the Low findings are fixed in migration `20261229000608` with tests; the rest are listed under Known gaps.

The rules these features were built to are in [CLIENT_FEATURES_RULES.md](CLIENT_FEATURES_RULES.md). Tests named below are in `apps/api/tests/`.

| Control | Where | Status |
| --- | --- | --- |
| Answers to a practice set never reach a student before they submit | Keys and explanations are in `app.practice_answer_keys`, which has no student policy. `start_practice` returns prompts and options only; parajumble sentences are stored already shuffled, so the stored order tells nothing. The review is returned by `submit_practice`, only for the caller's own attempt, and only while the set is still open to them (an attempt already submitted returns its stored result) | Done. `test_practice.py`, `sql/test_client_features_database.py` |
| The database scores, and the clock is the server's | `submit_practice` locks the attempt, scores once (a second submit returns the first result and ignores what is sent), counts nothing after the deadline plus a 30 second grace, and ignores answers of the wrong shape. The browser's countdown is display only | Done |
| A practice set opens only where it is published to the student | `app.can_open_practice_set`: a CAT set needs the CAT corner; a general set needs a published board whose week has begun and the notice board feature. Otherwise 404, the same as a set that does not exist | Done. `test_practice.py`, `test_notice_board.py`, `test_cat_corner.py` |
| A board is all or nothing | `save_notice_board` and `publish_notice_board` run in one transaction and refuse a board with a draft part or the wrong counts (`WZ811`). Students get a board only when it is published and its week has started; future weeks and drafts are not visible | Done |
| Trainer notes on a GD topic stay with staff | They are in `app.gd_topic_notes`, a separate table with a staff-only policy; no student query joins it. A student's policy on the topics themselves covers only topics on a live board | Done |
| The word bank is not readable by students | `app.words` has no student policy. Students see words only through a published board or a dealt round | Done |
| A Fun Fact round cannot be read ahead or replayed | The round's answers are in `app.game_round_items`: no policy and no grant, so the API role cannot select it at all. Two calls: `start_fun_fact_round` deals 10 questions; `submit_fun_fact_round` scores once (a second submit returns the stored result; `WZ824` for a round that was abandoned) | Done. `test_fun_fact.py` |
| Points cannot be farmed | One open round at a time under an advisory lock per user; a daily cap from settings (default 30, `WZ823`); only the first five rounds started on an India day earn points, and an abandoned round uses a slot. Totals are worked out on read from the rounds; nothing is stored | Done |
| The weekly top ten shows less than the quiz leaderboard | It is academy-wide, not per course, so it shows a first name and an initial (`app.short_name`), students only (staff are left out), capped at ten rows plus the caller's own | Done |
| The MBA corner is closed until an admin opens it | Seeded as "Coming soon"; meant to be switched to "specific courses". Every MBA read and the PDF link check `feature_allowed('mba_corner')` in the database | Done. `test_mba_corner.py` |
| MBA PDFs use the existing upload register and signed links | A new purpose `mba_document` (PDF only, 20 MB, staff only, stored under `mba/`). The file columns can be written only by `attach_mba_upload` / `remove_mba_document`; a replaced, removed or deleted file is queued for deletion from storage. Students get a short-lived link bound to their user and session with its own token purpose (`mba`), minted only for a published item | Done |
| Links are plain https, checked twice | `app/core/content.py` and the column check `app.external_url_is_safe` (no credentials, no other scheme, 500 characters). The web shows them with the shared external-link component, in a new tab | Done |
| Text is text | Every field is stored and rendered as plain text. No HTML, no markdown, no `dangerouslySetInnerHTML` in the new screens | Done |
| Staff writes are recorded; only admins delete | Every create, update, publish, reorder, paste and delete writes an audit row. Delete policies are admin only at the database; movies are admin only throughout | Done |
| Writes are rate limited and devices are bound | Start and submit routes use the sensitive limiter and the device check, like quizzes | Done |

### 11. AI foundation, Writing and GD brainstorming (client features, phase 2)

Reviewed as an attacker would on 28 Dec 2026, after the build: 0 Critical, 0 High, 2 Medium, both fixed before the phase closed (a prompt picture reached the browser as a storage address that outlived the PPDT viewing time; a double tap on "Send to the bot" could spend two AI calls). Tests named below are in `apps/api/tests/`.

| Control | Where | Status |
| --- | --- | --- |
| Nothing that identifies a student is sent to a provider | The existing redaction runs on every text before a generation call and before an embedding call: the student's own name, email addresses, phone numbers, links and long numbers are replaced (other names and street addresses are not recognised, gap 21). No user id, name or course is sent. Only staff-written text is indexed; student writing is never embedded or stored in `ai_chunks` | Done. `test_writing.py`, `test_gd.py`, `test_ai_foundation.py` |
| Student text and academy notes are data, never instructions | They go inside marked blocks; a closing tag typed by a student is neutralised; the system text says to ignore instructions inside them. The reply must match a schema and is checked field by field; one retry, then "try again later" | Done |
| Reviewer notes, model answers and trainer notes do not reach students | Separate tables with staff-only policies. A reply that repeats a run of words from the private notes is rejected. A model answer is returned only after the student has submitted | Done. `test_students_see_published_prompts_and_never_the_notes_or_an_unsubmitted_model_answer` |
| The model never sees a picture | Only the reviewer's description of it is sent | Done |
| A GD claim the notes do not support is flagged, never corrected | The reply has no field for a corrected fact; "check this" entries must quote the student's own words | Done. `test_gd.py` |
| Attempts, reviews and GD notes belong to their owner | `writing_attempts`, `writing_reviews`, `gd_sessions`, `gd_turns`: select for the owner only, no staff policy, writes only through database functions. Staff get counts and averages from definer functions | Done. `sql/test_writing_database.py`, attack tests in `test_writing.py` and `test_gd.py` |
| One attempt, one revision, one review | Unique indexes and locked functions (`WZ911` to `WZ919`). The review is stored once and returned on a repeat | Done |
| The PPDT clock is the server's | The picture link is released once per attempt; viewing, notes and story deadlines are fixed from that moment (5 seconds after release, 10 seconds of grace). After the deadline the last autosave is the answer. The browser's countdown is display only | Done |
| A prompt picture cannot be kept or opened by address | Staff upload through the two-step signed upload; the type is decided from the bytes (JPEG, PNG or WebP, 1 MB, no SVG or GIF). Students get a short link bound to user and session; the API checks the database again and sends the bytes itself with `no-store` and `nosniff`. No storage address reaches the browser, and the Content Security Policy is unchanged | Done |
| AI spend is capped where it cannot race | `claim_ai_call` counts per student and academy-wide for each feature under a lock; a provider failure before a result gives the use back. GD: sessions a week and three turns a session in the database | Done |
| A double tap does not spend twice | `POST /gd/sessions` and `…/turns` require an `Idempotency-Key`; the same key returns the first result with no second AI call. Writing review returns the stored review | Done |
| The call log holds no text | `ai_call_log`: feature, model, latency, token estimates, chunk ids and scores, outcome. Failed index jobs store a reason code only | Done. `test_ai_foundation.py`, `test_ai_health.py` |
| The indexing worker has no user and no service role | It presents `INDEXER_WORKER_KEY`, whose hash is in `app.service_keys` under the name `indexer`; its functions refuse any other caller | Done. `test_the_queue_is_for_the_worker_with_its_key_or_an_admin` |
| Tests never call a provider | The test set-up replaces the chain and the embedder with stand-ins; production refuses to start with a stand-in selected | Done |

### 12. Internships and jobs (client features, phase 3)

Reviewed on 28 Dec 2026 by a reviewer who did not write the code, read-only, against this document: 0 Critical, 0 High, 2 Medium, 5 Low. Both Medium findings and all five Low findings were fixed with regression tests before the phase closed:

- **Medium: a reply that failed its checks did not count towards the daily limit.** A student could paste text with nothing in it, ask for a draft again and again, and each time spend two provider requests from the academy's shared budget while their own count stayed at zero. A reply the provider did send now counts for the draft and the explanation, whether or not it could be used. `test_profile_drafts_are_limited_per_day_and_only_an_unanswered_call_is_free`.
- **Medium: the limit of 8 resume readings a day could be reset.** It counted rows that the same request, or deleting the profile, had just removed. A replaced or removed reading is now emptied and kept for the day (migration 803). `test_resume_readings_are_limited_per_day_whatever_is_replaced_or_deleted`.
- Low, fixed: a DOCX could hide a document type declaration from a byte search by using UTF-16 (the XML parser now refuses it); the resume reader inherited the API's environment (it now gets none, and an empty directory); an explanation could carry a phone number a listing asked the model to pass on (numbers are removed); the evaluation scripts trusted the `ENVIRONMENT` label to stay off the live project (they now use the same project check as `scripts.migrate`); the wording about redaction said more than the code does (corrected here and in the code).

Tests named below are in `apps/api/tests/`.

| Control | Where | Status |
| --- | --- | --- |
| The API calls only hosts on a fixed list | `app/core/outbound.py`: the job sources and the AI providers. https only, no port, no user in the address, no redirects, no proxy from the environment. The Himalayas adapter builds every address from its own constant and from an id matched against `[a-z0-9-]`. No address from a listing or a student is ever fetched; apply and listing links are stored and shown, never opened by the server | Done. `test_a_call_to_any_other_host_is_refused_before_it_is_sent`, `test_every_outbound_host_is_on_the_list` |
| Nothing is scraped | Listings come from one official API and from staff. LinkedIn and Indeed are two plain links built in the browser from the student's own target role and place | Done |
| Source data is untrusted | HTML is converted to plain text on the server and never stored or rendered. Every record is checked twice: by the adapter and by the database function, which rejects a row with a link that is not https, an unknown type or level, or text out of bounds. Timeouts, retries with a wait, `Retry-After` obeyed, a response size cap, a page budget | Done. `test_source_html_becomes_plain_text_and_nothing_else`, `test_a_malformed_job_is_rejected`, `test_the_database_rejects_what_is_malformed` |
| A listing cannot instruct the model | Listing text goes inside a marked block with angle brackets replaced; the reply is schema-checked, plain text, with links, emails and numbers removed, and refused if it repeats the system text | Done. `test_instructions_hidden_in_a_listing_change_nothing`, `test_the_explanation_is_grounded_cached_and_limited` |
| A resume file is never run or rendered | Type decided from the bytes by the existing upload rules (PDF or DOCX, 5 MB). Text is read in a child process with no environment, an empty directory, 10 pages, 30 seconds, a CPU and memory cap on Linux and 30,000 characters. DOCX is read with the standard library and a parser that refuses document types and entities | Done. `test_resume_text.py` |
| Only the profile summary is embedded | The vector is made from the profile fields. The resume text is held only until the draft exists, is not readable through the API role (no column grant), and is cleared after a day if nobody comes back | Done. `test_pasted_resume_text_becomes_a_draft_without_sending_identity`, `test_an_uploaded_resume_is_read_in_the_background` |
| Identity is removed before a provider call | The existing redaction: email addresses, phone numbers, links, long numbers and the student's own name. No user id is sent. Other names and a street address are not recognised (gap 21) | Done, with that limit |
| Profile, vector, matches and explanations are the owner's alone | `career_profiles`, `career_extractions`, `job_matches`, `job_explanations`: select for the owner, no staff policy, writes through functions that take no user id. The profile's chunk has visibility `owner`. Staff see two counts | Done. `test_the_database_keeps_profiles_private_and_listings_behind_the_feature`, `test_the_worker_alone_reads_files_and_cannot_see_a_profile` |
| Students reach listings only through the feature | No student policy on `app.jobs`; `my_opportunities` and `my_opportunity` check `feature_allowed('opportunities')` and that the listing is live on every read. A closed, hidden, expired or duplicate listing is gone at once | Done. `test_a_listing_is_live_only_while_every_condition_holds` |
| Matching cannot be made to spend | It is a database function and calls no model. Explanations and drafts go through `claim_ai_call`; a reply that fails its checks still counts; an explanation is stored once per listing and profile version | Done |
| Deleting is complete and always possible | `DELETE /opportunities/profile` needs only a signed-in, unblocked account. It removes the profile, its vector, matches, explanations and resume text | Done. `test_deleting_the_profile_removes_everything_made_from_the_resume` |
| The platform never applies and never shares a resume | Apply is a link in a new tab with `noopener noreferrer`; the https link is validated on the server and again in the browser and used unchanged. An academy opening may use a checked `mailto:` | Done |
| Staff and admin rights | Trainers write academy openings only (row-level security and column grants hold them to `source = 'academy'`). Hiding, syncing, switching a source and deleting are admin-only in the route and in the database. Every write is in the audit log | Done. `test_who_may_do_what_with_openings`, `test_the_admin_routes_are_for_admins` |
| The sync and the reader have no user and no service role | They present `JOBS_WORKER_KEY`, whose hash is in `app.service_keys` under the name `jobs`; their functions refuse any other caller except an admin | Done. `test_only_the_worker_or_an_admin_can_sync` |
| No invented listing reaches the app | Nothing is seeded; `seed_demo lint` refuses a demo file with a listing; the evaluation and load fixtures run in transactions that are rolled back or in a throwaway database | Done. `test_seed_demo.py` |

**Every route and table of the three phases was checked again** (28 Dec 2026): 103 routes. Every `/admin/*` route requires the admin role and every `/staff/*` route the staff role. Every other route requires a signed-in user and its feature, except four that are gated another way on purpose: deleting one's career profile (above), starting and submitting a practice set (the set's own section is checked), and the prompt picture (a signed link plus a database check). `test_every_route_except_health_requires_authentication` and `test_every_table_has_row_level_security` cover the rest mechanically.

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
| Student reads a practice key, a trainer note or the word bank through the API's database role | `sql/test_client_features_database.py::test_a_student_reads_no_key_no_note_and_no_bank_word` | 0 rows; the round key and points view are permission denied |
| Student writes content or edits a score with raw SQL as the API role | `sql/test_client_features_database.py::test_a_student_cannot_write_content_or_touch_scores` | Permission denied / 0 rows |
| Signed out, wrong role, feature off, not enrolled, blocked, another student's attempt or round | The "attacks" tests in `test_practice.py`, `test_notice_board.py`, `test_cat_corner.py`, `test_movies.py`, `test_mba_corner.py`, `test_fun_fact.py` | 401 / 403 / 404 |
| Trainer deletes content or manages movies | `test_only_admins_delete_staff_content`, `test_movies.py` | Refused |
| Blocked student with a still-valid session | `test_blocking_ends_access_on_the_next_request` | 403 |
| Forged or unsigned token | `test_unsigned_token_is_rejected`, `test_bad_tokens_are_rejected` | 401 |
| Self-promotion to admin | `test_student_cannot_promote_themselves`, `test_user_cannot_change_their_own_role_through_profile_update` | Refused |
| SQL injection strings | `test_sql_injection_attempts_are_inert` | Treated as text |
| Reading quiz questions without starting the clock | `test_questions_cannot_be_read_without_starting_an_attempt`; `test_questions_are_hidden_until_the_student_has_started_the_quiz` (database) | No route; 0 rows |
| Second attempt, late answers, client-set time or score | `tests/test_quiz_student.py` (one attempt under a race, refused after the deadline, extra fields rejected) | Refused |
| Learning the right answers before the quiz closes | `test_early_finisher_cannot_learn_which_answers_were_right` | No right/wrong marks or key until the quiz ends |
| Another student's upload, attempt, submission, payment or device | Owner checks in `test_uploads.py`, `test_quiz_student.py`, `test_reviews.py`, `test_fees.py`, `test_devices.py` | 404 / 403 |
| A file that lies about its type | `test_fake_word_documents_are_refused_and_deleted`, HTML-as-PDF and EXE-as-video cases in `test_uploads.py` | 422, object deleted |
| Trainer reaching admin data | `test_trainer_reviews_but_touches_nothing_else`, `test_people_admin_routes_reject_users_students_and_trainers`, `test_trainer_results_carry_no_email_or_phone` | 403 / fields withheld |
| Editing or deleting a payment | `test_payments_cannot_be_edited_or_deleted_by_any_route` | No route; database right revoked |
| Double-recorded payment | `test_same_idempotency_key_never_records_a_second_payment` | One row |
| Removing the last admin, or yourself | `test_the_last_active_admin_cannot_be_removed`, `test_admin_cannot_demote_or_remove_themself` | 409 |
| Removed admin keeps student access | `test_removed_admin_becomes_a_plain_user_at_once_and_is_not_a_student` | Becomes a general user on the next request |
| Forging audit entries | `test_audit_log_accepts_only_the_entries_a_caller_may_write`, `test_audit_log_cannot_be_written_or_altered_through_the_api` | Refused |
| Beating the "3 waiting submissions" limit with parallel requests | `test_pending_limit_holds_under_concurrent_submissions` | Exactly 3 accepted |
| Asking the dashboard about another student (`?user_id=`, a path id, a body, a header) | `test_there_is_no_way_to_ask_about_someone_else` | 422 / 404 / 405 / ignored |
| Reusing a token after sign-out or a block, once the API has already verified it | `test_a_token_is_verified_once_and_the_account_is_still_checked_every_time` | 401 / 403 |
| Leaving a setting on a pooled connection for the next caller | `test_a_commit_carries_the_reset_and_nothing_survives_it`, `test_the_callers_identity_never_reaches_the_next_request` | Cleared |
| Making the API fetch an address of the attacker's choosing | `test_a_call_to_any_other_host_is_refused_before_it_is_sent` | Refused before it is sent |
| Reading another student's career profile, matches or explanation | `test_feature_enrolment_account_state_and_ownership_are_enforced`, `test_the_database_keeps_profiles_private_and_listings_behind_the_feature` | Nothing returned / 404 |
| Opportunities signed out, with the feature off, not enrolled, or blocked | `test_feature_enrolment_account_state_and_ownership_are_enforced` | 401 / 403 |
| Draining the AI budget with text written to fail | `test_profile_drafts_are_limited_per_day_and_only_an_unanswered_call_is_free` | 429 after the daily limit |
| Resetting the daily resume-reading limit by replacing or deleting | `test_resume_readings_are_limited_per_day_whatever_is_replaced_or_deleted` | 429 |
| Instructions hidden in a job listing | `test_instructions_hidden_in_a_listing_change_nothing` | Ignored or refused |
| An entity bomb in a DOCX, in any encoding | `test_a_declaration_is_refused_in_any_encoding` | Refused before parsing |
| A trainer hiding listings, syncing or switching a source | `test_the_admin_routes_are_for_admins` | 403 |

Totals at the time of writing: API 1126 tests, web 1106 unit tests, 9 end-to-end checks.

### The five risks of the old app

Section 8 of `OLD_APP_OVERVIEW.md` lists five risks. Each is closed and has a test that proves it:

| Old risk | Closed by | Proof |
| --- | --- | --- |
| Admin-only writes were not enforced by the server | `AdminDep` on every admin route, and row-level security behind it | `test_non_admins_are_rejected_by_every_admin_route`, `test_people_admin_routes_reject_users_students_and_trainers`, `test_student_cannot_write_enrollments_payments_or_content` |
| Blocked or expired students kept access | Status and enrolment are read from the database on every request | `test_blocking_ends_access_on_the_next_request`, `test_expired_or_paused_enrollment_gives_no_access`, `test_blocked_student_sees_nothing_at_the_database` |
| Quiz answers were readable in the browser | Keys live in a staff-only table; questions come only from a started attempt; scoring is in the database | `test_quiz_questions_never_include_the_answer`, `test_answer_keys_are_invisible_to_students_at_the_database`, `test_early_finisher_cannot_learn_which_answers_were_right` |
| Enrolment rules were enforced only in the browser | `ensure_course_access` and `app.has_course_access()` | `test_student_cannot_open_a_lesson_of_another_course`, `test_general_user_cannot_open_any_lesson`, media and progress tests for other-course students |
| Students could read each other's data | Row-level security scopes every table to its owner | `test_student_sees_only_their_own_rows`, `test_student_cannot_read_another_student`, `test_student_sees_only_their_own_fees_and_payments` |

### Independent review

After Phase 2 was built, two reviewers who did not write the code examined the API with the database, and the web app. Neither found a critical or high issue. The API review found 2 medium and 8 low issues; the web review 3 medium and 8 low. All were fixed, each with a regression test, except the items listed under "Known gaps".

An end-to-end script was also run against the development Supabase project with a local S3-compatible server (39 checks, all passing): an admin uploads a two-part video with a resume in the middle, an enrolled student plays it with seeking and resumes from a saved position, and a student of another course, a general user, a blocked student and a caller with no session are all refused; a file that lies about its type is rejected; after the lesson is deleted the bucket is empty.

In addition, these were run by hand against the development Supabase project. A new account whose sign-up metadata claimed `role: admin` came out as a plain `user`. With a real student's token: calling Supabase's own data API for our tables (nothing returned), opening `/admin` (not found), calling the admin API through the gateway (403), and using the session after logout (401).

## OWASP Top 10 (2021)

| Item | Result | Notes |
| --- | --- | --- |
| A01 Broken access control | **Addressed, tested** | Shared dependencies, RLS as second layer, route-walking tests |
| A02 Cryptographic failures | **Addressed** | TLS everywhere in production (HSTS); passwords handled only by Supabase Auth; media links signed with HMAC-SHA256; no secrets in code. Temporary passwords are shown once and never stored |
| A03 Injection | **Addressed, tested** | Bound parameters only; strict validation; no raw HTML; CSP |
| A04 Insecure design | **Addressed** | Threat model above; deny by default; server decides everything |
| A05 Security misconfiguration | **Mostly addressed** | Headers, docs off in production, generic errors, config validated at start-up. Depends on dashboard settings (email confirmation, token rotation) that code cannot enforce: listed under "Before going live" |
| A06 Vulnerable components | **Addressed** | Lockfiles, audits in CI, Dependabot |
| A07 Identification and authentication failures | **Mostly addressed** | Verified tokens, immediate revocation, rate limits, forced password change, 10-character minimum. CAPTCHA and leaked-password checks need switching on. No two-factor sign-in for admins yet |
| A08 Software and data integrity | **Addressed** | Locked dependencies; CI runs with read-only permissions; migrations are versioned and recorded |
| A09 Logging and monitoring failures | **Partly addressed** | Audit log, access log, denied-request logs and flags exist. Nobody is alerted yet: there is no notification when a flag is raised, and the review screen is Phase 2 |
| A10 Server-side request forgery | **Addressed** | The API fetches no address supplied by a user or by job data. Its only outbound calls of its own choosing (job sources, AI providers) go through an allow-list of hosts with no redirects (section 12). Lesson, apply and listing links are stored and shown, not fetched; they must be https |

## OWASP API Security Top 10 (2023)

| Item | Result | Notes |
| --- | --- | --- |
| API1 Broken object level authorization | **Addressed, tested** | Every object read is filtered by RLS on the caller's id |
| API2 Broken authentication | **Addressed, tested** | See section 2 |
| API3 Broken object property level authorization | **Addressed, tested** | Response models list fields explicitly (no answer keys, no storage keys); request models reject unknown fields; a trigger guards role and status columns |
| API4 Unrestricted resource consumption | **Addressed, tested** | Rate limits, 1 MB request limit, page size capped at 100, query timeouts. Limits are per instance |
| API5 Broken function level authorization | **Addressed, tested** | `AdminDep` on every admin route; test walks all routes |
| API6 Unrestricted access to sensitive business flows | **Partly addressed** | Sign-up is rate limited; CAPTCHA is ready but off. Device limit and access flags cover content scraping |
| API7 Server-side request forgery | **Addressed** | As A10 |
| API8 Security misconfiguration | **Mostly addressed** | As A05. CORS restricted; docs off in production |
| API9 Improper inventory management | **Addressed** | One versioned API (`/api/v1`); `openapi.json` is generated and checked in CI; the old Supabase edge function and direct table access are not part of the new system |
| API10 Unsafe consumption of APIs | **Addressed** | Upstream APIs are Supabase Auth, R2, the AI providers and the Himalayas jobs API, called with fixed hosts, timeouts and errors mapped to short reasons. What the jobs API returns is treated as untrusted: converted to plain text, validated twice, size-capped, and never rendered as HTML or followed as a link by the server (section 12) |

## Known gaps

In rough order of importance:

1. **Sign-up emails are not sent yet.** Sign-up, confirmation links and password reset work, but the project has no email sender for real addresses.
2. **CAPTCHA, Google sign-in and real email sending are not switched on.** They need accounts and keys (DECISIONS.md, "To switch on").
3. **Nothing has run against real Cloudflare R2.** Uploads, signed part sizes, forced content types and playback are tested against an in-memory store and a local S3-compatible server only. Before launch: confirm a part sent with the wrong size is refused, and add a bucket rule that aborts incomplete uploads after one day.
4. **The video player's protections are not verified on real Firefox or iPhone.** They are tested in a simulated browser only. Reader view and printing remove the page watermark from lesson text; that is inherent to an overlay.
5. **Nobody is notified of security flags.**
6. **No two-factor sign-in for admins.** Supabase Auth supports authenticator apps for free; recommended before go-live.
7. **Rate-limit counters are in memory**, per server instance, and reset on restart.
8. **Admin script files are public static files** (section 1 limitation).
9. **Rotate the development project's secret key and database password** before the project is used for anything beyond local development.
10. **Device binding covers lessons, files and quizzes**, not the course outline, leaderboard, fees or reviews.
11. **Calls to storage and to Supabase Auth happen before the database commit.** If the commit then fails, a deleted file or a changed password is not rolled back. The window is small and the next cleanup or admin action corrects it.
12. **The upload helper keeps a note in the browser's local storage** so an interrupted upload can continue: a hash and the upload id, no file name, removed after 24 hours and on sign-out. The id is not a credential.
13. **An admin's search text is sent to the API in the address of the request**, so the host's access logs must not record query strings.
14. **`TRUSTED_IP_HEADER` and `STORAGE_ORIGINS` must be set for the real host**, or rate limits can be dodged and media links will be refused.
15. **AI practice has never run against a real provider.** It is tested with a scripted provider and recorded-shape HTTP mocks. Four provider details could not be confirmed from documentation and are marked `UNCONFIRMED DETAIL` in `app/integrations/ai`. Test with a real Groq key before switching the feature on.
16. **Speech-to-text happens in the student's browser.** In Chrome the browser sends audio to Google's speech service; the screen says so and offers typing instead. No audio reaches WINGZHub.
17. **Name removal is deliberately broad.** Every part of a student's name of three or more letters is removed from what is sent and stored, so a student called "Happy" sees "[name]" for that word.
18. **A database connection is held while the model answers** (up to 12 seconds, at most 3 at a time). A review showed the earlier design could exhaust the pool; the limits above are the fix. The concurrency gate is per process.
19. **Email senders are tested with fakes only**; nothing has been sent through Resend or SMTP.
20. **Half of the question bank comes from preparation-site collections**, not first-hand candidate accounts. The label says so; a trainer decides what is approved.
21. **Redaction of what students type to the AI coach is best effort.** Not recognised: other people's names, addresses and dates of birth; the student's own name in another script, misspelt, or joined to a longer word; unusual spoken email endings; a 6 to 8 digit number written with commas like an amount. The screens tell students not to share personal details.
22. **A provider outage costs students their daily use.** A use is refunded only when no provider accepted a request; server errors and timeouts are not refunded, because refunding them reopens the allowance drain.
23. **Backups, restore, the old-data migration and the backup workflow have never run against real services** (R2, Supabase Auth tables, GitHub Actions in its current form, the real dump).
24. **The API's own start-up check against the live project** (`config.py`) is a plain text match and is off when `PRODUCTION_SUPABASE_REF` is unset; the operator scripts have the stronger check.

**Accepted from the review of the client features (all Low):**

- A trainer can replace or remove the PDF on an MBA item an admin made; the old file is then deleted from storage. Trainers manage this content by design, and each change is in the audit log with the trainer's name.
- Fun Fact rounds have no timer, and a round played after the day's five point rounds shows answers that could come up again. Points measure practice, not a test; they never mix with quiz rankings.
- The Fun Fact home screen checks each published word against each game on every load. This is fine for a bank of hundreds of words; index or cache it before the bank reaches several thousand.

**Accepted from the review of client features, phase 2 (all Low):**

- A free-plan provider may keep and review what it receives. Redaction is best effort (gap 21): a student who writes another person's name or their own address inside an essay sends it. The review screen and the admin guide say so.
- If the network fails after the one release of a PPDT picture, that attempt is spent. Releasing it again would let the picture be studied twice.
- Token counts in the call log are estimates from text length when a provider does not report them.
- Staff cannot read a student's writing. A complaint about a review has to be handled with the student showing their own screen.
- Gemini embeddings and Groq generation have never been called from this code with real keys; both are covered by stand-ins only.

**Accepted from the review of client features, phase 3 (all Low or informational):**

- **The Himalayas API has never been called from this code over the real network.** The adapter follows their published documentation as read on 28 Dec 2026 and is tested against scripted responses. Run one sync on staging and read the counts before relying on it. Their terms must be checked by the owner.
- **The similarity bands for High, Medium and Low have not been measured with a real embedding model.** Until `scripts.eval_jobs` is run with one and its three values are entered in Settings, strength rests mainly on shared skills.
- **`pypdf` parses a file a student controls.** It is pure Python and runs in a child process with no environment and hard limits, so a fault ends that process. The memory cap applies on Linux only; elsewhere the 30 second limit is the backstop.
- **A failed draft costs the student one of two daily uses** when the provider answered with something unusable. This is the price of the first Medium fix above; an admin can raise the limit in Settings. Writing and GD reviews keep their earlier rule (a failed review uses nothing), because their prompts are written by staff and a student cannot make every reply fail as cheaply; if abuse appears there, the same switch exists in `grounded.generate`.
- Redaction is best effort (gap 21): a resume under another spelling of the student's name, a parent's name or a street address reaches the provider. The draft screen says the text is sent to an AI service.
- In the database, `tidy_jobs` and `mark_job_duplicates` accept any staff member, and `jobs_admin_overview` returns sync history to a trainer who could call it. No route gives a trainer either; tidying only applies the closing rules.
- A sync that runs longer than ten minutes can overlap the next one. The unique key on (source, external id) makes that harmless.
- `POST /staff/opportunities/openings` takes no `Idempotency-Key`. A double tap makes two drafts; students see one, because duplicates are folded.
- A listing's text is the source's. A dishonest listing on a real jobs board would be shown as it is; admins can hide any listing, and it stays hidden through later syncs.

## Before going live

- Create the production Supabase project in Mumbai; apply migrations with `--production`; set a fresh `wingz_api` password.
- In the Supabase dashboard: confirm email verification is on; refresh token rotation on; enable leaked-password protection if available on the plan; add Turnstile; set the site URL and redirect URLs; turn off the unused data API if the dashboard allows it.
- Set `ENVIRONMENT=production`, real `WEB_ORIGINS`, and a strong `PROXY_SHARED_SECRET` and `MEDIA_SIGNING_KEY` in the API; the API refuses to start in production without them.
- Never set `DESIGN_PREVIEW` on the live web app.
- Make the first admin by hand: sign up, then `update app.profiles set role = 'admin' where email = '…';` using the migration user.
