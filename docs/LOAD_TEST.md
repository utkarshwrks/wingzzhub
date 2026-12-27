# Load test

A short load test of the API's read paths with the data of "a few thousand students", run on 23 December 2026. It answers three questions: how fast are the busiest screens, which SQL is slow, and which indexes are missing.

**The short answer.** No index is missing, and none was added. The time goes somewhere else: the row-level security policies call a helper function (`app.is_staff()`, `app.is_admin()`, `app.is_active()`) once for every row a query reads, and each call looks the caller up in `app.profiles`. Evaluating the helpers once per statement instead makes the same test run **seven times faster** (107 requests a second to 720; 95th percentile 597 ms to 65 ms; the admin dashboard from 2.4 s to 0.1 s) and passes the whole test suite. That change is to the policies, which are outside what this work was allowed to edit, so it is written up below and **not applied**.

## How to run it

```
cd apps/api
uv run python -m scripts.load_test                      # about two and a half minutes
uv run python -m scripts.load_test --explain 12         # also print the plans of the slowest statements
uv run python -m scripts.load_test --concurrency 1      # one caller at a time: time with no waiting
uv run python -m scripts.load_test --extra-sql change.sql   # try a change before writing its migration
uv run python -m scripts.load_test --without NAME       # leave out migrations whose file name contains NAME
uv run python -m scripts.load_test --out report.json    # keep the numbers
```

The script starts a throwaway Postgres on the machine (the `pgserver` package the tests use), applies every migration, fills the database, starts the API inside the same process and calls it with real signed tokens. It removes the database and the server when it ends. It does not read `.env` and it refuses any database host that is not this machine (`--admin-url` accepts only `localhost`, `127.0.0.1`, `::1` or a local socket).

The exit code is 1 if any call failed.

## What was measured, and on what

| | |
| --- | --- |
| Machine | Apple M5 laptop (Mac17,3), 10 cores, 16 GB, macOS 27.2.1. Other work was running on it at the same time (a development web server and API, and other test runs) |
| Postgres | **16.2**, local, default settings (`shared_buffers` 128 MB). **Production is Postgres 17 on Supabase.** Plans and timings can differ there |
| API | Python 3.12.13, one process, in the load test's own process (no network between caller and API), pool of 10 connections, no prepared-statement cache (as behind Supabase's transaction pooler) |
| Load | 20 calls in flight at once for 75 seconds after a 5 second warm-up; about 89% as students, 10% as admins and under 1% as a trainer, chosen at random with fixed weights and a fixed seed |
| SQL timing | The local server has neither `pg_stat_statements` nor `auto_explain`, so every statement is timed on the client side, around the call (this includes the local socket round trip, a few hundredths of a millisecond). Plans come from `EXPLAIN (ANALYZE, BUFFERS)` run as the API's database role and as the caller that sent the slowest call |

Rows in the database:

| Table | Rows | | Table | Rows |
| --- | ---: | --- | --- | ---: |
| profiles (3,000 students, 300 sign-ups, 6 trainers, 3 admins) | 3,309 | | payments | 12,307 |
| courses / modules / lessons / lesson files | 5 / 30 / 180 / 330 | | submissions | 2,000 |
| enrollments | 7,500 | | bookings (6 trainers, 120 days back, 14 ahead) | 5,127 |
| lesson progress | 19,621 | | questions, imported from `content/question-bank` and approved | 199 |
| lesson opens (access log) | 29,416 | | question progress | 5,175 |
| quizzes / questions | 45 / 450 | | AI sessions / turns | 3,000 / 18,310 |
| quiz attempts / answers | 55,548 / 553,668 | | audit log | 200,001 |
| devices | 3,000 | | email outbox | 10,000 |

The data is made with set-based SQL (`seed_statements` in `scripts/load_test.py`) and is the same on every run.

## Results

| | Requests in 75 s | Per second | p50 | p95 | p99 | Failed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| As the code is now | 8,181 | 107 | 100 ms | 597 ms | 1,924 ms | 0 |
| Experiment: policy helpers evaluated once per statement (not applied) | 54,002 | 720 | 23 ms | 65 ms | 111 ms | 0 |

