"""The policies' role checks run once per statement, not once per row."""

from __future__ import annotations

from typing import Any

import asyncpg

BARE_CALL = (
    r"(?<!SELECT )app\.(is_staff|is_admin|is_active)\(\)"
    r"|(?<!SELECT )app\.feature_allowed\("
)


async def test_no_policy_calls_a_role_helper_once_per_row(
    admin_db: asyncpg.Pool[Any],
) -> None:
    """A later migration that adds a policy with a bare helper call fails here."""
    left = await admin_db.fetch(
        """
        select tablename, policyname
        from pg_policies
        where schemaname = 'app'
          and (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~ $1
        """,
        BARE_CALL,
    )
    assert [(r["tablename"], r["policyname"]) for r in left] == []


async def test_the_wrapped_form_is_actually_in_use(admin_db: asyncpg.Pool[Any]) -> None:
    wrapped = await admin_db.fetchval(
        r"""
        select count(*)
        from pg_policies
        where schemaname = 'app'
          and (coalesce(qual, '') || ' ' || coalesce(with_check, ''))
              ~ 'SELECT app\.(is_staff|is_admin|is_active)\(\)'
        """
    )
    assert wrapped >= 50
