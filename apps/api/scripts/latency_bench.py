"""How long the busiest screens take when the database is in another country.

    uv run python -m scripts.latency_bench                 # 15 ms per round trip
    uv run python -m scripts.latency_bench --rtt-ms 0      # CPU only
    uv run python -m scripts.latency_bench --statement-cache 0

The load test (`scripts/load_test.py`) measures the API with the database on
the same machine, where a round trip costs nothing. On staging every round
trip crosses from Frankfurt to Ireland, so the number of round trips decides
how long a request takes. This script puts a small TCP relay between the API
and a throwaway local Postgres. The relay holds every packet for half the
chosen time in each direction and counts the round trips: a round trip is one
burst of bytes from the API that follows bytes from the database.

Same safety as the load test: a throwaway local database, never `.env`.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import json
import shutil
import statistics
import tempfile
import time
from typing import Any
from urllib.parse import parse_qs, urlsplit

import asyncpg
import httpx

from app.main import create_app
from scripts import load_test


class Relay:
    """Forwards bytes to Postgres, late, and counts round trips."""

    def __init__(self, target: tuple[str, Any], rtt_ms: float) -> None:
        self._target = target
        self._delay = rtt_ms / 2000.0
        self.round_trips = 0
        self.connections = 0
        self._server: asyncio.Server | None = None
        self.port = 0

    async def start(self) -> None:
        self._server = await asyncio.start_server(self._serve, "127.0.0.1", 0)
        self.port = self._server.sockets[0].getsockname()[1]

    async def stop(self) -> None:
        if self._server is not None:
            self._server.close()

    async def _serve(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        kind, where = self._target
        if kind == "unix":
            up_reader, up_writer = await asyncio.open_unix_connection(where)
        else:
            up_reader, up_writer = await asyncio.open_connection(*where)
        self.connections += 1
        loop = asyncio.get_running_loop()
        # True when the last bytes seen went from the database to the API.
        state = {"server_spoke": True}

        async def pump(src: asyncio.StreamReader, dst: asyncio.StreamWriter, up: bool) -> None:
            try:
                while data := await src.read(65536):
                    if up and state["server_spoke"]:
                        self.round_trips += 1
                    state["server_spoke"] = not up
                    if self._delay:
                        loop.call_later(self._delay, dst.write, data)
                    else:
                        dst.write(data)
            except (ConnectionError, asyncio.CancelledError):
                pass
            finally:
                loop.call_later(self._delay + 0.01, dst.close)

        await asyncio.gather(pump(reader, up_writer, True), pump(up_reader, writer, False))


def _relay_target(admin_url: str) -> tuple[str, Any]:
    parts = urlsplit(admin_url)
    host = parse_qs(parts.query).get("host", [parts.hostname or ""])[0]
    port = parts.port or 5432
    if host.startswith("/"):
        return "unix", f"{host}/.s.PGSQL.{port}"
    return "tcp", (host, port)


async def _timed(
    client: httpx.AsyncClient, relay: Relay, who: load_test.Person, path: str, repeat: int
) -> dict[str, Any]:
    times: list[float] = []
    trips: list[int] = []
    cpu: list[float] = []
    timing = ""
    for _ in range(repeat):
        before = relay.round_trips
        cpu_before = time.process_time()
        started = time.perf_counter()
        response = await client.get(path, headers=who.headers)
        times.append((time.perf_counter() - started) * 1000)
        cpu.append((time.process_time() - cpu_before) * 1000)
        trips.append(relay.round_trips - before)
        if response.status_code != 200:
            raise RuntimeError(f"{path} answered {response.status_code}")
        timing = response.headers.get("server-timing", "")
    return {
        "path": path,
        "ms": round(statistics.median(times), 1),
        "round_trips": int(statistics.median(trips)),
        "cpu_ms": round(statistics.median(cpu), 2),
        "server_timing": timing,
    }


async def run(args: argparse.Namespace) -> dict[str, Any]:
    import pgserver  # noqa: PLC0415 - only this script and the tests need it

    data_dir = tempfile.mkdtemp(prefix="wingz-latency-")
    server = pgserver.get_server(data_dir)  # type: ignore[attr-defined]
    admin_url = server.get_uri()
    load_test.require_local(admin_url)
    relay = Relay(_relay_target(admin_url), args.rtt_ms)
    try:
        print("Preparing the database...", flush=True)
        _name, owner_dsn, api_dsn = await load_test.prepare_database(admin_url, [], [])
        owner = await asyncpg.connect(owner_dsn, command_timeout=600)
        try:
            await load_test.seed(owner, quiet=True)
            fixtures = await load_test.load_fixtures(owner)
        finally:
            await owner.close()

        await relay.start()
        database = urlsplit(api_dsn).path.lstrip("/")
        relayed_dsn = (
            f"postgresql://wingz_api:{load_test.API_ROLE_PASSWORD}"
            f"@127.0.0.1:{relay.port}/{database}?sslmode=disable"
        )
        settings = load_test.api_settings(relayed_dsn, args.pool).model_copy(
            update={"db_statement_cache_size": args.statement_cache, "db_pool_min": args.pool_min}
        )

        # One new connection, as the pool opens it.
        from app.core.db import create_pool  # noqa: PLC0415

        before = relay.round_trips
        started = time.perf_counter()
        probe = await create_pool(settings.model_copy(update={"db_pool_min": 1, "db_pool_max": 1}))
        connect = {
            "ms": round((time.perf_counter() - started) * 1000, 1),
            "round_trips": relay.round_trips - before,
        }
        await probe.close()

        app = create_app(settings)
        report: dict[str, Any] = {
            "rtt_ms": args.rtt_ms,
            "statement_cache": args.statement_cache,
            "pool_min": args.pool_min,
            "new_connection": connect,
        }
        async with app.router.lifespan_context(app):
            transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
            async with httpx.AsyncClient(
                transport=transport, base_url="http://api.test", timeout=60
            ) as client:
                student, admin = fixtures.students[0], fixtures.admins[0]
                routes = await client.get("/api/v1/openapi.json")
                has_dashboard = "/api/v1/me/dashboard" in routes.json().get("paths", {})
                student_paths = [
                    "/api/v1/me",
                    "/api/v1/me/device",
                    "/api/v1/courses",
                    "/api/v1/leaderboard/toppers",
                    "/api/v1/quizzes",
                    "/api/v1/opportunities",
                    "/api/v1/opportunities/profile",
                    *(["/api/v1/me/dashboard"] if has_dashboard else []),
                ]
                admin_paths = ["/api/v1/me", "/api/v1/admin/overview", "/api/v1/admin/students"]

                # The first request after the pool has gone quiet.
                started = time.perf_counter()
                await client.get(student_paths[0], headers=student.headers)
                report["first_request_ms"] = round((time.perf_counter() - started) * 1000, 1)

                # A page that asks for nine things at once, on a pool that has
                # one connection open.
                started = time.perf_counter()
                await asyncio.gather(
                    *(client.get("/api/v1/me", headers=student.headers) for _ in range(9))
                )
                report["nine_at_once_ms"] = round((time.perf_counter() - started) * 1000, 1)

                for path in student_paths + admin_paths:  # warm every statement
                    who = admin if path in admin_paths[1:] else student
                    for _ in range(args.pool * 2):
                        await client.get(path, headers=who.headers)
                report["student"] = [
                    await _timed(client, relay, student, p, args.repeat) for p in student_paths
                ]
                report["admin"] = [
                    await _timed(client, relay, admin, p, args.repeat) for p in admin_paths
                ]
                started = time.perf_counter()
                await asyncio.gather(
                    *(client.get("/api/v1/me", headers=student.headers) for _ in range(9))
                )
                report["nine_at_once_warm_ms"] = round((time.perf_counter() - started) * 1000, 1)
        return report
    finally:
        with contextlib.suppress(Exception):
            await relay.stop()
        server.cleanup()
        shutil.rmtree(data_dir, ignore_errors=True)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    parser.add_argument("--rtt-ms", type=float, default=15.0, help="one round trip, both ways")
    parser.add_argument("--statement-cache", type=int, default=0)
    parser.add_argument("--pool", type=int, default=10)
    parser.add_argument("--pool-min", type=int, default=1)
    parser.add_argument("--repeat", type=int, default=15)
    parser.add_argument("--out", help="write the numbers to this file as JSON")
    args = parser.parse_args(argv)
    report = asyncio.run(run(args))

    print(
        f"\nRound trip {report['rtt_ms']} ms, statement cache {report['statement_cache']}, "
        f"pool min {report['pool_min']}"
    )
    print(
        f"new connection: {report['new_connection']['ms']} ms, "
        f"{report['new_connection']['round_trips']} round trips"
    )
    print(f"first request: {report['first_request_ms']} ms")
    print(f"nine /me at once, one connection open: {report['nine_at_once_ms']} ms")
    print(f"nine /me at once, pool warm: {report['nine_at_once_warm_ms']} ms")
    print(f"\n{'route':<40}{'ms':>8}{'trips':>7}{'cpu ms':>8}  Server-Timing")
    for group in ("student", "admin"):
        for row in report[group]:
            name = f"{group[0].upper()} {row['path'].removeprefix('/api/v1')}"
            print(
                f"{name:<40}{row['ms']:>8}{row['round_trips']:>7}{row['cpu_ms']:>8}"
                f"  {row['server_timing']}"
            )
    if args.out:
        with open(args.out, "w") as handle:
            json.dump(report, handle, indent=2)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