With one caller at a time (nothing waiting for anything), the middle request takes 3.0 ms now and 2.4 ms in the experiment; the 95th percentile is 232 ms now and 25 ms in the experiment.

Per route, in milliseconds. "Alone" is the median with one caller at a time. S is a student, T a trainer, A an admin.

| Route | Alone: now | Alone: experiment | 20 at once: now p50 / p95 | 20 at once: experiment p50 / p95 |
| --- | ---: | ---: | ---: | ---: |
| `S /me` | 2.7 | 2.3 | 75.0 / 238.6 | 20.5 / 36.8 |
| `S /courses` | 3.0 | 1.4 | 83.2 / 251.2 | 18.2 / 33.3 |
| `S /courses/{id}` | 7.0 | 5.6 | 85.1 / 241.1 | 29.2 / 48.5 |
| `S /lessons/{id}` | 2.8 | 2.5 | 76.2 / 230.5 | 23.2 / 39.0 |
| `S /quizzes` | 15.1 | 9.3 | 105.9 / 251.1 | 34.8 / 53.9 |
| `S /leaderboard/quizzes` | 9.6 | 6.4 | 101.7 / 228.1 | 27.0 / 43.2 |
| `S /leaderboard/quizzes/{id}` | 2.9 | 2.8 | 84.8 / 238.4 | 21.9 / 38.5 |
| `S /leaderboard/toppers` | 4.4 | 4.2 | 77.2 / 234.8 | 23.4 / 43.1 |
| `S /me/fees` | 231.9 | 4.9 | 590.7 / 736.4 | 26.5 / 42.4 |
| `S /me/payments` | 2.1 | 1.5 | 80.1 / 195.6 | 19.4 / 36.0 |
| `S /library` | 5.4 | 1.2 | 80.8 / 225.9 | 17.9 / 33.2 |
| `S /counselling/slots (14 days)` | 48.1 | 47.6 | 169.9 / 302.6 | 99.8 / 127.3 |
| `S /counselling/bookings` | 1.5 | 1.4 | 78.9 / 218.4 | 19.0 / 33.9 |
| `S /counselling/trainers` | 1.3 | 1.2 | 73.4 / 195.6 | 18.1 / 35.2 |
| `S /counselling/limits` | 1.0 | 0.9 | 69.0 / 221.8 | 16.8 / 31.0 |
| `S /question-bank/questions` | 2.8 | 2.6 | 74.6 / 235.2 | 21.7 / 38.1 |
| `S /question-bank/questions?company` | 24.2 | 3.2 | 123.2 / 363.6 | 24.7 / 40.2 |
| `S /question-bank/questions?kind&difficulty` | 1.9 | 1.8 | 72.4 / 282.7 | 19.9 / 38.0 |
| `S /question-bank/questions?topic` | 1.7 | 1.7 | 88.5 / 196.8 | 19.0 / 33.4 |
| `S /question-bank/questions?bookmarked_only` | 2.0 | 1.8 | 70.1 / 188.4 | 20.0 / 34.7 |
| `S /question-bank/filters` | 132.6 | 6.8 | 351.2 / 489.1 | 33.8 / 52.1 |
| `S /question-bank/summary` | 44.9 | 3.1 | 170.7 / 352.9 | 24.6 / 39.9 |
| `S /companies` | 25.3 | 2.3 | 132.0 / 310.4 | 21.3 / 38.6 |
| `S /companies/{slug}` | 6.0 | 2.3 | 99.5 / 244.6 | 22.5 / 39.1 |
| `S /ai/status` | 1.4 | 1.2 | 75.5 / 213.0 | 18.5 / 35.7 |
| `S /ai/sessions` | 1.7 | 1.5 | 77.8 / 184.8 | 19.6 / 33.8 |
| `S /ai/sessions/{id}` | 1.6 | 1.8 | 65.7 / 235.8 | 20.3 / 37.1 |
| `T /staff/counselling/bookings` | 1.9 | 1.7 | 68.8 / 168.3 | 17.7 / 30.6 |
| `T /staff/submissions?status=pending` | 70.1 | 2.1 | 237.3 / 366.3 | 19.7 / 43.3 |
| `A /admin/overview` | 1071.8 | 47.2 | 2434.0 / 2654.0 | 105.8 / 130.7 |
| `A /admin/students` | 103.6 | 2.3 | 314.4 / 530.3 | 21.1 / 33.2 |
| `A /admin/students?q=name` | 116.9 | 5.0 | 337.6 / 506.7 | 24.8 / 39.1 |
| `A /admin/students?q=email` | 105.3 | 5.0 | 308.6 / 379.1 | 25.3 / 42.5 |
| `A /admin/students?q=phone` | 105.3 | 4.4 | 297.5 / 436.5 | 24.7 / 39.6 |
| `A /admin/students?course&fee_state=due&sort=due` | 576.8 | 18.4 | 1344.1 / 1564.2 | 51.1 / 70.0 |
| `A /admin/students?status=blocked` | 69.9 | 2.1 | 225.0 / 363.5 | 19.4 / 33.7 |
| `A /admin/students?sort=name&offset` | 550.3 | 18.0 | 1281.3 / 1437.2 | 47.7 / 61.3 |
| `A /admin/students?expiring_within_days` | 259.3 | 8.6 | 651.3 / 747.1 | 33.6 / 52.1 |
| `A /admin/students/{id}` | 311.2 | 5.2 | 762.5 / 942.2 | 24.6 / 42.0 |
| `A /admin/fees` | 850.8 | 25.4 | 1924.1 / 2085.2 | 64.5 / 85.4 |
| `A /admin/fees?q` | 130.1 | 5.6 | 367.3 / 469.3 | 26.0 / 39.9 |
| `A /admin/fees?state=due&course` | 581.1 | 18.7 | 1334.1 / 1443.6 | 50.8 / 70.1 |
| `A /admin/fees/top-dues` | 13.7 | 13.2 | 112.0 / 245.4 | 40.2 / 60.3 |
| `A /admin/fees/courses` | 12.5 | 12.3 | 110.5 / 219.1 | 36.7 / 49.8 |
| `A /admin/fees/expiring` | 1.6 | 1.5 | 95.4 / 249.8 | 17.5 / 27.3 |
| `A /admin/payments` | 248.6 | 4.5 | 628.2 / 710.0 | 23.6 / 44.2 |
| `A /admin/audit` | 2.5 | 1.3 | 80.6 / 216.2 | 18.1 / 36.8 |
| `A /admin/audit (later pages)` | 2.7 | 1.4 | 63.0 / 148.8 | 18.0 / 29.4 |
| `A /admin/audit?action` | 24.8 | 1.8 | 97.1 / 338.9 | 19.0 / 35.3 |
| `A /admin/audit?actor_id` | 2.2 | 1.3 | 74.2 / 274.4 | 17.3 / 32.2 |
| `A /admin/audit?entity` | 1.4 | 1.2 | 80.9 / 166.5 | 18.1 / 25.9 |
| `A /admin/counselling/bookings` | 4.5 | 4.4 | 79.1 / 233.8 | 23.7 / 39.1 |
| `A /admin/counselling/bookings?status&trainer` | 1.9 | 1.8 | 63.7 / 140.2 | 19.2 / 33.1 |
| `A /staff/question-bank/questions` | 8.6 | 2.3 | 86.2 / 226.3 | 20.8 / 36.2 |
| `A /staff/question-bank/questions?q` | 8.3 | 2.0 | 81.1 / 207.2 | 19.5 / 34.2 |
| `A /staff/question-bank/questions?status=draft` | 7.8 | 1.5 | 88.6 / 129.0 | 19.2 / 36.8 |
| `A /staff/question-bank/counts` | 4.7 | 1.2 | 83.3 / 150.2 | 18.2 / 32.5 |
| `A /admin/outbox` | 156.3 | 2.0 | 418.9 / 564.0 | 19.8 / 33.6 |
| `A /admin/outbox?status=failed` | 175.1 | 2.1 | 450.5 / 618.3 | 20.5 / 34.5 |
| `A /staff/submissions` | 95.6 | 2.8 | 333.1 / 378.2 | 21.0 / 34.3 |
| `A /staff/quizzes` | 1343.5 | 15.9 | 3100.1 / 3321.7 | 44.4 / 72.0 |
| `A /staff/quizzes/{id}/results` | 5.1 | 4.8 | 82.9 / 162.3 | 28.8 / 59.6 |

