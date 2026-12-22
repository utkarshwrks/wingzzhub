-- Phase 3, row-level security and privileges. Runs last and repeats the
-- Phase 1 rules for everything added since, so a table or function added by
-- an earlier Phase 3 migration cannot be left open by mistake.
--
-- As before: policies exist only for wingz_api, the API sets the caller per
-- transaction, and the helper functions decide. A table with no write policy
-- (or no write grant) is written only by the functions of this schema.

do $$
declare
  t record;
begin
  for t in select tablename from pg_tables where schemaname = 'app' loop
    execute format('alter table app.%I enable row level security', t.tablename);
  end loop;
end
$$;

-- settings: anyone signed in may read the numbers; app.set_setting writes ------
drop policy if exists settings_select on app.settings;
create policy settings_select on app.settings for select to wingz_api
  using (app.is_active());

-- service keys: nobody. The policy exists so the table is visibly closed -------
drop policy if exists service_keys_nobody on app.service_keys;
create policy service_keys_nobody on app.service_keys for select to wingz_api
  using (false);

-- email outbox: admins read; rows are written by functions only ----------------
drop policy if exists email_outbox_select on app.email_outbox;
create policy email_outbox_select on app.email_outbox for select to wingz_api
  using (app.is_admin());

-- trainer profiles: the trainer's own row, or an admin. Students never: the
-- meeting link reaches them only through app.my_bookings ------------------------
drop policy if exists trainer_profiles_select on app.trainer_profiles;
create policy trainer_profiles_select on app.trainer_profiles for select to wingz_api
  using (app.is_admin() or (app.is_staff() and user_id = app.current_user_id()));
drop policy if exists trainer_profiles_insert on app.trainer_profiles;
create policy trainer_profiles_insert on app.trainer_profiles for insert to wingz_api
  with check (app.is_admin() or (app.is_staff() and user_id = app.current_user_id()));
drop policy if exists trainer_profiles_update on app.trainer_profiles;
create policy trainer_profiles_update on app.trainer_profiles for update to wingz_api
  using (app.is_admin() or (app.is_staff() and user_id = app.current_user_id()))
  with check (app.is_admin() or (app.is_staff() and user_id = app.current_user_id()));
drop policy if exists trainer_profiles_delete on app.trainer_profiles;
create policy trainer_profiles_delete on app.trainer_profiles for delete to wingz_api
  using (app.is_admin());

-- availability and exceptions: the trainer's own, or an admin --------------------
drop policy if exists trainer_availability_all on app.trainer_availability;
create policy trainer_availability_all on app.trainer_availability for all to wingz_api
  using (app.is_admin() or (app.is_staff() and trainer_id = app.current_user_id()))
  with check (app.is_admin() or (app.is_staff() and trainer_id = app.current_user_id()));

drop policy if exists availability_exceptions_all on app.trainer_availability_exceptions;
create policy availability_exceptions_all on app.trainer_availability_exceptions
  for all to wingz_api
  using (app.is_admin() or (app.is_staff() and trainer_id = app.current_user_id()))
  with check (app.is_admin() or (app.is_staff() and trainer_id = app.current_user_id()));

-- bookings: the student's own, the trainer's own, admins all. Read only -------
drop policy if exists bookings_select on app.bookings;
create policy bookings_select on app.bookings for select to wingz_api
  using (
    app.is_admin()
    or (student_id = app.current_user_id() and app.is_active())
    or (app.is_staff() and trainer_id = app.current_user_id())
  );

-- companies, rounds, questions: students see approved rows only ----------------
drop policy if exists companies_select on app.companies;
create policy companies_select on app.companies for select to wingz_api
  using (app.is_staff() or (status = 'approved' and app.feature_allowed('companies')));
drop policy if exists companies_insert on app.companies;
create policy companies_insert on app.companies for insert to wingz_api
  with check (app.is_staff());
drop policy if exists companies_update on app.companies;
create policy companies_update on app.companies for update to wingz_api
  using (app.is_staff()) with check (app.is_staff());
drop policy if exists companies_delete on app.companies;
create policy companies_delete on app.companies for delete to wingz_api
  using (app.is_admin());

