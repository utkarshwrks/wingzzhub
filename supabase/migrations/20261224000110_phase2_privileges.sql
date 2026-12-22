-- Phase 2, privileges. Runs last and repeats the Phase 1 rules for everything
-- added since, so a table or function added by an earlier Phase 2 migration
-- cannot be left open by mistake.

-- Row-level security on every table, deny by default.
do $$
declare
  t record;
begin
  for t in select tablename from pg_tables where schemaname = 'app' loop
    execute format('alter table app.%I enable row level security', t.tablename);
  end loop;
end
$$;

revoke all on all tables in schema app from public;
revoke all on all functions in schema app from public;

-- Tables the API role only reads; their rows are written by functions.
revoke insert, update, delete on app.uploads, app.upload_rules from wingz_api;
grant select on app.uploads, app.upload_rules to wingz_api;
-- Progress is the caller's own; there is nothing to delete.
revoke delete on app.asset_progress from wingz_api;
grant select, insert, update on app.asset_progress to wingz_api;
-- Quiz answers are written only by app.save_quiz_answer.
revoke insert, update, delete on app.quiz_attempt_answers from wingz_api;

grant execute on all functions in schema app to wingz_api;

-- Supabase's browser-facing roles get nothing in this schema.
do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on all tables in schema app from %I', r);
      execute format('revoke all on all functions in schema app from %I', r);
    end if;
  end loop;
end
$$;