How to read it:

- **At 20 at once, every route is slow now, even the cheap ones.** `/me` takes 3 ms alone and 75 ms under load. The API has 10 database connections; `/me/fees` and a few admin pages hold one for half a second to three seconds each, and everything else waits behind them. In the experiment the wait disappears. What is left (about 20 ms at the median) is Python: one process serving 720 requests a second.
- **Alone, most student pages are fast now** (1 to 15 ms). The exceptions are `/me/fees` (232 ms), `/question-bank/filters` (133 ms), `/counselling/slots` (48 ms), `/question-bank/summary` (45 ms), and `/companies` and the question list by company (25 ms).
- **The admin pages are the slow ones**: the dashboard 1.1 s, the quiz list 1.3 s, the fees table 0.85 s, a student's page 0.31 s, alone, with nobody else using the system.

The statements that took the most time as the code is now (20 at once):

| Calls | Mean | Statement | Route |
| ---: | ---: | --- | --- |
| 325 | 510 ms | a student's fees per course | `/me/fees` |
| 50 | 2,286 ms | ten counts and sums in one `select` | admin dashboard |
| 16 | 2,983 ms | quiz list with four counted sub-selects per quiz | `/staff/quizzes` |
| 205 | 226 ms | count of students for the list | `/admin/students` |
| 71 + 71 | 644 + 632 ms | fees table page and its totals | `/admin/fees` |
| 166 | 180 ms | topics, kinds and difficulties with counts | `/question-bank/filters` |
| 318 | 93 ms | `select * from app.open_slots(…)` | `/counselling/slots` |
| 38 | 685 ms | a student's courses with fees | `/admin/students/{id}` |

