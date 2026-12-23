-- AI practice: fixes from the security review.
--
-- 1. Model calls are counted in the database, per session and per person per
--    day, BEFORE each request is sent to a provider. A person can no longer
--    make the academy pay for requests that give them nothing: once too many
--    of their requests have produced no stored question or feedback, further
--    ones are refused (WZ701) without calling the provider.
-- 2. A daily use is given back only for a session that never sent a request.
-- 3. The number of sessions a person can start in a day is bounded even when
--    uses are given back.
-- 4. Feedback cannot be stored on a session older than 3 hours.
-- 5. The academy-wide number of requests per provider, model and day lives
--    here, so a restart or a second API process does not reset it.
--
-- The two counters are kept in tables of their own, away from app.ai_sessions
-- and app.ai_usage, on purpose. The API claims a call in a short transaction
-- of its own, so the count is kept whatever happens to the request that asked
-- for it. That transaction must not wait for rows the request itself holds
-- (it has locked its app.ai_usage row and may not have committed its session
-- yet), so it touches neither.
--
-- State errors: WZ701 (the caller's allowance for today is used up) and WZ702
-- (the session is not active), as in the AI practice migration.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
-- One row per session that has asked for a model call. No foreign key to
-- app.ai_sessions: the first call of an interview is claimed before the
-- session is committed.
create table if not exists app.ai_call_counts (
  session_id uuid primary key,
  user_id uuid not null references app.profiles (id) on delete cascade,
  day date not null,
  calls integer not null default 0 check (calls >= 0),
  updated_at timestamptz not null default now()
);

create index if not exists ai_call_counts_user_day_idx on app.ai_call_counts (user_id, day);

-- Requests sent to one provider and model on one India day, by everybody.
create table if not exists app.ai_provider_usage (
  provider text not null check (provider ~ '^[a-z][a-z0-9_-]{1,39}$'),
  model text not null check (char_length(model) between 1 and 80),
  day date not null,
  requests integer not null check (requests >= 0),
  primary key (provider, model, day)
);

-- ---------------------------------------------------------------------------
-- Model calls
-- ---------------------------------------------------------------------------
-- Counts one model call for the caller's session and returns the session's
-- count. Call it before every request to a provider, in a transaction of its
-- own, and send nothing if it raises.
--
-- "Wasted" calls are those that did not end as a stored question or as the
-- feedback of a finished session. A session may waste 8; a person may waste
-- 16 in a day across all sessions. Staff are held to the same numbers.
--   42501  AI practice is not open to the caller     22023  no session id
--   P0002  the session or its count belongs to someone else
--   WZ701  the allowance is used up
create or replace function app.claim_ai_model_call(p_session_id uuid) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  c_session_waste constant integer := 8;
  c_day_waste constant integer := 16;
  v_user uuid := app.current_user_id();
  v_owner uuid;
  v_questions integer;
  v_calls integer;
  v_waste integer;
begin
  if v_user is null or not app.is_active() or not app.feature_allowed('ai_practice') then
    raise exception 'AI practice is not available to this account' using errcode = '42501';
  end if;
  if p_session_id is null then
    raise exception 'a session is required' using errcode = '22023';
  end if;

  -- Not the lock app.start_ai_session takes: the request that asked for this
  -- call is still holding that one.
  perform pg_advisory_xact_lock(hashtextextended('app.ai.calls:' || v_user::text, 0));

  select s.user_id, s.turn_count - s.student_turns into v_owner, v_questions
  from app.ai_sessions s where s.id = p_session_id;
  if found and v_owner <> v_user then
    raise exception 'session not found' using errcode = 'P0002';
  end if;
  select c.user_id, c.calls into v_owner, v_calls
  from app.ai_call_counts c where c.session_id = p_session_id;
  if found and v_owner <> v_user then
    raise exception 'session not found' using errcode = 'P0002';
  end if;

  if coalesce(v_calls, 0) - coalesce(v_questions, 0) >= c_session_waste then
    raise exception 'too many model calls for this session' using errcode = 'WZ701';
  end if;

  select coalesce(sum(
           c.calls - coalesce(s.turn_count - s.student_turns
                              + case when s.status = 'finished' then 1 else 0 end, 0)), 0)
  into v_waste
  from app.ai_call_counts c
  left join app.ai_sessions s on s.id = c.session_id
  where c.user_id = v_user and c.day = app.today();
  if v_waste >= c_day_waste then
    raise exception 'too many model calls today' using errcode = 'WZ701';
  end if;

  insert into app.ai_call_counts as c (session_id, user_id, day, calls)
  values (p_session_id, v_user, app.today(), 1)
  on conflict (session_id) do update set calls = c.calls + 1, updated_at = now()
  returning c.calls into v_calls;
  return v_calls;
end
$$;

-- Takes back one counted call of the caller's session: for a request the
-- provider turned away as "too many requests", which cost nothing.
--   42501  not signed in or blocked
create or replace function app.release_ai_model_call(p_session_id uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
begin
  if v_user is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  update app.ai_call_counts c set calls = c.calls - 1, updated_at = now()
  where c.session_id = p_session_id and c.user_id = v_user and c.calls > 0;
end
$$;

-- Takes one of today's requests to this provider and model, for the whole
-- academy. Atomic: under any number of parallel calls no more than
-- p_daily_cap succeed in one India day. Returns false when the day is used
-- up, and then nothing is counted.
--   42501  AI practice is not open to the caller     22023  bad provider or model name
create or replace function app.claim_ai_provider_request(
  p_provider text, p_model text, p_daily_cap integer
) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_model text := btrim(coalesce(p_model, ''));
  v_count integer;
begin
  if app.current_user_id() is null or not app.is_active()
     or not app.feature_allowed('ai_practice') then
    raise exception 'AI practice is not available to this account' using errcode = '42501';
  end if;
  if p_provider is null or p_provider !~ '^[a-z][a-z0-9_-]{1,39}$'
     or char_length(v_model) not between 1 and 80 then
    raise exception 'invalid provider or model name' using errcode = '22023';
  end if;
  if coalesce(p_daily_cap, 0) <= 0 then
    return false;
  end if;
  insert into app.ai_provider_usage as u (provider, model, day, requests)
  values (p_provider, v_model, app.today(), 1)
  on conflict (provider, model, day)
  do update set requests = u.requests + 1 where u.requests < p_daily_cap
  returning u.requests into v_count;
  return v_count is not null;
end
$$;

-- ---------------------------------------------------------------------------
-- Daily limit: also bounds how many sessions can be started in a day
-- ---------------------------------------------------------------------------
-- As before, and: a student who has already started 20 sessions more than the
-- daily limit today (possible only when uses were given back) is refused, so
-- the table cannot be filled with abandoned sessions.
--   42501  AI practice is not open to the caller     22023  no kind
--   WZ701  today's limit is used up
create or replace function app.claim_ai_use(p_kind app.ai_kind) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  c_extra_sessions constant integer := 20;
  v_user uuid := app.current_user_id();
  v_limit integer;
  v_count integer;
  v_started integer;
begin
  if v_user is null or not app.is_active() or not app.feature_allowed('ai_practice') then
    raise exception 'AI practice is not available to this account' using errcode = '42501';
  end if;
  if p_kind is null then
    raise exception 'the kind of practice is required' using errcode = '22023';
  end if;
  v_limit := case when app.is_staff() then 2147483647 else app.ai_daily_limit(p_kind) end;
  if not app.is_staff() then
    select count(*) into v_started from app.ai_sessions s
    where s.user_id = v_user and s.kind = p_kind
      and s.started_at >= now() - interval '2 days'
      and (s.started_at at time zone 'Asia/Kolkata')::date = app.today();
    if v_started >= v_limit + c_extra_sessions then
      raise exception 'too many sessions started today' using errcode = 'WZ701';
    end if;
  end if;
  if v_limit > 0 then
    insert into app.ai_usage as u (user_id, day, kind, count)
    values (v_user, app.today(), p_kind, 1)
    on conflict (user_id, day, kind)
    do update set count = u.count + 1 where u.count < v_limit
    returning u.count into v_count;
  end if;
  if v_count is null then
    raise exception 'today''s limit for this practice is used up' using errcode = 'WZ701';
  end if;
  return v_count;
end
$$;

-- ---------------------------------------------------------------------------
-- Finish: not on a session older than 3 hours
-- ---------------------------------------------------------------------------
-- As before, with the same age limit app.add_ai_turn applies.
--   42501  not signed in or blocked       P0002  not the caller's session
--   22023  feedback is not an object of at most 20000 characters
--   WZ702  the session is not active (finished, abandoned, or over 3 hours old)
--   WZ704  the student has not answered anything
create or replace function app.finish_ai_session(
  p_session_id uuid, p_feedback jsonb, p_provider text default null, p_model text default null
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_row app.ai_sessions%rowtype;
begin
  v_row := app.ai_session_for_caller(p_session_id);
  if p_feedback is null or jsonb_typeof(p_feedback) <> 'object'
     or char_length(p_feedback::text) > 20000 then
    raise exception 'feedback must be an object of at most 20000 characters'
      using errcode = '22023';
  end if;
  if (p_provider is not null and p_provider !~ '^[a-z][a-z0-9_-]{1,39}$')
     or char_length(coalesce(p_model, '')) > 80 then
    raise exception 'invalid provider or model name' using errcode = '22023';
  end if;
  if v_row.status <> 'active' or v_row.started_at < now() - interval '3 hours' then
    raise exception 'the session is not active' using errcode = 'WZ702';
  end if;
  if v_row.student_turns = 0 then
    raise exception 'there is no answer to give feedback on' using errcode = 'WZ704';
  end if;
  update app.ai_sessions s
  set status = 'finished', finished_at = now(), feedback = p_feedback,
      provider = coalesce(p_provider, s.provider),
      model = coalesce(nullif(btrim(coalesce(p_model, '')), ''), s.model)
  where s.id = p_session_id;
end
$$;

-- ---------------------------------------------------------------------------
-- Abandon: a use comes back only for a session that never reached a provider
-- ---------------------------------------------------------------------------
-- As before, and p_refund is honoured only when no model call is counted for
-- the session (see app.claim_ai_model_call). Returns true when a use was
-- given back.
--   42501  not signed in or blocked       P0002  not the caller's session
create or replace function app.abandon_ai_session(p_session_id uuid, p_refund boolean default false)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_row app.ai_sessions%rowtype;
begin
  v_row := app.ai_session_for_caller(p_session_id);
  if v_row.status <> 'active' then
    return false;
  end if;
  update app.ai_sessions s set status = 'abandoned', finished_at = now()
  where s.id = p_session_id;
  if coalesce(p_refund, false) and v_row.student_turns = 0
     and (v_row.started_at at time zone 'Asia/Kolkata')::date = app.today()
     and not exists (select 1 from app.ai_call_counts c
                     where c.session_id = p_session_id and c.calls > 0) then
    update app.ai_usage u set count = u.count - 1
    where u.user_id = v_row.user_id and u.day = app.today() and u.kind = v_row.kind
      and u.count > 0;
    return found;
  end if;
  return false;
end
$$;

-- ---------------------------------------------------------------------------
-- Row-level security and privileges
-- ---------------------------------------------------------------------------
-- Both tables are written and read only by the functions above. The API role
-- gets no privilege on them; the policies exist so the tables are visibly
-- closed.
alter table app.ai_call_counts enable row level security;
alter table app.ai_provider_usage enable row level security;

drop policy if exists ai_call_counts_nobody on app.ai_call_counts;
create policy ai_call_counts_nobody on app.ai_call_counts for select to wingz_api
  using (false);

drop policy if exists ai_provider_usage_nobody on app.ai_provider_usage;
create policy ai_provider_usage_nobody on app.ai_provider_usage for select to wingz_api
  using (false);

revoke all on app.ai_call_counts, app.ai_provider_usage from public;
revoke all on app.ai_call_counts, app.ai_provider_usage from wingz_api;

-- Only the functions that are new here are named: the replaced ones keep the
-- privileges they had, and nothing an earlier migration closed is reopened.
revoke all on function
  app.claim_ai_model_call(uuid),
  app.release_ai_model_call(uuid),
  app.claim_ai_provider_request(text, text, integer)
from public;
grant execute on function
  app.claim_ai_model_call(uuid),
  app.release_ai_model_call(uuid),
  app.claim_ai_provider_request(text, text, integer)
to wingz_api;

-- Supabase's browser-facing roles get nothing in this schema.
do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on app.ai_call_counts, app.ai_provider_usage from %I', r);
      execute format(
        'revoke all on function app.claim_ai_model_call(uuid), '
        'app.release_ai_model_call(uuid), '
        'app.claim_ai_provider_request(text, text, integer) from %I', r);
    end if;
  end loop;
end
$$;
