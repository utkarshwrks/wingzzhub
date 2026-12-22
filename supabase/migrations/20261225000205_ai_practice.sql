-- Phase 3, AI practice: mock interview and extempore.
--
-- One feature key, 'ai_practice', opens both tools. It stays 'coming_soon'
-- until a provider key is configured.
--
-- A session is a row; what was said is one row per turn, with the speaking
-- time and word count of the student's turns (for pace). Nothing personal is
-- kept here beyond the user id: no name, phone or email is copied into a
-- session or a turn, so the API can send a session's turns to the model
-- without sending who the student is.
--
-- The daily limit is stored in the database (app.ai_usage, one row per
-- student, India calendar day and kind) and taken with a single atomic
-- statement, so parallel requests cannot start more sessions than allowed.
-- Rows are written only by the functions below.
--
-- State errors:
--   WZ701 today's limit for this kind of practice is used up
--   WZ702 the session is not active (finished, abandoned, or over 3 hours old)
--   WZ703 the session has reached its turn limit
--   WZ704 there is no answer to give feedback on

do $$
begin
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'app' and t.typname = 'ai_kind') then
    create type app.ai_kind as enum ('mock_interview', 'extempore');
  end if;
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'app' and t.typname = 'ai_status') then
    create type app.ai_status as enum ('active', 'finished', 'abandoned');
  end if;
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'app' and t.typname = 'ai_speaker') then
    create type app.ai_speaker as enum ('interviewer', 'student');
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- Extempore topics
-- ---------------------------------------------------------------------------
create table if not exists app.extempore_topics (
  id uuid primary key default gen_random_uuid(),
  topic text not null check (char_length(topic) between 5 and 200),
  difficulty app.difficulty not null default 'medium',
  is_active boolean not null default true,
  created_by uuid references app.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists extempore_topics_topic_key on app.extempore_topics (lower(topic));

drop trigger if exists extempore_topics_touch on app.extempore_topics;
create trigger extempore_topics_touch before update on app.extempore_topics
  for each row execute function app.touch_updated_at();

insert into app.extempore_topics (topic, difficulty)
select v.topic, v.difficulty::app.difficulty
from (values
  ('My favourite teacher and what I learned from them', 'easy'),
  ('A book or film that changed how I think', 'easy'),
  ('How I spend a perfect Sunday', 'easy'),
  ('The best advice I have ever received', 'easy'),
  ('A skill I want to learn this year', 'easy'),
  ('My home town and what makes it special', 'easy'),
  ('A festival meal I look forward to', 'easy'),
  ('Why I chose my field of study', 'easy'),
  ('The person I admire most in my family', 'easy'),
  ('A journey I will never forget', 'easy'),
  ('My daily routine and one thing I would change', 'easy'),
  ('A sport or game I enjoy and why', 'easy'),
  ('The mobile app I use most and why', 'easy'),
  ('What a good friend means to me', 'easy'),
  ('Online classes or classroom learning: which works better?', 'medium'),
  ('Should students work part-time while studying?', 'medium'),
  ('Is social media making us more connected or more alone?', 'medium'),
  ('Marks versus skills: what matters more in getting a job?', 'medium'),
  ('How to manage time during exams', 'medium'),
  ('Why teamwork matters at the workplace', 'medium'),
  ('The advantages and disadvantages of working from home', 'medium'),
  ('Should coding be taught in every school?', 'medium'),
  ('How smartphones have changed the way we study', 'medium'),
  ('City life or village life: which would you choose?', 'medium'),
  ('The importance of reading in the age of short videos', 'medium'),
  ('How to handle failure and start again', 'medium'),
  ('Is it better to be a specialist or a generalist?', 'medium'),
  ('What makes a good leader in a college project?', 'medium'),
  ('Public transport versus owning a vehicle', 'medium'),
  ('Why communication skills matter as much as technical skills', 'medium'),
  ('How to prepare for a first job interview', 'medium'),
  ('The habit that has helped me the most', 'medium'),
  ('Will artificial intelligence create more jobs than it replaces?', 'hard'),
  ('Should companies hire for attitude and train for skill?', 'hard'),
  ('Is a college degree still necessary for a successful career?', 'hard'),
  ('How should a team deal with a member who does not contribute?', 'hard'),
  ('Does competition bring out the best in students?', 'hard'),
  ('Can technology close the gap between rural and urban education?', 'hard'),
  ('Is a start-up a better first job than a large company?', 'hard'),
  ('What should change in how colleges prepare students for work?', 'hard'),
  ('Is success a matter of talent or of hard work?', 'hard'),
  ('How will the way we work change in the next ten years?', 'hard')
) as v (topic, difficulty)
on conflict (lower(topic)) do nothing;

-- ---------------------------------------------------------------------------
-- Sessions and turns
-- ---------------------------------------------------------------------------
-- mock_interview: role_title is required; the company is one of ours
--   (company_id, with its name copied to company_name) or free text, or none.
-- extempore: topic is the text spoken about, copied from the topic table so
--   it survives a later edit.
-- feedback: whatever the API stored at the end, e.g. scores and a comment
--   per criterion. An object of at most 20000 characters.
create table if not exists app.ai_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app.profiles (id) on delete cascade,
  kind app.ai_kind not null,
  role_title text check (role_title is null or char_length(role_title) between 1 and 120),
  company_id uuid references app.companies (id) on delete set null,
  company_name text check (company_name is null or char_length(company_name) between 1 and 120),
  topic_id uuid references app.extempore_topics (id) on delete set null,
  topic text check (topic is null or char_length(topic) between 1 and 200),
  status app.ai_status not null default 'active',
  provider text check (provider is null or provider ~ '^[a-z][a-z0-9_-]{1,39}$'),
  model text check (model is null or char_length(model) between 1 and 80),
  turn_count integer not null default 0 check (turn_count >= 0),
  student_turns integer not null default 0 check (student_turns >= 0),
  feedback jsonb,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  constraint ai_sessions_shape check (case kind
    when 'mock_interview' then role_title is not null and topic is null and topic_id is null
    else topic is not null and role_title is null and company_id is null and company_name is null
  end),
  constraint ai_sessions_feedback_shape
    check (feedback is null
           or (jsonb_typeof(feedback) = 'object' and char_length(feedback::text) <= 20000)),
  constraint ai_sessions_finish_stamped check ((status = 'active') = (finished_at is null))
);