In the experiment the list is led by `app.open_slots` (82 ms, see below); every other statement averages 11 ms or less.

## Finding 1: the policies' helper functions run once per row

Seventy-one of the seventy-nine policies call `app.is_staff()`, `app.is_admin()` or `app.is_active()` (some through `app.feature_allowed('…')`). Each is a `security definer` SQL function that reads the caller's row in `app.profiles`. Postgres cannot inline a `security definer` function and does not remember the result of a `stable` one, so it calls it for every row the statement reads: about 17 microseconds and three buffer hits a row.

The plainest example, from the outbox page, as an admin:

```
select status::text as status, count(*) as n from app.email_outbox group by status

Seq Scan on email_outbox  (actual time=0.038..185.549 rows=10000 loops=1)
      Filter: app.is_admin()
Execution Time: 187.958 ms
```

Ten thousand rows, ten thousand calls, 188 ms. In the experiment the same statement takes under 2 ms. The admin dashboard reads `app.profiles` seven times, `app.enrollments` and `app.payments` through the fee view, and `app.submissions` twice: 266,023 buffer hits and 1.2 s for ten numbers.

It also explains `/me/fees`. The route joins the `enrollment_fee_summary` view, which totals payments for *every* enrollment before the join keeps the student's two. A student may see only their own rows, but the policy is still asked about all 7,500.

**The fix** is the standard one for row-level security: write `(select app.is_staff())` instead of `app.is_staff()`. Postgres then runs the sub-select once per statement (an "InitPlan") and compares each row with the result. The functions take no row as an argument and are `stable`, so the answer is the same; only the number of calls changes.

It was tried with the block below, which rewrites every policy in place. With it applied on top of all migrations:

