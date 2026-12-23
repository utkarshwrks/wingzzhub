"""The guard every operator script runs before it touches a database.

`scripts.migrate.target` decides, from the URL alone, whether a run may go
ahead. Nothing here connects anywhere: the URLs are invented, and every test
that reaches a script's `main` replaces `asyncpg.connect` with a function
that fails the test.
"""

from __future__ import annotations

import json
import sys
from typing import Any
from uuid import UUID

import httpx
import pytest

from app.integrations.supabase_admin import AuthAdminError
from scripts import import_question_bank, migrate, migrate_old_data, restore_db
from scripts.migrate import TargetRefusedError, read_api_target, read_target, target

LIVE = "liveprojectrefabcdef"
DEV = "devprojectrefabcdefg"
POOLER = "aws-0-ap-south-1.pooler.supabase.com"
SECRET = "s3cr3t-Passw0rd"

LIVE_DIRECT = f"postgresql://postgres:{SECRET}@db.{LIVE}.supabase.co:5432/postgres"
LIVE_POOLER = f"postgresql://postgres.{LIVE}:{SECRET}@{POOLER}:5432/postgres"
DEV_DIRECT = f"postgresql://postgres:{SECRET}@db.{DEV}.supabase.co:5432/postgres"
DEV_POOLER = f"postgresql://postgres.{DEV}:{SECRET}@{POOLER}:6543/postgres"
UNKNOWN_IP = f"postgresql://postgres:{SECRET}@203.0.113.7:5432/postgres"
UNKNOWN_DOMAIN = f"postgresql://postgres:{SECRET}@db.academy.example:5432/postgres"

ENV = {"PRODUCTION_SUPABASE_REF": LIVE}
NO_REF: dict[str, str] = {}


def refused(url: str, allow_production: bool = False, **options: Any) -> str:
    with pytest.raises(TargetRefusedError) as caught:
        target(url, allow_production, **options)
    message = str(caught.value)
    assert SECRET not in message
    return message


# --- Reading the URL -----------------------------------------------------------


@pytest.mark.parametrize(
    ("url", "hosts", "ref"),
    [
        (LIVE_DIRECT, (f"db.{LIVE}.supabase.co",), LIVE),
        (LIVE_POOLER, (POOLER,), LIVE),
        (DEV_POOLER, (POOLER,), DEV),
        # Upper case anywhere is the same project.
        (f"postgresql://Postgres.{LIVE.upper()}:x@{POOLER.upper()}/postgres", (POOLER,), LIVE),
        (f"postgres://u:x@DB.{DEV.upper()}.SUPABASE.CO/postgres", (f"db.{DEV}.supabase.co",), DEV),
        # The API's own role on the pooler carries the reference too.
        (f"postgresql://wingz_api.{DEV}:x@{POOLER}:6543/postgres", (POOLER,), DEV),
        (UNKNOWN_IP, ("203.0.113.7",), None),
        (UNKNOWN_DOMAIN, ("db.academy.example",), None),
        ("postgresql://postgres:x@localhost:5432/postgres", ("localhost",), None),
        ("postgresql://postgres:x@[::1]:5432/postgres", ("::1",), None),
        ("postgresql:///postgres", (), None),
        ("postgresql://postgres:@/postgres?host=/var/run/pg-socket", ("/var/run/pg-socket",), None),
        # asyncpg falls back to ?host= when the address names none.
        (f"postgresql:///postgres?host=db.{LIVE}.supabase.co", (f"db.{LIVE}.supabase.co",), LIVE),
        (f"postgresql:///postgres?host={POOLER}&user=postgres.{LIVE}", (POOLER,), LIVE),
        # Several hosts: all of them are looked at.
        (
            f"postgresql://postgres:x@localhost:5432,db.{LIVE}.supabase.co:5432/postgres",
            ("localhost", f"db.{LIVE}.supabase.co"),
            LIVE,
        ),
        # Two different projects in one URL: unknown, never a guess.
        (f"postgresql://postgres.{DEV}:x@db.{LIVE}.supabase.co/postgres", None, None),
    ],
)
def test_host_and_project_ref_are_read_from_the_url(
    url: str, hosts: tuple[str, ...] | None, ref: str | None
) -> None:
    found = read_target(url, NO_REF)
    if hosts is not None:
        assert found.hosts == hosts
    assert found.ref == ref
    assert SECRET not in found.shown and SECRET not in found.seen
    assert "x@" not in found.seen