-- "My sessions" by kind, newest first; the one active session of a user.
create index if not exists ai_sessions_user_idx on app.ai_sessions (user_id, started_at desc);
create index if not exists ai_sessions_active_idx on app.ai_sessions (user_id)
  where status = 'active';
create index if not exists ai_sessions_page_idx on app.ai_sessions (started_at desc, id desc);

create table if not exists app.ai_turns (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references app.ai_sessions (id) on delete cascade,
  position integer not null check (position >= 1),
  speaker app.ai_speaker not null,
  content text not null check (char_length(content) between 1 and 4000),
  duration_seconds integer check (duration_seconds is null or duration_seconds between 0 and 3600),
  word_count integer check (word_count is null or word_count between 0 and 4000),
  created_at timestamptz not null default now(),
  unique (session_id, position)
);

-- One row per student, India day and kind.
create table if not exists app.ai_usage (
  user_id uuid not null references app.profiles (id) on delete cascade,
  day date not null,
  kind app.ai_kind not null,
  count integer not null check (count >= 0),
  primary key (user_id, day, kind)
);

-- ---------------------------------------------------------------------------
-- Daily limit
-- ---------------------------------------------------------------------------
create or replace function app.ai_daily_limit(p_kind app.ai_kind) returns integer
language sql stable security definer set search_path = ''
as $$
  select app.setting_int(case p_kind when 'mock_interview' then 'ai_daily_mock_interview'
                                     else 'ai_daily_extempore' end)
$$;

-- Takes one of today's uses of this kind for the caller and returns how many
-- are now used. Atomic: under any number of parallel calls, no more than the
-- limit succeed. Staff are counted but not limited. app.start_ai_session
-- calls this itself; do not call both.
--   42501  AI practice is not open to the caller     22023  no kind
--   WZ701  today's limit is used up
create or replace function app.claim_ai_use(p_kind app.ai_kind) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_limit integer;
  v_count integer;
begin
  if v_user is null or not app.is_active() or not app.feature_allowed('ai_practice') then
    raise exception 'AI practice is not available to this account' using errcode = '42501';
  end if;
  if p_kind is null then
    raise exception 'the kind of practice is required' using errcode = '22023';
  end if;
  v_limit := case when app.is_staff() then 2147483647 else app.ai_daily_limit(p_kind) end;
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

-- Today's use and limit for both kinds, for the caller.
--   42501  not signed in or blocked
create or replace function app.ai_usage_today()
returns table (kind app.ai_kind, used integer, daily_limit integer)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
begin
  if v_user is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  return query
  select k.kind, coalesce(u.count, 0), app.ai_daily_limit(k.kind)
  from unnest(enum_range(null::app.ai_kind)) as k (kind)
  left join app.ai_usage u
    on u.user_id = v_user and u.day = app.today() and u.kind = k.kind
  order by k.kind;
end
$$;