- the load test gave the second line of the results table (an earlier run with three times as many admin calls went from 60 to 668 requests a second);
- the whole API test suite passed (`tests/test_rls.py`, `tests/test_attacks.py` and the rest; the one failure, `test_openapi`, fails without it too, for an unrelated reason);
- all 71 policies were rewritten and none still had a bare call.

```sql
-- EXPERIMENT ONLY (not a migration): evaluate the policies' helper functions once
-- per statement instead of once per row, by wrapping each call in a scalar subquery.
do $$
declare
  r record;
  v_using text;
  v_check text;
  v_sql text;
begin
  for r in
    select schemaname, tablename, policyname, qual, with_check
    from pg_policies where schemaname = 'app'
  loop
    v_using := r.qual;
    v_check := r.with_check;
    if v_using is not null then
      v_using := regexp_replace(v_using, 'app\.(is_staff|is_admin|is_active)\(\)', '(select app.\1())', 'g');
      v_using := regexp_replace(v_using, 'app\.feature_allowed\((''[a-z_]+''::text)\)', '(select app.feature_allowed(\1))', 'g');
    end if;
    if v_check is not null then
      v_check := regexp_replace(v_check, 'app\.(is_staff|is_admin|is_active)\(\)', '(select app.\1())', 'g');
      v_check := regexp_replace(v_check, 'app\.feature_allowed\((''[a-z_]+''::text)\)', '(select app.feature_allowed(\1))', 'g');
    end if;
    if v_using is distinct from r.qual or v_check is distinct from r.with_check then
      v_sql := format('alter policy %I on %I.%I', r.policyname, r.schemaname, r.tablename)
        || coalesce(' using (' || v_using || ')', '')
        || coalesce(' with check (' || v_check || ')', '');
      execute v_sql;
    end if;
  end loop;
end
$$;
```

**Adopted.** After this report the same rewrite was added as `supabase/migrations/20261226000304_policies_once_per_statement.sql`, which also fails if any policy is left with a bare call; `apps/api/tests/sql/test_policy_speed.py` guards it. The whole API suite passes with it. The numbers on the experiment line of the results table are therefore the expected numbers for the code as it now stands; they were not re-measured after the migration was written. Two helpers take the row as an argument and cannot be wrapped: `app.can_view_lesson(id)` and `app.has_course_access(course_id)`. They stay per row; the tables they guard are small (180 lessons, 45 quizzes).

## Finding 2: under row-level security, an index that starts with an enum column is not used

Postgres uses a comparison as an index condition on a table with policies only if the comparison is marked "leakproof". Comparing two enum values is not (`enum_eq`, `enum_ne`, `enum_lt` have `proleakproof = false` in Postgres 16). Neither are `lower()`, `like` and `ilike`. `uuid`, `text`, `date`, `timestamptz`, `boolean` and `integer` equality and ordering are.

So for the API's own SQL, a condition such as `role = 'student'`, `status = 'pending'` or `kind = 'resume'` is only ever a filter applied after the policy, never a way into an index. Checked directly: with sequential scans switched off, `select count(*) from app.profiles where role = 'student' and status = 'blocked'` walks all of `profiles_role_status_created_idx` and filters 3,229 rows out, instead of going to the 80 it wants.

Indexes that are affected when the API (not a database function) is asking: `profiles_role_idx`, `profiles_role_name_idx`, `profiles_role_status_created_idx`, `questions_filter_idx`, `questions_company_idx`, `questions_queue_idx`, `companies_status_idx`, `submissions_queue_idx`, `submissions_kind_queue_idx`, `bookings_status_idx`, `library_items_kind_idx`, and the search by name, email or phone (`ilike`). They still work inside `security definer` database functions, which run as the tables' owner and are not subject to the policies (the leaderboard, bookings lists, question list, fee reports).

At this size it does not matter once finding 1 is fixed: reading all 3,309 profiles or all 2,000 submissions takes well under a millisecond when the policy is not called for each. It is written down because it is why "add an index" does not help here, and because it will matter if `audit_log`-sized tables are ever filtered by an enum. **Not verified on Postgres 17.**

## Indexes

**None added.** The rule was to add an index only where a plan shows a sequential scan or a sort that the index removes and the measurement improves. Every candidate was looked at:

