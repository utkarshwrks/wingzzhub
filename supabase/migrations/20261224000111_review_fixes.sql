-- Phase 2, fixes from the independent security review.
--
-- Nothing here adds a feature. Each block closes one finding; the tests named
-- in docs/SECURITY.md fail without it.
--
--   1. The "3 pending submissions" limit held only for requests one at a time.
--   2. Legacy Office files (.doc, .ppt, .xls) are no longer accepted.
--   3. A quiz review showed which answers were right before the quiz closed.
--   4. A student could read the questions of an open quiz without starting it.
--   5. Anybody could write any action into the audit log.
--   6. A student could change their own name and phone at the database.
--   7. app.auth_context answered for any account, to any caller.
--   8. The API role could update and delete payments it never needs to.

-- ---------------------------------------------------------------------------
-- 1. Pending-submission limit: count under a lock
-- ---------------------------------------------------------------------------
-- Two requests that arrived together both counted "2 waiting" and both
-- inserted. The lock is per person and kind, and is held until the request's
-- transaction ends, so the second request counts after the first has finished.
create or replace function app.submissions_limit() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.user_id = app.current_user_id() and not app.is_staff() then
    perform pg_advisory_xact_lock(
      hashtextextended('app.submissions:' || new.user_id::text || ':' || new.kind::text, 0));
    if (
      select count(*) from app.submissions s
      where s.user_id = new.user_id and s.kind = new.kind and s.status <> 'reviewed'
    ) >= 3 then
      raise exception 'wait for a review before submitting again' using errcode = 'WZ401';
    end if;
  end if;
  return new;
end
$$;

-- ---------------------------------------------------------------------------
-- 2. Upload rules: no legacy Office containers
-- ---------------------------------------------------------------------------
-- Every OLE file (.doc, .ppt, .xls, but also an .msi installer) starts with
-- the same bytes, and what is inside cannot be told reliably without reading
-- the whole file. They are also the classic carrier of macros. PDF and the
-- zip-based formats (.docx, .pptx, .xlsx), whose contents the API does check,
-- stay.
update app.upload_rules r
set content_types = (
  select array_agg(t.type order by t.ord)
  from unnest(r.content_types) with ordinality as t (type, ord)
  where t.type not in
    ('application/msword', 'application/vnd.ms-powerpoint', 'application/vnd.ms-excel')
)
where r.content_types && array[
  'application/msword', 'application/vnd.ms-powerpoint', 'application/vnd.ms-excel'];