-- A random active topic, avoiding the caller's last five where it can.
--   42501  AI practice is not open to the caller     P0002  there is no active topic
create or replace function app.random_extempore_topic(p_difficulty app.difficulty default null)
returns table (id uuid, topic text, difficulty app.difficulty)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_user uuid := app.current_user_id();
begin
  if v_user is null or not app.is_active() or not app.feature_allowed('ai_practice') then
    raise exception 'AI practice is not available to this account' using errcode = '42501';
  end if;
  return query
  select t.id, t.topic, t.difficulty
  from app.extempore_topics t
  where t.is_active and (p_difficulty is null or t.difficulty = p_difficulty)
  order by t.id in (
             select s.topic_id from app.ai_sessions s
             where s.user_id = v_user and s.kind = 'extempore' and s.topic_id is not null
             order by s.started_at desc limit 5),
           random()
  limit 1;
  if not found then
    raise exception 'no topic is available' using errcode = 'P0002';
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- Sessions
-- ---------------------------------------------------------------------------
-- Internal: the caller's session, locked, or P0002.
create or replace function app.ai_session_for_caller(p_session_id uuid) returns app.ai_sessions
language plpgsql set search_path = ''
as $$
declare
  v_row app.ai_sessions%rowtype;
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  if app.current_user_id() is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  select s.* into v_row from app.ai_sessions s where s.id = p_session_id for update;
  if not found or v_row.user_id <> app.current_user_id() then
    raise exception 'session not found' using errcode = 'P0002';
  end if;
  return v_row;
end
$$;

-- Starts a session for the caller and takes one of today's uses. A session
-- the caller left open is closed as abandoned first, so there is at most one
-- active session per person. Returns the session id.
--   mock_interview: p_role is required. p_company is one of our approved
--     companies, or p_company_name is free text, or neither.
--   extempore: p_topic is a topic id from app.random_extempore_topic.
--   p_provider ('gemini', 'groq') and p_model say what will answer.
--   42501  AI practice is not open to the caller
--   22023  missing or over-long argument, or one that does not fit the kind
--   P0002  the company or topic does not exist (or is not visible to the caller)
--   WZ701  today's limit is used up
create or replace function app.start_ai_session(
  p_kind app.ai_kind,
  p_role text default null,
  p_company uuid default null,
  p_company_name text default null,
  p_topic uuid default null,
  p_provider text default null,
  p_model text default null
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_role text := nullif(btrim(coalesce(p_role, '')), '');
  v_company_name text := nullif(btrim(coalesce(p_company_name, '')), '');
  v_topic text;
  v_id uuid;
begin
  if v_user is null or not app.is_active() or not app.feature_allowed('ai_practice') then
    raise exception 'AI practice is not available to this account' using errcode = '42501';
  end if;
  if p_kind is null then
    raise exception 'the kind of practice is required' using errcode = '22023';
  end if;
  if p_provider is not null and p_provider !~ '^[a-z][a-z0-9_-]{1,39}$' then
    raise exception 'invalid provider name' using errcode = '22023';
  end if;
  if char_length(coalesce(p_model, '')) > 80 then
    raise exception 'invalid model name' using errcode = '22023';
  end if;

  if p_kind = 'mock_interview' then
    if v_role is null or char_length(v_role) > 120 or p_topic is not null then
      raise exception 'a role of 1 to 120 characters is required' using errcode = '22023';
    end if;
    if char_length(coalesce(v_company_name, '')) > 120
       or (p_company is not null and v_company_name is not null) then
      raise exception 'give a company of ours or a company name, not both'
        using errcode = '22023';
    end if;
    if p_company is not null then
      select c.name into v_company_name from app.companies c
      where c.id = p_company and (c.status = 'approved' or app.is_staff());
      if not found then
        raise exception 'company not found' using errcode = 'P0002';
      end if;
    end if;
  else
    if p_topic is null or v_role is not null or p_company is not null
       or v_company_name is not null then
      raise exception 'an extempore session needs a topic and nothing else'
        using errcode = '22023';
    end if;
    select t.topic into v_topic from app.extempore_topics t
    where t.id = p_topic and (t.is_active or app.is_staff());
    if not found then
      raise exception 'topic not found' using errcode = 'P0002';
    end if;
  end if;

  -- One at a time per person: the session left open is closed before the
  -- new one is counted.
  perform pg_advisory_xact_lock(hashtextextended('app.ai:' || v_user::text, 0));
  update app.ai_sessions s set status = 'abandoned', finished_at = now()
  where s.user_id = v_user and s.status = 'active';
  perform app.claim_ai_use(p_kind);

  insert into app.ai_sessions
    (user_id, kind, role_title, company_id, company_name, topic_id, topic, provider, model)
  values (v_user, p_kind, v_role, p_company, v_company_name, p_topic, v_topic,
          p_provider, nullif(btrim(coalesce(p_model, '')), ''))
  returning id into v_id;
  return v_id;
end
$$;

-- Adds what was said to the caller's active session and returns its position
-- (1, 2, 3 ...). A student may give at most app.settings 'ai_max_turns'
-- answers per session, and the interviewer one turn more than that. For a
-- student's turn, p_duration_seconds is how long they spoke (null when
-- typed); the word count is worked out here when not given.
--   42501  not signed in or blocked       P0002  not the caller's session
--   22023  no speaker, text not 1..4000 characters, duration or word count out of range
--   WZ702  the session is not active      WZ703  the turn limit is reached
create or replace function app.add_ai_turn(
  p_session_id uuid, p_speaker app.ai_speaker, p_content text,
  p_duration_seconds integer default null, p_word_count integer default null
) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_row app.ai_sessions%rowtype;
  v_text text := btrim(coalesce(p_content, ''));
  v_max integer;
  v_words integer;