| Where the plan scans or sorts | Why an index does not help |
| --- | --- |
| Counts on `profiles` by role and status (dashboard, student list) | Enum conditions: finding 2. The scan is 0.3 ms without the per-row policy call |
| `submissions` by status, `email_outbox` by status, `questions` by status and kind | Same |
| Search by name, email or phone (`ilike '%…%'`) | Not leakproof, and a `%…%` search needs the `pg_trgm` extension, not a plain index. 3,309 rows scan in 2 ms without the policy call |
| Fee totals (`student_fee_summary`, `enrollment_fee_summary`, `top_pending_dues`, `course_fee_report`) | They add up every enrollment and payment by design. The lookups inside already use `enrollments_user_id_course_id_key`, `payments_user_idx` and `payments_enrollment_idx` |
| `/me/fees` and `/admin/students/{id}`: sequential scan of all enrollments | The view is totalled before the join; no index changes that. Needs the route's SQL to total only the student's rows (below) |
| Audit log filtered by action (`action like 'payment.recorded%'`) | `like` is not leakproof, so `audit_log_action_idx` cannot be used; the statement walks `audit_log_at_idx` from the newest row. 22 ms here; it grows with how rare the action is |
| `app.open_slots`: for each free slot, reads all of the trainer's past bookings | Tried `(trainer_id, ends_at)` and `(student_id, ends_at)` partial indexes: the planner uses them but still cannot apply the time condition inside the `or`, so the rows read drop only from 854 to 692 per slot and the time does not improve. Removed again. Needs the function changed (below) |
| Sorts | All are of a page of rows or of a few hundred rows in memory (at most 870 kB, the student list sorted by name) |

The indexes the busiest screens already rely on are now guarded by `apps/api/tests/test_query_plans.py`: it seeds a tenth of this data in its own database, calls the routes, and checks from the real plans that the audit log pages, a person's audit entries, a student's payments, bookings, enrollments, lesson progress and AI sessions, the outbox and payments lists, the quiz ranking and the due mail are found through their indexes. A migration that drops one fails there.

## Other things the plans showed (not fixed here: not in the files this work could change)

