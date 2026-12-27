# Client features: rules

These rules govern the client feature work, built in three phases. Phase 1 covers the content sections, the admin panel additions and the vocabulary games. Phase 2 adds the Writing section and GD brainstorming with AI review. Phase 3 adds internships and jobs matched to the student's resume. Phases 2 and 3 depend on this file.

## Rules

1. The code and docs win over this prompt. Names here are suggestions; match the repo. Tell me about every conflict.
2. The browser is public: no secret, access rule, answer key, timer or score is decided there. The API decides and the database checks again.
3. Every new table: schema `app`, row-level security on, deny by default, least-privilege grants to `wingz_api`, policy helpers evaluated once per statement (as in migration `20261226000304`). Students read only their own rows and rows published to them.
4. Rules that can race (one attempt, limits, counts) live in database functions and constraints, raise `WZxxx` codes and are mapped in `app/core/errors.py`. Totals are worked out on read, never stored.
5. Routes: `/admin/*` for admins, `/staff/*` for admins and trainers, everything else for the signed-in user through the shared dependencies for role, feature access, enrolment and device. Nothing new works signed out.
6. API conventions: one module per area, no imports between modules, raw SQL with bound parameters, request models reject unknown fields, response models list their fields, lists paginated (max 100), write routes rate limited, `Idempotency-Key` where a double tap would create a duplicate.
7. Staff content has draft and published states, and students see published only. Every staff write goes to the audit log. Only admins delete.
8. All text is stored and shown as plain text: no HTML, no `dangerouslySetInnerHTML`, no markdown library. External links must be `https`, validated on the server and opened in a new tab. Do not loosen the Content Security Policy.
9. Each feature gets its own row in `app.feature_access`, is checked with `app.feature_allowed()`, appears in `/admin/features`, and shows in navigation only when allowed.
10. Web: pages are gated on the server (`requireAdmin()` or `requireStaff()` on staff screens, with the guard test still passing), use the components and tokens in `docs/DESIGN.md`, work at 360 px wide with 44 px touch targets, pass the contrast and axe checks in both themes, and have loading, empty and `LoadProblem` states. New sections go in the existing navigation and More sheet without adding phone tab-bar items.
11. Performance: student pages stay inside the 170 kB JavaScript budget with no admin code. Aim for one database round trip per read screen. Add no runtime dependency unless a phase prompt names it or I approve it.
12. Never edit a committed migration. Never weaken or delete an existing test or security control. Do not change existing behaviour unless a phase prompt says so.
13. No fake data in the interface and no TODO stubs.
14. Never touch the production Supabase project. Do not push, merge or deploy, and do not apply migrations to a hosted database, without asking me.
15. For anything not covered, choose what exposes less data and keeps more on the server, note it in your report and continue.
16. Done, for every feature, means: a migration with SQL tests for each policy and function; an API with tests for the normal path and every rule; attack tests (signed out, wrong role, feature off, not enrolled, blocked student, another student's rows); student and staff screens with unit tests; feature access, navigation, settings and audit wiring; `openapi.json` and the web types regenerated; demo data in `content/demo` and `seed_demo`; and docs updated (`ARCHITECTURE.md`, `SECURITY.md`, `ADMIN_GUIDE.md`, `DECISIONS.md`, `PROGRESS.md`, `DEMO_DATA.md` and the overview).
17. At the end of a phase, pass from `apps/api`: `uv run ruff check .`, `uv run mypy`, `uv run pytest`, `uv run python -m scripts.export_openapi`, `uv run python -m scripts.seed_demo lint`; and from `apps/web`: `pnpm api:types`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:e2e`. Review your work as an attacker would against `docs/SECURITY.md` and fix everything Medium or higher. Then report: what you built, migrations, routes, features and their default modes, test counts before and after, JavaScript size of each new student page, choices you made, anything unfinished, and what I must do by hand. Then stop.