@pytest.mark.parametrize(
    ("url", "local"),
    [
        ("postgresql://postgres:x@localhost/postgres", True),
        ("postgresql://postgres:x@127.0.0.1:5432/postgres", True),
        ("postgresql://postgres:x@[::1]/postgres", True),
        ("postgresql:///postgres", True),
        ("postgresql://postgres:@/postgres?host=/var/run/postgresql", True),
        ("postgresql://postgres:x@localhost.evil.example/postgres", False),
        ("postgresql://postgres:x@127.0.0.1.nip.io/postgres", False),
        ("postgresql://postgres:x@10.0.0.5/postgres", False),
        ("postgresql://postgres:x@localhost,203.0.113.7/postgres", False),
        (DEV_POOLER, False),
    ],
)
def test_only_this_machine_counts_as_local(url: str, local: bool) -> None:
    assert read_target(url, NO_REF).local is local


def test_the_environment_can_name_the_host_when_the_url_does_not() -> None:
    # asyncpg would connect to PGHOST, so that is the host that is checked.
    found = read_target("postgresql:///postgres", {"PGHOST": f"db.{LIVE}.supabase.co"})
    assert not found.local and found.ref == LIVE
    found = read_target("postgresql:///postgres", {"PGHOST": POOLER, "PGUSER": f"postgres.{LIVE}"})
    assert found.ref == LIVE
    # A connection service is defined in a file this script does not read.
    assert not read_target("postgresql:///postgres?service=live", NO_REF).local
    assert not read_target("postgresql:///postgres", {"PGSERVICE": "live"}).local


@pytest.mark.parametrize("url", ["", "db.example.com", "https://db.example.com/x", "mysql://h/x"])
def test_something_that_is_not_a_postgres_url_is_refused(url: str) -> None:
    assert "postgresql://" in refused(url, env=ENV)


def test_what_is_printed_names_host_and_ref_and_never_the_password() -> None:
    shown = target(DEV_POOLER, False, env=ENV)
    # The pooler host is the same for every project: the reference tells them apart.
    assert POOLER in shown and DEV in shown
    assert shown != target(LIVE_POOLER, True, env=ENV)
    assert LIVE in target(LIVE_POOLER, True, env=ENV)
    assert "unknown" in target(UNKNOWN_IP, True, env=ENV)
    for url in (DEV_POOLER, DEV_DIRECT, LIVE_POOLER, UNKNOWN_IP):
        assert SECRET not in target(url, True, env=ENV)
        assert "postgres." not in target(url, True, env=ENV)  # nor the user name
    assert target("postgresql://postgres:x@localhost/postgres", False, env=NO_REF) == (
        "localhost (on this machine)"
    )
    assert "local socket" in target("postgresql:///postgres", False, env=NO_REF)


# --- The live project -----------------------------------------------------------


@pytest.mark.parametrize(
    "url",
    [
        LIVE_DIRECT,
        LIVE_POOLER,
        LIVE_POOLER.replace(LIVE, LIVE.upper()),
        f"postgresql://postgres:x@DB.{LIVE.upper()}.supabase.co/postgres",
        # The reference as an option of the old pooler.
        f"postgresql://postgres:x@{POOLER}/postgres?options=reference%3D{LIVE}",
        f"postgresql:///postgres?host={POOLER}&user=postgres.{LIVE}",
    ],
)
def test_the_live_project_is_refused_without_production(url: str) -> None:
    message = refused(url, env=ENV)
    assert "live project" in message and "--production" in message
    # The setting may be written in any case, or with spaces around it.
    assert "live project" in refused(url, env={"PRODUCTION_SUPABASE_REF": f" {LIVE.upper()} "})
    # Reading it is allowed once the operator says so.
    assert LIVE in target(url, True, env=ENV) or POOLER in target(url, True, env=ENV)