1. **`/me/fees` and `/admin/students/{id}`** (`app/modules/fees.py`, `admin_students.py`): join `app.enrollment_fee_summary` on the enrollment id, so the view totals all 7,500 enrollments first. Totalling the student's own enrollments directly (a lateral sub-select per enrollment, as `student_fee_summary` already does per profile) makes it a handful of index lookups. After finding 1 is fixed it is 5 ms anyway, but it grows with the number of enrollments.
2. **`app.open_slots`** (counselling migration): the "is this slot taken" check is `(trainer_id in (…) or student_id in (…)) and starts_at < slot_end and ends_at > slot_start`. For each of about 840 candidate slots it reads every booking the trainer has ever had (854 here, more every week) to find none. It is about 48 ms alone, now and in the experiment, and is the slowest statement left after finding 1 is fixed (82 ms under load). A booking cannot be longer than four hours (`bookings_time_order`), so adding `and starts_at > slot_start - interval '4 hours'` lets `bookings_trainer_idx` and `bookings_student_idx` find the few rows around the slot. Or use the `person_span_of(…) &&` form that the exclusion constraints' GiST indexes already serve.
3. **Admin dashboard** (`app/modules/admin_students.py`): ten separate sub-selects, three of them over the whole fee view. 47 ms after finding 1; fine for one admin, but it is a page that is opened often.
4. **`/staff/quizzes`**: four counted sub-selects for each of 25 quizzes, each reading about 1,000 attempts and joining `profiles`. 16 ms after finding 1.
5. **A connection is held for the whole request**, and every request makes three to six round trips before its first real query (`BEGIN`, the caller lookup, `app.feature_allowed`, sometimes `app.device_is_current`, `COMMIT`, and the pool's reset). Locally a round trip is 0.2 ms. To Supabase in Mumbai from another region each one is the network latency. This test cannot measure that; see below.

## Internships and jobs (28 Dec 2026)

The seed now adds 5,000 open listings (the cap), each with a 768-number vector, and a career profile with its vector for every student. These rows exist only in the throwaway load database. Four student routes and three staff routes joined the mix. One run: 20 callers for 25 seconds, 16,742 requests, none failed, overall p50 25 ms and p95 79 ms.

| Route | Calls | p50 | p95 | p99 |
| --- | ---: | ---: | ---: | ---: |
| S `GET /opportunities` | 595 | 32 ms | 86 ms | 108 ms |
| S `GET /opportunities?tab=jobs` | 294 | 38 ms | 98 ms | 112 ms |
| S `GET /opportunities?skill=` | 126 | 24 ms | 74 ms | 98 ms |
| S `GET /opportunities/profile` | 151 | 20 ms | 35 ms | 42 ms |
| A `GET /admin/opportunities/overview` | 46 | 34 ms | 54 ms | 81 ms |
| A `GET /admin/opportunities/listings` | 38 | 23 ms | 58 ms | 77 ms |
| T `GET /staff/opportunities/openings` | 30 | 21 ms | 56 ms | 59 ms |

The whole list is one statement, `app.my_opportunities`: 20 ms on average and 100 ms at worst. The worst case is the first read after a sync or a profile edit, when the student's matches are worked out against all 5,000 listings; later reads use the stored matches.

**Vector index.** Matching compares one profile vector with every open listing exactly and does not use the approximate (HNSW) index. At 5,000 listings the exact comparison costs about 100 ms once per student per sync, and an approximate index would return too few rows once the page's filters are applied. Revisit this if the cap is raised well past 20,000: the choices then are a larger `hnsw.ef_search` with iterative scans, or matching in the background after each sync.

With the database 15 ms away (`scripts.latency_bench`), `/opportunities` takes 125 ms and `/opportunities/profile` 111 ms, each in six round trips, the same as the dashboard. Five of the six are the shared sign-in and access checks.

`tests/test_query_plans.py` checks that a student's matches, the newest open listings and a single chunk are found by index.

## What this did not cover

- **Network.** The caller, the API and Postgres were one machine. In production each SQL round trip crosses the network to Supabase (Mumbai), and a request makes five to ten. If the API host is not in the same region, that latency, multiplied, will be most of every response time.
- **Supabase's pooler.** Connections went straight to Postgres. The transaction pooler (port 6543) adds a hop, has its own connection limits, and the free plan's database is much smaller than this laptop.
- **Postgres 17.** Local is 16.2. The planner and the leakproof markings may differ.
- **Cold starts.** A free-tier API host that sleeps, a paused Supabase project, the first request after a deploy (empty pool, JWKS fetch).
- **Real R2.** No file was uploaded or downloaded; lesson pages only issued links.
- **Writes.** Only reads were driven, apart from the access-log row a lesson page writes. Quiz submission by a whole class at once, booking races and the outbox sender were not load tested.
- **The web app.** Next.js rendering and the gateway in front of the API are not in these numbers.
- **More than one API process.** Rate limits are in memory, so the API runs one process; that process tops out near 720 simple requests a second on this machine.
- **Real AI providers.** The scripted provider was used and no AI call was made.

## What to watch in production

- The request log's `duration_ms` by `route`: the admin dashboard, `/admin/fees`, `/staff/quizzes`, `/me/fees` and `/counselling/slots` first.
- `db_pool_exhausted` log lines and `503 service_busy` answers: the sign that slow requests are holding all the connections, which is exactly what the "20 at once" column shows.
- Supabase's Query Performance page (`pg_stat_statements` is on there): the statements above should be at the top; after the policies are changed they should not be.
- Run `EXPLAIN (ANALYZE, BUFFERS)` there for one of them, as the `wingz_api` role with `app.user_id` set, and look for `Filter: app.is_staff()` under a scan with thousands of rows.
- The size of `audit_log` and `access_log`: they grow for ever and nothing prunes them.
- After changing the policies, rerun this test and `tests/test_query_plans.py`.
