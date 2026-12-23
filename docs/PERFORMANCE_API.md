# API speed: where a request's time goes

Written on 24 Dec 2026, after the owner reported that the site sat on loading placeholders after sign-in. It covers the API only. The load test in [LOAD_TEST.md](LOAD_TEST.md) measures the API with the database on the same machine; this document is about what happens when it is not.

## The short answer

On staging the API is in Frankfurt and the database is in Ireland. **Every statement the API sends is a round trip between the two, about 23 ms each.** A request did five to ten of them, one after another, so a request that needs 1 ms of database work took 110 to 250 ms. The CPU, the token check and the queries themselves were not the problem.

The changes below remove two to five round trips from every request. They do not remove the distance: three round trips (about 70 ms on staging) is now the floor for any signed-in request. The real fix for the rest is to put the API and the database in the same region (see "Not done").

## How it was measured

**Staging, from its own logs.** `render logs` gives one line per request with its duration. Before the change, for a warm connection: `/me` 135 to 145 ms, `/me/device` 110 to 117 ms, `/courses` about 146 ms, `/admin/overview` 330 to 560 ms. The readiness check (`/api/v1/health/ready`, one `select 1`) took 73 ms the first time and 44 ms after that: three round trips, then two. That gives about 23 ms a round trip, and shows staging already keeps prepared statements (otherwise the two calls would cost the same).

**Locally, with the distance put back.** `scripts/latency_bench.py` starts a throwaway Postgres with the load test's data (3,000 students), and puts a small TCP relay between the API and the database. The relay holds every packet for half the chosen time in each direction and counts round trips (a burst of bytes from the API that follows bytes from the database). The API runs in the same process and is called with real signed tokens, one request at a time.

```
cd apps/api
uv run python -m scripts.latency_bench --rtt-ms 20 --statement-cache 200
uv run python -m scripts.latency_bench --rtt-ms 0        # CPU and database work only
```

`--rtt-ms 20` comes out at about 23 ms per round trip once the relay's own delay is added, which matches staging: the model gave `/me` 145 ms and `/me/device` 115 ms before the change, against 140 and 112 measured on staging. "Before" is the code at commit `cab0761`, run with the same script.

What the model leaves out: TLS and the password exchange when a connection is opened (the local database has neither), the 0.1 CPU limit of Render's free plan, and the web server's own time. Machine: Apple M5 laptop, Postgres 16.2, Python 3.12.

## Results

Median of 15 calls, one at a time, 23 ms per round trip, prepared statements kept.

| Route | Before: round trips | Before: ms | After: round trips | After: ms |
| --- | ---: | ---: | ---: | ---: |
| Student `/me` | 6 | 145 | 4 | 104 |
| Student `/me/device` (asked every 45 s by every open tab) | 5 | 115 | 3 | 76 |
| Student `/courses` | 5 | 116 | 4 | 102 |
| Student `/leaderboard/toppers` | 6 | 150 | 4 | 109 |
| Student `/quizzes` | 10 | 250 | 5 | 143 |
| Student `/me/dashboard` (new) | | | 4 | 111 |
| Admin `/me` | 6 | 139 | 4 | 97 |
| Admin `/admin/overview` | 8 | 253 | 4 | 148 |
| Admin `/admin/students` | 6 | 145 | 5 | 125 |
| First request after a start | | 420 | | 150 |
| Nine `/me` at once, one connection open | | 469 | | 162 |
| Nine `/me` at once, connections open | | 159 | | 112 |

CPU per request, measured with no relay and no HTTP client (300 calls each): `/me` 0.35 ms before, 0.28 ms after; `/quizzes` 0.63 to 0.47 ms. Checking an ES256 signature costs 0.056 ms on this machine, plus 0.02 ms to read the token's header and a hop to a worker thread; that is now paid once per token instead of once per request.

**What to expect on staging.** The same number of round trips saved at about 23 ms each: `/me` from about 140 ms to about 95 ms, `/me/device` from about 112 to about 70, `/quizzes` and `/admin/overview` about 100 ms less each. A page that makes four API calls saves 150 to 250 ms of API time. The first request after the service starts, and the first on each new connection, each lose about 140 ms more than that (see "new connections" below). These are estimates from the round-trip count, not measurements: nothing here has been deployed.

## What changed

