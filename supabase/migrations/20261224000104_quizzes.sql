-- Phase 2, weekly quiz: server-side start, timing, autosave and scoring.
--
-- The rules, all enforced here and not in the browser:
--   * one attempt per student per quiz (unique constraint from Phase 1);
--   * the clock starts on the server and the deadline is fixed at that moment:
--     least(start + duration, quiz closing time);
--   * answers are saved one at a time while the attempt is running and before
--     the deadline, so a refresh loses nothing;
--   * the score is worked out in the database from the saved answers; the
--     browser never sends a score and never receives an answer key;
--   * an attempt nobody submitted is closed after its deadline with whatever
--     was saved.
--
-- State errors:  WZ001 the quiz has not opened yet
--                WZ002 the quiz has closed
--                WZ003 the attempt has already been submitted
--                WZ004 the attempt's deadline has passed
--                WZ005 the attempt has not been submitted yet
--                WZ006 the quiz already has attempts

-- A quiz belongs to a course and, optionally, to one level. Null = all levels.
alter table app.quizzes alter column level drop not null;
alter table app.quizzes alter column level drop default;

alter table app.quiz_attempts add column if not exists deadline_at timestamptz;
alter table app.quiz_attempts add column if not exists auto_submitted boolean not null default false;
alter table app.quiz_attempt_answers add column if not exists saved_at timestamptz not null default now();

update app.quiz_attempts a
set deadline_at = least(a.started_at + make_interval(mins => q.duration_minutes), q.ends_at)
from app.quizzes q
where q.id = a.quiz_id and a.deadline_at is null;

alter table app.quiz_attempts alter column deadline_at set not null;

create index if not exists quiz_attempts_open_idx on app.quiz_attempts (deadline_at)
  where submitted_at is null;
create index if not exists quiz_attempts_user_idx on app.quiz_attempts (user_id, started_at desc);
create index if not exists quizzes_closed_idx on app.quizzes (ends_at desc) where is_published;

-- ---------------------------------------------------------------------------
-- Timing
-- ---------------------------------------------------------------------------
create or replace function app.quiz_deadline(p_quiz_id uuid, p_started_at timestamptz)
returns timestamptz
language sql stable security definer set search_path = ''
as $$
  select least(p_started_at + make_interval(mins => q.duration_minutes), q.ends_at)
  from app.quizzes q where q.id = p_quiz_id
$$;

-- Whatever inserts an attempt, the start time and deadline are the server's.
-- A direct insert by the API role cannot back-date or extend an attempt, and
-- cannot open one after the quiz has closed.
create or replace function app.quiz_attempts_stamp() returns trigger
language plpgsql set search_path = ''
as $$
declare
  v_deadline timestamptz;
begin
  if current_user = 'wingz_api' then
    new.started_at := now();
    new.auto_submitted := false;
    v_deadline := app.quiz_deadline(new.quiz_id, new.started_at);
    if v_deadline is not null and v_deadline <= new.started_at then
      raise exception 'the quiz has closed' using errcode = 'WZ002';
    end if;
    new.deadline_at := coalesce(v_deadline, new.started_at);
  elsif new.deadline_at is null then
    new.deadline_at := coalesce(app.quiz_deadline(new.quiz_id, new.started_at), new.started_at);
  end if;
  return new;
end
$$;

drop trigger if exists quiz_attempts_stamp on app.quiz_attempts;
create trigger quiz_attempts_stamp before insert on app.quiz_attempts
  for each row execute function app.quiz_attempts_stamp();