def test_the_guard_is_never_silently_off() -> None:
    """Before: with PRODUCTION_SUPABASE_REF unset, a live URL passed quietly."""
    for env in (NO_REF, {"PRODUCTION_SUPABASE_REF": "   "}):
        for url in (LIVE_DIRECT, LIVE_POOLER, DEV_POOLER, UNKNOWN_IP):
            for allow in (False, True):
                message = refused(url, allow, env=env)
                assert "PRODUCTION_SUPABASE_REF is not set" in message
    # A database on this machine needs no setting.
    for url in ("postgresql://postgres:x@localhost:5432/postgres", "postgresql:///postgres"):
        assert target(url, False, write=True, env=NO_REF)


@pytest.mark.parametrize("url", [UNKNOWN_IP, UNKNOWN_DOMAIN])
def test_a_target_that_cannot_be_identified_needs_production(url: str) -> None:
    message = refused(url, env=ENV)
    assert "cannot tell which project" in message and "--production" in message
    assert target(url, True, env=ENV)  # read only: allowed once confirmed as intended
    host = read_target(url, ENV).host
    # ... and a write must name the host, since there is no reference to name.
    assert f"--confirm-target {host}" in refused(url, True, write=True, env=ENV)
    assert target(url, True, write=True, confirm=host, env=ENV)


def test_the_development_project_works_as_before() -> None:
    """`migrate apply` against development: no flag, when the live ref is set and differs."""
    for url in (DEV_DIRECT, DEV_POOLER):
        assert DEV in target(url, False, env=ENV)
        assert DEV in target(url, False, write=True, env=ENV)


# --- Confirming a write ---------------------------------------------------------


def test_a_write_to_the_live_project_must_name_it() -> None:
    for url in (LIVE_DIRECT, LIVE_POOLER):
        message = refused(url, True, write=True, env=ENV)
        assert f"--confirm-target {LIVE}" in message
        assert "live project" in refused(url, False, write=True, confirm=LIVE, env=ENV)
        assert "does not match" in refused(url, True, write=True, confirm=DEV, env=ENV)
        assert "does not match" in refused(url, True, write=True, confirm="", env=ENV)
        assert target(url, True, write=True, confirm=LIVE, env=ENV)
        assert target(url, True, write=True, confirm=f" {LIVE.upper()} ", env=ENV)
        # Reading needs no confirmation.
        assert target(url, True, env=ENV)


def test_restore_and_old_data_runs_confirm_every_target_off_this_machine() -> None:
    message = refused(DEV_POOLER, False, write=True, confirm_always=True, env=ENV)
    assert f"--confirm-target {DEV}" in message and POOLER in message
    assert target(DEV_POOLER, False, write=True, confirm=DEV, confirm_always=True, env=ENV)
    # A dry run (no write) is not asked.
    assert target(DEV_POOLER, False, write=False, confirm_always=True, env=ENV)
    # On this machine there is nothing to confirm.
    local = "postgresql://postgres:x@127.0.0.1/scratch"
    assert target(local, False, write=True, confirm_always=True, env=ENV)


def test_a_confirmation_naming_another_database_is_always_refused() -> None:
    # Even where none is needed: the operator believes they are somewhere else.
    assert "does not match" in refused(DEV_POOLER, False, confirm=LIVE, env=ENV)
    assert "does not match" in refused(
        "postgresql://postgres:x@localhost/postgres", False, confirm=DEV, env=ENV
    )
    assert target("postgresql://postgres:x@localhost/postgres", False, confirm="localhost", env=ENV)


def test_a_local_database_named_like_the_live_ref_is_still_refused() -> None:
    url = f"postgresql://{LIVE}:x@localhost/postgres"
    assert "live project" in refused(url, env=ENV)
    assert target(url, True, write=True, env=ENV)


# --- The scripts pass the right thing to the guard -----------------------------


@pytest.fixture
def no_connections(monkeypatch: pytest.MonkeyPatch) -> None:
    def must_not_connect(*_: Any, **__: Any) -> None:
        raise AssertionError("the script connected to a database")

    for module in (migrate, import_question_bank, restore_db, migrate_old_data):
        monkeypatch.setattr(module.asyncpg, "connect", must_not_connect)
        if hasattr(module, "load_env_file"):
            monkeypatch.setattr(module, "load_env_file", lambda: None)
    for name in ("PGHOST", "PGUSER", "PGSERVICE", "RESTORE_TARGET_DATABASE_URL"):
        monkeypatch.delenv(name, raising=False)