-- ---------------------------------------------------------------------------
-- 3. Quiz review: nothing about the key before the quiz closes
-- ---------------------------------------------------------------------------
-- The questions of an attempt with what was chosen.
--   the student who owns it: only after submitting (WZ005 before). is_correct,
--     the correct option and the explanation all stay null until the quiz
--     itself has closed, so a student who finishes early cannot tell one who
--     has not started which choices were right. Until then they have their
--     score, the total and their own selections.
--   staff: any attempt, everything, at any time.
create or replace function app.quiz_review(p_attempt_id uuid)
returns table (
  question_id uuid, "position" integer, prompt text, options jsonb,
  selected_index smallint, is_correct boolean, correct_index smallint, explanation text
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_user uuid := app.current_user_id();
  v_staff boolean := app.is_staff();
  v_att app.quiz_attempts%rowtype;
  v_reveal boolean;
begin
  if v_user is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  select a.* into v_att from app.quiz_attempts a where a.id = p_attempt_id;
  if not found or not (v_staff or v_att.user_id = v_user) then
    raise exception 'attempt not found' using errcode = 'P0002';
  end if;
  if not v_staff and v_att.submitted_at is null then
    raise exception 'the attempt has not been submitted' using errcode = 'WZ005';
  end if;
  select v_staff or now() >= q.ends_at into v_reveal from app.quizzes q where q.id = v_att.quiz_id;

  return query
  select q.id, q.position, q.prompt, q.options,
         ans.selected_index,
         case when v_reveal then coalesce(ans.selected_index = k.correct_index, false) end,
         case when v_reveal then k.correct_index end,
         case when v_reveal then k.explanation end
  from app.quiz_questions q
  left join app.quiz_answer_keys k on k.question_id = q.id
  left join app.quiz_attempt_answers ans on ans.question_id = q.id and ans.attempt_id = v_att.id
  where q.quiz_id = v_att.quiz_id
  order by q.position;
end
$$;

-- ---------------------------------------------------------------------------
-- 4. Quiz questions: readable only once the caller has started the quiz
-- ---------------------------------------------------------------------------
create or replace function app.has_quiz_attempt(p_quiz_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from app.quiz_attempts a
    where a.quiz_id = p_quiz_id and a.user_id = app.current_user_id()
  )
$$;

-- The quiz list shows how many questions an open quiz has. That is a number,
-- not the questions, so it does not need an attempt. Null when the quiz is not
-- open to the caller.
create or replace function app.quiz_question_count(p_quiz_id uuid) returns integer
language sql stable security definer set search_path = ''
as $$
  select case
    when app.is_staff() or (app.quiz_open_for_caller(p_quiz_id) and app.feature_allowed('quiz'))
    then (select count(*)::integer from app.quiz_questions q where q.quiz_id = p_quiz_id)
  end
$$;

-- Before: any student of the course could read the questions of an open quiz
-- straight from the table, with no attempt and so no clock running. The API
-- never did that (it starts the attempt first); now the database agrees.
drop policy if exists quiz_questions_select on app.quiz_questions;
create policy quiz_questions_select on app.quiz_questions for select to wingz_api
  using (
    app.is_staff()
    or (
      app.quiz_open_for_caller(quiz_id) and app.feature_allowed('quiz')
      and app.has_quiz_attempt(quiz_id)
    )
  );

-- ---------------------------------------------------------------------------
-- 5. Audit log: only the entries a caller can legitimately write
-- ---------------------------------------------------------------------------
-- Staff write the admin actions. Everybody else writes exactly:
--   auth.*            sign-in and password change (app/modules/me.py)
--   profile.updated   a general user changing their own name or phone
-- so a student can no longer plant, say, a 'payment.recorded' entry.
drop policy if exists audit_log_insert on app.audit_log;
create policy audit_log_insert on app.audit_log for insert to wingz_api
  with check (
    actor_id = app.current_user_id()
    and (
      app.is_staff()
      or (app.is_active() and (action like 'auth.%' or action = 'profile.updated'))
    )
  );

-- ---------------------------------------------------------------------------
-- 6. Profiles: a student's name and phone are the academy's to change
-- ---------------------------------------------------------------------------
-- They are printed in the watermark and on the leaderboard. General users and
-- staff may still edit their own. As before, only admins may change the
-- security-relevant columns, and changes made inside SECURITY DEFINER
-- functions (current_user is then the owner, not wingz_api) are trusted.
create or replace function app.profiles_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user <> 'wingz_api' or app.is_admin() then
    return new;
  end if;
  if new.id is distinct from old.id
     or new.role is distinct from old.role
     or new.status is distinct from old.status
     or new.email is distinct from old.email
     or new.must_change_password is distinct from old.must_change_password
     or new.created_by is distinct from old.created_by
     or new.blocked_at is distinct from old.blocked_at
     or new.blocked_reason is distinct from old.blocked_reason then
    raise exception 'only an admin can change this field'
      using errcode = '42501';
  end if;
  if app.current_user_role() = 'student'
     and (new.full_name is distinct from old.full_name
          or new.phone is distinct from old.phone) then
    raise exception 'a student''s name and phone are changed by the academy'
      using errcode = '42501';
  end if;
  return new;
end
$$;

-- ---------------------------------------------------------------------------
-- 7. auth_context: answers only for the caller this transaction is bound to
-- ---------------------------------------------------------------------------
-- It used to return the name, email and phone of whatever id it was given.
-- The API sets app.user_id and calls this in one statement, passing the value
-- it has just set (see app/auth/context.py), so the setting is always in place
-- when the body runs.
create or replace function app.auth_context(p_user_id uuid, p_session_id uuid)
returns table (
  role app.user_role,
  status app.account_status,
  must_change_password boolean,
  full_name text,
  email text,
  phone text,
  session_active boolean
)
language sql stable security definer set search_path = ''
as $$
  select
    p.role,
    p.status,
    p.must_change_password,
    p.full_name,
    p.email,
    p.phone,
    exists (
      select 1
      from auth.sessions s
      where s.id = p_session_id
        and s.user_id = p_user_id
        and (s.not_after is null or s.not_after > now())
    )
  from app.profiles p
  where p.id = p_user_id
    and p_user_id = app.current_user_id()
$$;

-- ---------------------------------------------------------------------------
-- 8. Payments: insert and read only
-- ---------------------------------------------------------------------------
-- A payment is never edited or deleted by the API. Cancelling one goes
-- through app.void_payment, which runs as its owner.
revoke update, delete on app.payments from wingz_api;

-- ---------------------------------------------------------------------------
-- Privileges for the functions added above
-- ---------------------------------------------------------------------------
revoke all on all functions in schema app from public;
grant execute on all functions in schema app to wingz_api;

do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on all functions in schema app from %I', r);
    end if;
  end loop;
end
$$;