-- ---------------------------------------------------------------------------
-- Question and key validation
-- ---------------------------------------------------------------------------
create or replace function app.quiz_questions_check() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (
    select 1 from jsonb_array_elements(new.options) o
    where jsonb_typeof(o) <> 'string' or char_length(btrim(o #>> '{}')) not between 1 and 500
  ) then
    raise exception 'every option must be text of 1 to 500 characters' using errcode = '22023';
  end if;
  if tg_op = 'UPDATE' and exists (
    select 1 from app.quiz_answer_keys k
    where k.question_id = new.id and k.correct_index >= jsonb_array_length(new.options)
  ) then
    raise exception 'the correct answer would no longer be one of the options'
      using errcode = '22023';
  end if;
  return new;
end
$$;

drop trigger if exists quiz_questions_check on app.quiz_questions;
create trigger quiz_questions_check before insert or update of options on app.quiz_questions
  for each row execute function app.quiz_questions_check();

create or replace function app.quiz_answer_keys_check() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.correct_index >= (
    select jsonb_array_length(q.options) from app.quiz_questions q where q.id = new.question_id
  ) then
    raise exception 'the correct answer must be one of the options' using errcode = '22023';
  end if;
  return new;
end
$$;

drop trigger if exists quiz_answer_keys_check on app.quiz_answer_keys;
create trigger quiz_answer_keys_check before insert or update on app.quiz_answer_keys
  for each row execute function app.quiz_answer_keys_check();

-- ---------------------------------------------------------------------------
-- Policies: answers are written only by app.save_quiz_answer.
-- ---------------------------------------------------------------------------
-- The Phase 1 insert policy let a student write answers straight into the
-- table with no deadline check. It is removed; the function below is the only
-- way in.
drop policy if exists quiz_attempt_answers_insert on app.quiz_attempt_answers;

drop policy if exists quiz_attempt_answers_select on app.quiz_attempt_answers;
create policy quiz_attempt_answers_select on app.quiz_attempt_answers for select to wingz_api
  using (
    app.is_staff() or (
      app.is_active() and exists (
        select 1 from app.quiz_attempts a
        where a.id = attempt_id and a.user_id = app.current_user_id()
      )
    )
  );

-- ---------------------------------------------------------------------------
-- Scoring
-- ---------------------------------------------------------------------------
-- Internal: closes one attempt and scores what was saved. Time taken never
-- exceeds the deadline. SECURITY INVOKER on purpose: called from the SECURITY
-- DEFINER functions below it runs as their owner; called by the API role
-- directly it refuses.
create or replace function app.finalize_quiz_attempt(p_attempt_id uuid) returns void
language plpgsql set search_path = ''
as $$
declare
  v_att app.quiz_attempts%rowtype;
  v_end timestamptz;
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  select a.* into v_att from app.quiz_attempts a where a.id = p_attempt_id for update;
  if not found or v_att.submitted_at is not null then
    return;
  end if;
  v_end := least(now(), v_att.deadline_at);

  update app.quiz_attempts a
  set submitted_at = v_end,
      auto_submitted = now() > v_att.deadline_at,
      time_seconds = greatest(0, floor(extract(epoch from v_end - v_att.started_at)))::integer,
      total = (select count(*) from app.quiz_questions q where q.quiz_id = v_att.quiz_id)::integer,
      score = (
        select count(*)
        from app.quiz_attempt_answers ans
        join app.quiz_questions q on q.id = ans.question_id and q.quiz_id = v_att.quiz_id
        join app.quiz_answer_keys k on k.question_id = ans.question_id
        where ans.attempt_id = v_att.id and ans.selected_index = k.correct_index
      )::integer
  where a.id = v_att.id;
end
$$;

-- Internal: closes every attempt whose deadline has passed (of one quiz, or
-- of all). At most 500 per call. SECURITY INVOKER, like the function above.
create or replace function app.finalize_overdue_attempts(p_quiz_id uuid) returns integer
language plpgsql set search_path = ''
as $$
declare
  r record;
  v_count integer := 0;
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  for r in
    select a.id from app.quiz_attempts a
    where a.submitted_at is null and a.deadline_at < now()
      and (p_quiz_id is null or a.quiz_id = p_quiz_id)
    order by a.deadline_at
    limit 500
    for update skip locked
  loop
    perform app.finalize_quiz_attempt(r.id);
    v_count := v_count + 1;
  end loop;
  return v_count;
end
$$;

-- Closes overdue attempts. Safe for any signed-in caller: it only does what
-- the deadline already decided. The results and leaderboard functions call
-- the internal version themselves; this is for a housekeeping route.
create or replace function app.close_overdue_attempts(p_quiz_id uuid default null) returns integer
language plpgsql security definer set search_path = ''
as $$
begin
  if not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  return app.finalize_overdue_attempts(p_quiz_id);
end
$$;

-- ---------------------------------------------------------------------------
-- Student flow
-- ---------------------------------------------------------------------------
-- Starts the caller's attempt, or returns the one they already have (a
-- refresh, a second tab, a double tap). If that attempt ran out of time it is
-- closed and scored first. remaining_seconds is 0 once submitted.
--   P0002  no such quiz (or not published, for a student)
--   42501  the quiz feature or the course is not open to the caller
--   WZ001  not open yet (staff may start early to preview)
--   WZ002  closed, and the caller never started
create or replace function app.start_quiz(p_quiz_id uuid)
returns table (
  attempt_id uuid,
  started_at timestamptz,
  deadline_at timestamptz,
  submitted_at timestamptz,
  remaining_seconds integer,
  is_new boolean
)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_user uuid := app.current_user_id();
  v_staff boolean := app.is_staff();
  v_quiz app.quizzes%rowtype;
  v_att app.quiz_attempts%rowtype;
  v_new boolean := false;
begin
  if v_user is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  select q.* into v_quiz from app.quizzes q where q.id = p_quiz_id;
  if not found or (not v_staff and not v_quiz.is_published) then
    raise exception 'quiz not found' using errcode = 'P0002';
  end if;
  if not v_staff
     and not (app.feature_allowed('quiz') and app.has_course_access(v_quiz.course_id)) then
    raise exception 'this quiz is not open to you' using errcode = '42501';
  end if;

  select a.* into v_att from app.quiz_attempts a
  where a.quiz_id = p_quiz_id and a.user_id = v_user for update;

  if not found then
    if now() < v_quiz.starts_at and not v_staff then
      raise exception 'the quiz has not opened yet' using errcode = 'WZ001';
    end if;
    if now() >= v_quiz.ends_at then
      raise exception 'the quiz has closed' using errcode = 'WZ002';
    end if;
    insert into app.quiz_attempts (quiz_id, user_id, started_at, deadline_at)
    values (p_quiz_id, v_user, now(), app.quiz_deadline(p_quiz_id, now()))
    on conflict (quiz_id, user_id) do nothing;
    v_new := found;
    select a.* into v_att from app.quiz_attempts a
    where a.quiz_id = p_quiz_id and a.user_id = v_user for update;
  end if;

  if v_att.submitted_at is null and now() > v_att.deadline_at then
    perform app.finalize_quiz_attempt(v_att.id);
    select a.* into v_att from app.quiz_attempts a where a.id = v_att.id;
  end if;

  return query select
    v_att.id, v_att.started_at, v_att.deadline_at, v_att.submitted_at,
    case when v_att.submitted_at is not null then 0
         else greatest(0, floor(extract(epoch from v_att.deadline_at - now())))::integer end,
    v_new;
end
$$;

-- Autosave of one answer. p_selected_index null clears the answer.
--   P0002  not the caller's attempt
--   WZ003  already submitted          WZ004  deadline passed
--   22023  the question is not part of this quiz, or the index is not an option
create or replace function app.save_quiz_answer(
  p_attempt_id uuid, p_question_id uuid, p_selected_index integer
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_att app.quiz_attempts%rowtype;
  v_options integer;
begin
  if v_user is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  select a.* into v_att from app.quiz_attempts a
  where a.id = p_attempt_id and a.user_id = v_user for update;
  if not found then
    raise exception 'attempt not found' using errcode = 'P0002';
  end if;
  if v_att.submitted_at is not null then
    raise exception 'the attempt has been submitted' using errcode = 'WZ003';
  end if;
  if now() > v_att.deadline_at then
    raise exception 'time is up' using errcode = 'WZ004';
  end if;

  select jsonb_array_length(q.options) into v_options
  from app.quiz_questions q where q.id = p_question_id and q.quiz_id = v_att.quiz_id;
  if not found then
    raise exception 'the question is not part of this quiz' using errcode = '22023';
  end if;

  if p_selected_index is null then
    delete from app.quiz_attempt_answers ans
    where ans.attempt_id = p_attempt_id and ans.question_id = p_question_id;
    return;
  end if;
  if p_selected_index < 0 or p_selected_index >= v_options then
    raise exception 'that is not one of the options' using errcode = '22023';
  end if;

  insert into app.quiz_attempt_answers as ans (attempt_id, question_id, selected_index)
  values (p_attempt_id, p_question_id, p_selected_index::smallint)
  on conflict (attempt_id, question_id) do update
    set selected_index = excluded.selected_index, saved_at = now();
end
$$;

-- Submits the caller's attempt and returns the result. Calling it again
-- returns the same result. Calling it after the deadline scores what was
-- saved in time and reports auto_submitted = true.
create or replace function app.submit_quiz(p_attempt_id uuid)
returns table (
  score integer, total integer, time_seconds integer,
  submitted_at timestamptz, auto_submitted boolean
)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_user uuid := app.current_user_id();
begin
  if v_user is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not exists (
    select 1 from app.quiz_attempts a where a.id = p_attempt_id and a.user_id = v_user
  ) then
    raise exception 'attempt not found' using errcode = 'P0002';
  end if;
  perform app.finalize_quiz_attempt(p_attempt_id);
  return query
  select a.score, a.total, a.time_seconds, a.submitted_at, a.auto_submitted
  from app.quiz_attempts a where a.id = p_attempt_id;
end
$$;

-- The questions of an attempt with what was chosen and whether it was right.
--   the student who owns it: only after submitting (WZ005 before). The correct
--     option and the explanation stay null until the quiz itself has closed,
--     so a student who finishes early cannot pass the key to one who has not
--     started; is_correct is always filled.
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
         coalesce(ans.selected_index = k.correct_index, false),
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
-- Staff
-- ---------------------------------------------------------------------------
-- Bulk paste. p_questions is a JSON array of
--   {"prompt": text, "options": [text, ...2 to 6], "correct_index": int, "explanation": text?}
-- Questions are appended after the existing ones, in the order given. With
-- p_replace the existing questions are removed first, which is refused (WZ006)
-- once anybody has started the quiz. All or nothing. Returns how many were added.
create or replace function app.add_quiz_questions(
  p_quiz_id uuid, p_questions jsonb, p_replace boolean default false
) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_item jsonb;
  v_n integer := 0;
  v_pos integer;
  v_qid uuid;
  v_index integer;
begin
  if not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  perform 1 from app.quizzes q where q.id = p_quiz_id for update;
  if not found then
    raise exception 'quiz not found' using errcode = 'P0002';
  end if;
  if p_questions is null or jsonb_typeof(p_questions) <> 'array'
     or jsonb_array_length(p_questions) not between 1 and 200 then
    raise exception 'between 1 and 200 questions are required' using errcode = '22023';
  end if;

  if coalesce(p_replace, false) then
    if exists (select 1 from app.quiz_attempts a where a.quiz_id = p_quiz_id) then
      raise exception 'the quiz already has attempts' using errcode = 'WZ006';
    end if;
    delete from app.quiz_questions q where q.quiz_id = p_quiz_id;
  end if;

  select coalesce(max(q.position), 0) into v_pos from app.quiz_questions q where q.quiz_id = p_quiz_id;

  for v_item in select e from jsonb_array_elements(p_questions) as t (e) loop
    v_n := v_n + 1;
    if jsonb_typeof(v_item) <> 'object'
       or jsonb_typeof(v_item -> 'prompt') is distinct from 'string'
       or char_length(btrim(v_item ->> 'prompt')) not between 1 and 2000
       or jsonb_typeof(v_item -> 'options') is distinct from 'array'
       or jsonb_array_length(v_item -> 'options') not between 2 and 6
       or jsonb_typeof(v_item -> 'correct_index') is distinct from 'number'
       or (v_item ->> 'correct_index') !~ '^[0-9]$'
       or (v_item ? 'explanation'
           and jsonb_typeof(v_item -> 'explanation') not in ('string', 'null')) then
      raise exception 'question % is not valid', v_n using errcode = '22023';
    end if;
    v_index := (v_item ->> 'correct_index')::integer;
    if v_index >= jsonb_array_length(v_item -> 'options') then
      raise exception 'question %: the correct answer is not one of the options', v_n
        using errcode = '22023';
    end if;

    insert into app.quiz_questions (quiz_id, position, prompt, options)
    values (p_quiz_id, v_pos + v_n, btrim(v_item ->> 'prompt'), v_item -> 'options')
    returning id into v_qid;
    insert into app.quiz_answer_keys (question_id, correct_index, explanation)
    values (v_qid, v_index::smallint, nullif(left(btrim(v_item ->> 'explanation'), 2000), ''));
  end loop;
  return v_n;
end
$$;

-- Recomputes the score of every submitted attempt, after a key was corrected.
-- Returns how many attempts were rescored.
create or replace function app.rescore_quiz(p_quiz_id uuid) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_count integer;
begin
  if not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  update app.quiz_attempts a
  set total = (select count(*) from app.quiz_questions q where q.quiz_id = a.quiz_id)::integer,
      score = (
        select count(*)
        from app.quiz_attempt_answers ans
        join app.quiz_questions q on q.id = ans.question_id and q.quiz_id = a.quiz_id
        join app.quiz_answer_keys k on k.question_id = ans.question_id
        where ans.attempt_id = a.id and ans.selected_index = k.correct_index
      )::integer
  where a.quiz_id = p_quiz_id and a.submitted_at is not null;
  get diagnostics v_count = row_count;
  return v_count;
end
$$;

-- Results for the admin screen and the export: every student attempt, ranked
-- by score, then by the faster time. Attempts still running come last with a
-- null rank. Attempts made by staff (previews) are left out. Overdue attempts
-- are closed first.
create or replace function app.quiz_results(p_quiz_id uuid)
returns table (
  rank bigint, attempt_id uuid, user_id uuid, full_name text, email text, phone text,
  score integer, total integer, time_seconds integer,
  started_at timestamptz, submitted_at timestamptz, auto_submitted boolean
)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  if not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  if not exists (select 1 from app.quizzes q where q.id = p_quiz_id) then
    raise exception 'quiz not found' using errcode = 'P0002';
  end if;
  perform app.finalize_overdue_attempts(p_quiz_id);

  return query
  select case when a.submitted_at is not null then
           rank() over (partition by a.submitted_at is not null
                        order by a.score desc, a.time_seconds asc)
         end,
         a.id, a.user_id, p.full_name, p.email, p.phone,
         a.score, a.total, a.time_seconds, a.started_at, a.submitted_at, a.auto_submitted
  from app.quiz_attempts a
  join app.profiles p on p.id = a.user_id
  where a.quiz_id = p_quiz_id and p.role not in ('admin', 'trainer')
  order by (a.submitted_at is null), a.score desc, a.time_seconds asc, a.submitted_at asc, a.id;
end
$$;

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to wingz_api;