class Reached(Exception):
    """The guard let the run through and the script went on to connect."""


def allow_connect(monkeypatch: pytest.MonkeyPatch, module: Any) -> None:
    def connect(*_: Any, **__: Any) -> None:
        raise Reached

    monkeypatch.setattr(module.asyncpg, "connect", connect)


async def run_migrate(monkeypatch: pytest.MonkeyPatch, *arguments: str) -> int:
    monkeypatch.setattr(sys, "argv", ["migrate", *arguments])
    return await migrate.main()


@pytest.mark.usefixtures("no_connections")
async def test_migrate_command(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("PRODUCTION_SUPABASE_REF", LIVE)
    monkeypatch.setenv("MIGRATION_DATABASE_URL", LIVE_POOLER)
    for command in ("status", "apply", "set-api-password"):
        with pytest.raises(SystemExit, match="live project"):
            await run_migrate(monkeypatch, command)
    # Changing the live project needs its reference repeated ...
    for command in ("apply", "set-api-password"):
        with pytest.raises(SystemExit, match=f"--confirm-target {LIVE}"):
            await run_migrate(monkeypatch, command, "--production")
        with pytest.raises(SystemExit, match="does not match"):
            await run_migrate(monkeypatch, command, "--production", "--confirm-target", DEV)
    # ... and without the setting nothing off this machine runs at all.
    monkeypatch.delenv("PRODUCTION_SUPABASE_REF")
    for command in ("status", "apply"):
        with pytest.raises(SystemExit, match="PRODUCTION_SUPABASE_REF is not set"):
            await run_migrate(monkeypatch, command, "--production", "--confirm-target", LIVE)
    assert SECRET not in "".join(capsys.readouterr())

    monkeypatch.setenv("PRODUCTION_SUPABASE_REF", LIVE)
    allow_connect(monkeypatch, migrate)
    # Looking at the live project, and changing it once it is named.
    for arguments in (
        ("status", "--production"),
        ("apply", "--production", "--confirm-target", LIVE),
    ):
        with pytest.raises(Reached):
            await run_migrate(monkeypatch, *arguments)
        printed = capsys.readouterr().out
        assert POOLER in printed and LIVE in printed and SECRET not in printed
    # The development project: exactly the documented commands, no extra flag.
    monkeypatch.setenv("MIGRATION_DATABASE_URL", DEV_POOLER)
    for command in ("status", "apply", "set-api-password"):
        with pytest.raises(Reached):
            await run_migrate(monkeypatch, command)
        printed = capsys.readouterr().out
        assert f"{POOLER} (project ref: {DEV})" in printed and SECRET not in printed


@pytest.mark.usefixtures("no_connections")
async def test_question_bank_import_command(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PRODUCTION_SUPABASE_REF", LIVE)
    monkeypatch.setenv("MIGRATION_DATABASE_URL", LIVE_DIRECT)
    base = ["--admin-email", "admin@example.test"]
    with pytest.raises(SystemExit, match="live project"):
        await import_question_bank.main([*base, "--dry-run"])
    with pytest.raises(SystemExit, match=f"--confirm-target {LIVE}"):
        await import_question_bank.main([*base, "--production"])
    allow_connect(monkeypatch, import_question_bank)
    with pytest.raises(Reached):  # a dry run of the live project writes nothing
        await import_question_bank.main([*base, "--production", "--dry-run"])
    with pytest.raises(Reached):
        await import_question_bank.main([*base, "--production", "--confirm-target", LIVE])
    monkeypatch.setenv("MIGRATION_DATABASE_URL", DEV_DIRECT)
    with pytest.raises(Reached):
        await import_question_bank.main(base)


@pytest.mark.usefixtures("no_connections")
async def test_restore_command(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("PRODUCTION_SUPABASE_REF", LIVE)
    env = {"BACKUP_ENCRYPTION_KEY": "0" * 64}
    arguments = ["--from", "backups/2026/12/23/none.wzbak"]

    # No target at all.
    assert await restore_db.main(arguments, env=env) == 2
    assert "RESTORE_TARGET_DATABASE_URL" in capsys.readouterr().err

    # The target comes from the environment, so no password is on the command
    # line. Every target off this machine must be named, the development one too.
    dev = {**env, "RESTORE_TARGET_DATABASE_URL": DEV_POOLER}
    with pytest.raises(SystemExit, match=f"--confirm-target {DEV}"):
        await restore_db.main(arguments, env=dev)
    with pytest.raises(SystemExit, match="does not match"):
        await restore_db.main([*arguments, "--confirm-target", LIVE], env=dev)
    live = {**env, "RESTORE_TARGET_DATABASE_URL": LIVE_POOLER}
    with pytest.raises(SystemExit, match="live project"):
        await restore_db.main([*arguments, "--confirm-target", LIVE], env=live)
    with pytest.raises(SystemExit, match=f"--confirm-target {LIVE}"):
        await restore_db.main([*arguments, "--production"], env=live)
    captured = capsys.readouterr()
    assert SECRET not in captured.out + captured.err
    assert "Note:" not in captured.err

    # The flag still works, wins over the variable, and says what it exposes.
    with pytest.raises(SystemExit, match="live project"):
        await restore_db.main([*arguments, "--target", LIVE_DIRECT], env=dev)
    captured = capsys.readouterr()
    assert "password on the command line" in captured.err
    assert "RESTORE_TARGET_DATABASE_URL" in captured.err
    assert SECRET not in captured.out + captured.err


@pytest.mark.usefixtures("no_connections")
async def test_old_data_command(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("PRODUCTION_SUPABASE_REF", LIVE)
    local_old = "postgresql://postgres:x@localhost:5432/old_wingz"
    env = {
        "PRODUCTION_SUPABASE_REF": LIVE,
        "OLD_DATABASE_URL": local_old,
        "MIGRATION_DATABASE_URL": DEV_POOLER,
    }
    writes = ["--i-understand-this-writes"]

    # A real run against anything off this machine names its destination.
    with pytest.raises(SystemExit, match=f"--confirm-target {DEV}"):
        await migrate_old_data.main(writes, env=env)
    with pytest.raises(SystemExit, match="does not match"):
        await migrate_old_data.main([*writes, "--confirm-target", LIVE], env=env)
    live = {**env, "MIGRATION_DATABASE_URL": LIVE_POOLER}
    with pytest.raises(SystemExit, match="live project"):
        await migrate_old_data.main([*writes, "--confirm-target", LIVE], env=live)
    with pytest.raises(SystemExit, match=f"--confirm-target {LIVE}"):
        await migrate_old_data.main([*writes, "--production"], env=live)
    captured = capsys.readouterr()
    assert SECRET not in captured.out + captured.err
    assert "Note:" not in captured.err  # the source came from the environment

    # The source: the live project in any spelling, and anything remote while
    # the setting is missing.
    upper = {**env, "OLD_DATABASE_URL": LIVE_POOLER.replace(LIVE, LIVE.upper())}
    assert await migrate_old_data.main([], env=upper) == 1
    assert "Refusing to read from the live project" in capsys.readouterr().err
    unset = {k: v for k, v in env.items() if k != "PRODUCTION_SUPABASE_REF"}
    assert await migrate_old_data.main([], env={**unset, "OLD_DATABASE_URL": LIVE_DIRECT}) == 1
    assert "PRODUCTION_SUPABASE_REF is not set" in capsys.readouterr().err

    # --source still works and says what it exposes.
    assert await migrate_old_data.main(["--source", LIVE_DIRECT], env=env) == 1
    captured = capsys.readouterr()
    assert "password on the command line" in captured.err and "OLD_DATABASE_URL" in captured.err
    assert SECRET not in captured.out + captured.err


# --- Creating sign-in accounts ---------------------------------------------------


def test_accounts_are_created_only_in_a_named_project(
    capsys: pytest.CaptureFixture[str],
) -> None:
    def build(url: str, env: dict[str, str] = ENV, **options: Any) -> Any:
        settings = {**env, "SUPABASE_URL": url, "SUPABASE_SECRET_KEY": "k"}
        return migrate_old_data.build_auth_client(settings, **options)

    refusal = migrate_old_data.MigrationRefusedError
    live, dev = f"https://{LIVE.upper()}.supabase.co", f"https://{DEV}.supabase.co/"
    assert read_api_target(live).ref == LIVE
    with pytest.raises(refusal, match="live project"):
        build(live, allow_production=False, confirm=LIVE)
    with pytest.raises(refusal, match=f"--confirm-target {LIVE}"):
        build(live, allow_production=True)
    with pytest.raises(refusal, match=f"--confirm-target {DEV}"):
        build(dev, allow_production=False)
    with pytest.raises(refusal, match="does not match"):
        build(dev, allow_production=False, confirm=LIVE)
    with pytest.raises(refusal, match="PRODUCTION_SUPABASE_REF is not set"):
        build(dev, NO_REF, allow_production=True, confirm=DEV)
    with pytest.raises(refusal, match="cannot tell which project"):
        build("https://auth.academy.example", allow_production=False)
    assert isinstance(
        build(dev, allow_production=False, confirm=DEV), migrate_old_data.SupabaseAccounts
    )
    assert isinstance(
        build(live, allow_production=True, confirm=LIVE), migrate_old_data.SupabaseAccounts
    )
    assert f"(project ref: {DEV})" in capsys.readouterr().out


class AuthServer:
    """The few admin calls of Supabase Auth the script makes, with switches for
    the ways a ban can fail to be applied."""

    def __init__(self, *, ban_on_create: bool = True, ban_on_update: bool = True) -> None:
        self.ban_on_create = ban_on_create
        self.ban_on_update = ban_on_update
        self.users: dict[str, dict[str, Any]] = {}
        self.calls: list[tuple[str, str]] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else {}
        path = request.url.path.removeprefix("/auth/v1/admin")
        self.calls.append((request.method, path.split("/")[1]))
        if request.method == "POST":
            user_id = str(UUID(int=len(self.users) + 1))
            banned = bool(body.get("ban_duration")) and self.ban_on_create
            self.users[user_id] = {"id": user_id, "banned_until": "2126-01-01" if banned else None}
            return httpx.Response(200, json=self.users[user_id])
        user_id = path.rsplit("/", 1)[1]
        if request.method == "PUT":
            if self.ban_on_update is None:
                return httpx.Response(500, json={"code": "unexpected_failure"})
            if self.ban_on_update:
                self.users[user_id]["banned_until"] = "2126-01-01"
            return httpx.Response(200, json=self.users[user_id])
        del self.users[user_id]
        return httpx.Response(200, json={})


async def test_a_blocked_students_account_never_exists_unbanned() -> None:
    async def create(server: AuthServer, *, banned: bool) -> UUID:
        client = migrate_old_data.SupabaseAccounts(
            "https://project.supabase.test", "k", transport=httpx.MockTransport(server)
        )
        try:
            return await client.create_user("a@example.test", "p" * 32, "A", banned=banned)
        finally:
            await client.aclose()

    # An ordinary student: one call, no ban.
    server = AuthServer()
    await create(server, banned=False)
    assert server.calls == [("POST", "users")]
    assert [u["banned_until"] for u in server.users.values()] == [None]

    # Blocked in the old app: banned in the call that creates the account.
    server = AuthServer()
    user_id = await create(server, banned=True)
    assert server.calls == [("POST", "users")]
    assert server.users[str(user_id)]["banned_until"]

    # A server that ignores the ban on creation: it is applied straight after.
    server = AuthServer(ban_on_create=False)
    user_id = await create(server, banned=True)
    assert server.calls == [("POST", "users"), ("PUT", "users")]
    assert server.users[str(user_id)]["banned_until"]

    # If the ban cannot be applied at all, no account is left behind.
    for broken in (False, None):
        server = AuthServer(ban_on_create=False, ban_on_update=broken)  # type: ignore[arg-type]
        with pytest.raises(AuthAdminError) as caught:
            await create(server, banned=True)
        assert caught.value.code == "ban_not_applied"
        assert server.calls[-1] == ("DELETE", "users") and server.users == {}