1. **One statement for "who is calling, may they use this feature, is this their device".** These were three statements (`app.auth_context`, `app.feature_allowed`, `app.device_is_current`). `app.request_context` answers all three in the first one. The API names the features the route declares and the device header; the function calls the same two database functions the routes and the policies use. A feature the route did not declare is still asked of the database when it is checked. Migrations `…401` and `…403`.
2. **The connection's reset rides with the COMMIT.** asyncpg resets a connection when it goes back to the pool (`RESET ALL`, close cursors, drop advisory locks): one more round trip after every request. The same reset text is now sent in the same message as the outermost COMMIT or ROLLBACK (`ApiConnection` in `app/core/db.py`). The pool's own reset is skipped only when that message succeeded and nothing ran on the connection afterwards; a failed commit, a statement after the commit and a connection used without a transaction all get the ordinary reset.
3. **Fewer statements in the routes the home pages call.** `/me`: features and enrolments in one (`app.my_account`). `/quizzes`: overdue attempts, the total and the clock in one, four statements down to two. `/admin/overview`: the numbers and its three lists in one, four statements down to one. `/me/device`: none of its own; the answer comes with the caller.
4. **New connections are cheaper and rarer.** The first statement on a new connection returned two enum columns, and asyncpg looks an unknown type up before it can read it: six more round trips on every new connection. `request_context` returns text. Three connections are opened in the background at start and used every two minutes (`DB_POOL_WARM`, `keep_warm`), so they are not closed as idle and a page that asks for several things at once finds them open. Prepared statements no longer expire after five minutes (`max_cached_statement_lifetime=0`).
5. **Prepared statements by default.** `DB_STATEMENT_CACHE_SIZE` unset now means 200, or 0 when `DATABASE_URL` is Supabase's transaction pooler (port 6543), which cannot keep them. Staging already had it on. Without it every query costs two round trips.
6. **A verified token is remembered until it expires** (by its SHA-256, at most 5,000 of them), so the signature is checked once per token. The signing keys are fetched when the API starts instead of during the first sign-in. See SECURITY.md, section 9, for why this changes nothing about who is let in.

## Seeing it next time

Every response carries a `Server-Timing` header, and every request log line has the same numbers:

```
Server-Timing: auth;dur=50.7, pool;dur=0.0, db;dur=99.3;desc="4 round trips", total;dur=100.8
```

| | Meaning |
| --- | --- |
| `auth` / `auth_ms` | Token check plus loading the caller from the database (part of `db` too) |
| `pool` / `pool_wait_ms` | Waiting for a connection; large when a new one had to be opened |
| `db` / `db_ms` | All statements, as seen from the API: almost entirely network time |
| `db_round_trips` | Round trips to the database. A statement not yet prepared on its connection really costs one more than is counted |
| `db_statements` | Statements sent, BEGIN and COMMIT included |
| `total` / `duration_ms` | The whole request inside the API |

If `db_ms` is close to `duration_ms` and `db_ms / db_round_trips` is about 20 ms or more, the time is distance, not work. `render logs -r <service id> --limit 1000 -o json` gives the lines.

## Not done, and why

- **The API and the database are still in different countries.** This is the largest remaining cost: about 70 ms on every API call that nothing in the code can remove. With both in one region a round trip is about 1 ms, and `/me` would take under 10 ms. For staging: a Supabase project in Frankfurt (`eu-central-1`), where Render already is. For production, choose the API host's region first and create the Supabase project in the same one; Mumbai for the database with an API in Singapore would repeat this problem.
- **BEGIN is still its own round trip.** It could share a message with the statement that binds the caller only if the caller's ids were written into the SQL text instead of sent as parameters. The rule that values are never formatted into SQL was kept.
- **The caller is still read from the database on every request.** Remembering the role, status and session for even a few seconds would save a round trip and would break "blocking and signing out take effect on the next request". Not taken.
- **The web app's own calls** are outside this work. The staging logs show, within one second of a student signing in, `/me` asked three times and `/courses` and the toppers twice each.
- **Render's free plan** gives 0.1 CPU and stops the service after 15 minutes without a request. A request needs about 0.3 ms of CPU on a laptop, so a burst of ten is still throttled there, and the first visitor after a stop waits for the service to start. Neither is addressed here.

## Operating notes

- Restart the API after a migration that changes what an existing function or table returns. A kept prepared statement whose result type changed fails until its connection is replaced; a deploy does this.
- `DB_POOL_WARM` (default 3) connections stay open per API process. Supabase's session pooler has a small connection limit on the free plan; staging and a developer's machine share it when both use the development project.
- `apps/api/.env.example` still sets `DB_STATEMENT_CACHE_SIZE=0`. Leave the setting unset unless the port-based choice is wrong for a host.