drop policy if exists company_rounds_select on app.company_rounds;
create policy company_rounds_select on app.company_rounds for select to wingz_api
  using (
    app.is_staff()
    or (status = 'approved' and app.company_is_approved(company_id)
        and app.feature_allowed('companies'))
  );
drop policy if exists company_rounds_insert on app.company_rounds;
create policy company_rounds_insert on app.company_rounds for insert to wingz_api
  with check (app.is_staff());
drop policy if exists company_rounds_update on app.company_rounds;
create policy company_rounds_update on app.company_rounds for update to wingz_api
  using (app.is_staff()) with check (app.is_staff());
drop policy if exists company_rounds_delete on app.company_rounds;
create policy company_rounds_delete on app.company_rounds for delete to wingz_api
  using (app.is_admin());

drop policy if exists questions_select on app.questions;
create policy questions_select on app.questions for select to wingz_api
  using (
    app.is_staff()
    or (status = 'approved'
        and (company_id is null or app.company_is_approved(company_id))
        and app.feature_allowed('question_bank'))
  );
drop policy if exists questions_insert on app.questions;
create policy questions_insert on app.questions for insert to wingz_api
  with check (app.is_staff());
drop policy if exists questions_update on app.questions;
create policy questions_update on app.questions for update to wingz_api
  using (app.is_staff()) with check (app.is_staff());
drop policy if exists questions_delete on app.questions;
create policy questions_delete on app.questions for delete to wingz_api
  using (app.is_admin());

-- question progress: your own; written by the functions ------------------------
drop policy if exists question_progress_select on app.question_progress;
create policy question_progress_select on app.question_progress for select to wingz_api
  using (app.is_admin() or (user_id = app.current_user_id() and app.is_active()));

-- AI practice: your own; admins may read. Written by the functions ---------------
drop policy if exists ai_sessions_select on app.ai_sessions;
create policy ai_sessions_select on app.ai_sessions for select to wingz_api
  using (app.is_admin() or (user_id = app.current_user_id() and app.is_active()));

drop policy if exists ai_turns_select on app.ai_turns;
create policy ai_turns_select on app.ai_turns for select to wingz_api
  using (
    app.is_admin()
    or (app.is_active() and exists (
          select 1 from app.ai_sessions s
          where s.id = session_id and s.user_id = app.current_user_id()))
  );

drop policy if exists ai_usage_select on app.ai_usage;
create policy ai_usage_select on app.ai_usage for select to wingz_api
  using (app.is_admin() or (user_id = app.current_user_id() and app.is_active()));

-- extempore topics: staff manage; students get one from the function -----------
drop policy if exists extempore_topics_select on app.extempore_topics;
create policy extempore_topics_select on app.extempore_topics for select to wingz_api
  using (app.is_staff());
drop policy if exists extempore_topics_insert on app.extempore_topics;
create policy extempore_topics_insert on app.extempore_topics for insert to wingz_api
  with check (app.is_staff());
drop policy if exists extempore_topics_update on app.extempore_topics;
create policy extempore_topics_update on app.extempore_topics for update to wingz_api
  using (app.is_staff()) with check (app.is_staff());
drop policy if exists extempore_topics_delete on app.extempore_topics;
create policy extempore_topics_delete on app.extempore_topics for delete to wingz_api
  using (app.is_admin());

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
revoke all on all tables in schema app from public;
revoke all on all functions in schema app from public;

revoke all on
  app.settings, app.service_keys, app.email_outbox, app.trainer_profiles,
  app.trainer_availability, app.trainer_availability_exceptions, app.bookings,
  app.companies, app.company_rounds, app.questions, app.question_progress,
  app.ai_sessions, app.ai_turns, app.ai_usage, app.extempore_topics
from wingz_api;

-- Read only: every row is written by a function of this schema.
grant select on
  app.settings, app.email_outbox, app.bookings, app.question_progress,
  app.ai_sessions, app.ai_turns, app.ai_usage
to wingz_api;
-- Written by staff through the API, inside the policies above.
grant select, insert, update, delete on
  app.trainer_profiles, app.trainer_availability, app.trainer_availability_exceptions,
  app.companies, app.company_rounds, app.questions, app.extempore_topics
to wingz_api;
-- app.service_keys: nothing at all.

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