begin
  v_row := app.ai_session_for_caller(p_session_id);
  if p_speaker is null or char_length(v_text) not between 1 and 4000 then
    raise exception 'a speaker and 1 to 4000 characters of text are required'
      using errcode = '22023';
  end if;
  if p_duration_seconds not between 0 and 3600 or p_word_count not between 0 and 4000 then
    raise exception 'duration or word count out of range' using errcode = '22023';
  end if;
  if v_row.status <> 'active' or v_row.started_at < now() - interval '3 hours' then
    raise exception 'the session is not active' using errcode = 'WZ702';
  end if;
  v_max := app.setting_int('ai_max_turns');
  if (p_speaker = 'student' and v_row.student_turns >= v_max)
     or (p_speaker = 'interviewer' and v_row.turn_count - v_row.student_turns >= v_max + 1) then
    raise exception 'the session has reached its turn limit' using errcode = 'WZ703';
  end if;
  if p_speaker = 'student' then
    v_words := coalesce(
      p_word_count, cardinality(regexp_split_to_array(v_text, '\s+')));
  end if;

  insert into app.ai_turns (session_id, position, speaker, content, duration_seconds, word_count)
  values (p_session_id, v_row.turn_count + 1, p_speaker, v_text,
          case when p_speaker = 'student' then p_duration_seconds end, v_words);
  update app.ai_sessions s
  set turn_count = s.turn_count + 1,
      student_turns = s.student_turns + case when p_speaker = 'student' then 1 else 0 end
  where s.id = p_session_id;
  return v_row.turn_count + 1;
end
$$;

-- Closes the caller's active session with the feedback. p_provider and
-- p_model, when given, replace what was recorded at the start (the provider
-- that actually answered).
--   42501  not signed in or blocked       P0002  not the caller's session
--   22023  feedback is not an object of at most 20000 characters
--   WZ702  the session is not active      WZ704  the student has not answered anything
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
  if v_row.status <> 'active' then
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

-- Closes the caller's session without feedback. Does nothing if it is
-- already closed. With p_refund, today's use is given back, but only when the
-- student never answered and the session was started today: for a session
-- that could not begin because the provider was busy. Returns true when a use
-- was given back.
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
     and (v_row.started_at at time zone 'Asia/Kolkata')::date = app.today() then
    update app.ai_usage u set count = u.count - 1
    where u.user_id = v_row.user_id and u.day = app.today() and u.kind = v_row.kind
      and u.count > 0;
    return found;
  end if;
  return false;
end
$$;

-- The caller's own sessions, newest first, with the feedback. The turns of
-- one session are read from app.ai_turns (row-level security shows a person
-- their own).
--   42501  not signed in or blocked       22023  bad page
create or replace function app.my_ai_sessions(
  p_kind app.ai_kind default null, p_limit integer default 20, p_offset integer default 0
)
returns table (
  id uuid, kind app.ai_kind, role_title text, company_id uuid, company_name text, topic text,
  status app.ai_status, turn_count integer, student_turns integer, feedback jsonb,
  started_at timestamptz, finished_at timestamptz
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_user uuid := app.current_user_id();
begin
  if v_user is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  perform app.assert_page(p_limit, p_offset);
  return query
  select s.id, s.kind, s.role_title, s.company_id, s.company_name, s.topic, s.status,
         s.turn_count, s.student_turns, s.feedback, s.started_at, s.finished_at
  from app.ai_sessions s
  where s.user_id = v_user and (p_kind is null or s.kind = p_kind)
  order by s.started_at desc, s.id desc
  limit p_limit offset p_offset;
end
$$;

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to wingz_api;
