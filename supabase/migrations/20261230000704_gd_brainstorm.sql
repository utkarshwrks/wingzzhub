-- Client features, phase 2: GD brainstorming with the bot.
--
-- A student picks a published GD topic, writes a point of view and gets an AI
-- review grounded in the trainer's notes. They may answer or revise twice
-- more in the same session. What is protected here, not in the API:
--   * Sessions and turns are readable by their owner only, and written only
--     by functions.
--   * A session has at most three turns and each turn is reviewed once, so a
--     session can never make more than three AI calls.
--   * The weekly limit counts sessions that got a review. A session whose
--     review never came back (the provider failed) is not counted, and is
--     cleared when the student starts again.
--   * Trainer notes stay unreadable by students in their table. They reach
--     the AI through app.gd_review_context, for the caller's own open turn.
--   * The topic list here is every published topic. Phase 1 lets a student
--     read a topic row only while it is on a live notice board; that policy
--     is unchanged, and this list is its own function behind its own feature.

insert into app.feature_access (feature_key, title, mode, sort_order) values
  ('gd_brainstorm', 'GD brainstorming', 'enrolled', 190)
on conflict (feature_key) do nothing;

insert into app.settings (key, value, min_value, max_value, unit, description) values
  ('gd_sessions_per_week', 2, 0, 50, 'sessions',
   'GD brainstorming sessions a student may have with the bot in a week (Monday to Sunday).')
on conflict (key) do nothing;

create table app.gd_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app.profiles (id) on delete cascade,
  -- kept when a topic is deleted, so "My GD notes" still reads
  topic_id uuid references app.gd_topics (id) on delete set null,
  topic_title text not null check (char_length(topic_title) between 1 and 200),
  week_start date not null,
  created_at timestamptz not null default now()
);
create index gd_sessions_mine on app.gd_sessions (user_id, created_at desc);
create index gd_sessions_topic on app.gd_sessions (topic_id);

create table app.gd_turns (
  session_id uuid not null references app.gd_sessions (id) on delete cascade,
  turn_no integer not null check (turn_no between 1 and 3),
  user_id uuid not null references app.profiles (id) on delete cascade,
  point text not null check (char_length(point) between 50 and 2000),
  -- the checked reply; null until the AI has answered
  review jsonb check (review is null
                      or (jsonb_typeof(review) = 'object' and pg_column_size(review) < 30000)),
  provider text not null default '' check (char_length(provider) <= 40),
  model text not null default '' check (char_length(model) <= 100),
  prompt_version text not null default '' check (char_length(prompt_version) <= 40),
  chunk_ids uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  primary key (session_id, turn_no),
  constraint gd_turns_reviewed check ((review is null) = (reviewed_at is null))
);
create index gd_turns_mine on app.gd_turns (user_id);

-- Internal. The caller's own session, locked, or P0002.
create or replace function app.own_gd_session(p_session uuid) returns app.gd_sessions
language plpgsql set search_path = ''
as $$
declare
  v_row app.gd_sessions%rowtype;
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  if app.current_user_id() is null or not app.is_active()
     or not app.feature_allowed('gd_brainstorm') then
    raise exception 'GD brainstorming is not available' using errcode = '42501';
  end if;
  select s.* into v_row from app.gd_sessions s
  where s.id = p_session and s.user_id = app.current_user_id() for update;
  if not found then
    raise exception 'session not found' using errcode = 'P0002';
  end if;
  return v_row;
end
$$;

-- Internal. Sessions of this user this week that got at least one review.
create or replace function app.gd_sessions_used(p_user uuid) returns integer
language sql stable set search_path = ''
as $$
  select count(*)::integer from app.gd_sessions s
  where s.user_id = p_user and s.week_start = app.week_start(app.today())
    and exists (select 1 from app.gd_turns t
                where t.session_id = s.id and t.review is not null)
$$;

-- Published GD topics for the caller, this week's notice board topics first,
-- with how many sessions they have used this week.
--   42501 GD brainstorming is not open to the caller
create or replace function app.gd_topics_for_me(p_limit integer default 50, p_offset integer default 0)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
begin
  if v_user is null or not app.is_active() or not app.feature_allowed('gd_brainstorm') then
    raise exception 'GD brainstorming is not available' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 100 or p_offset is null or p_offset < 0 then
    raise exception 'limit (1 to 100) and offset are required' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'total', (select count(*) from app.gd_topics t where t.is_published),
    'sessions_this_week', app.gd_sessions_used(v_user),
    'weekly_limit', app.setting_int('gd_sessions_per_week'),
    'items', coalesce((
      select jsonb_agg(x.item order by x.this_week desc, x.created_at desc, x.id)
      from (
        select w.this_week, t.created_at, t.id, jsonb_build_object(
          'id', t.id, 'title', t.title, 'category', t.category, 'background', t.background,
          'this_week', w.this_week) as item
        from app.gd_topics t
        cross join lateral (
          select exists (
            select 1 from app.notice_board_gd_topics g
            join app.notice_boards b on b.id = g.board_id
            where g.topic_id = t.id and b.is_published
              and b.week_start = app.week_start(app.today())) as this_week) w
        where t.is_published
        order by w.this_week desc, t.created_at desc, t.id
        limit p_limit offset p_offset
      ) x), '[]'::jsonb));
end
$$;

-- Starts a session with the student's first point of view.
--   42501 not open to the caller        P0002 no such published topic
--   22023 the point is not 50 to 2,000 characters
--   WZ921 this week's sessions are used up
create or replace function app.start_gd_session(p_topic uuid, p_point text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_title text;
  v_point text := btrim(coalesce(p_point, ''));
  v_id uuid;
begin
  if v_user is null or not app.is_active() or not app.feature_allowed('gd_brainstorm') then
    raise exception 'GD brainstorming is not available' using errcode = '42501';
  end if;
  select t.title into v_title from app.gd_topics t where t.id = p_topic and t.is_published;
  if not found then
    raise exception 'topic not found' using errcode = 'P0002';
  end if;
  if char_length(v_point) not between 50 and 2000 then
    raise exception 'write 50 to 2,000 characters' using errcode = '22023';
  end if;
  -- one start at a time per student, so the weekly count cannot be overshot
  perform pg_advisory_xact_lock(hashtextextended('app.gd:' || v_user::text, 0));
  if app.gd_sessions_used(v_user) >= app.setting_int('gd_sessions_per_week') then
    raise exception 'this week''s sessions are used up' using errcode = 'WZ921';
  end if;
  -- A session that never got a review is not kept.
  delete from app.gd_sessions s
  where s.user_id = v_user
    and not exists (select 1 from app.gd_turns t
                    where t.session_id = s.id and t.review is not null);
  insert into app.gd_sessions (user_id, topic_id, topic_title, week_start)
  values (v_user, p_topic, v_title, app.week_start(app.today()))
  returning id into v_id;
  insert into app.gd_turns (session_id, turn_no, user_id, point) values (v_id, 1, v_user, v_point);
  return v_id;
end
$$;

-- Adds the student's next answer or revision to a session, or replaces one
-- that is still waiting for its review. Returns the turn number.
--   P0002 not the caller's session      22023 the point is not 50 to 2,000 characters
--   WZ922 the session already has its three turns
create or replace function app.add_gd_turn(p_session uuid, p_point text) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_session app.gd_sessions%rowtype := app.own_gd_session(p_session);
  v_point text := btrim(coalesce(p_point, ''));
  v_last app.gd_turns%rowtype;
begin
  if char_length(v_point) not between 50 and 2000 then
    raise exception 'write 50 to 2,000 characters' using errcode = '22023';
  end if;
  select t.* into v_last from app.gd_turns t
  where t.session_id = p_session order by t.turn_no desc limit 1;
  if v_last.review is null then
    update app.gd_turns t set point = v_point, created_at = now()
    where t.session_id = p_session and t.turn_no = v_last.turn_no;
    return v_last.turn_no;
  end if;
  if v_last.turn_no >= 3 then
    raise exception 'the session is complete' using errcode = 'WZ922';
  end if;
  insert into app.gd_turns (session_id, turn_no, user_id, point)
  values (p_session, v_last.turn_no + 1, v_session.user_id, v_point);
  return v_last.turn_no + 1;
end
$$;

-- Internal. A session as the API returns it.
create or replace function app.gd_session_json(p_session app.gd_sessions) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_session.id, 'topic_id', p_session.topic_id, 'topic_title', p_session.topic_title,
    'created_at', p_session.created_at,
    'turns', coalesce((
      select jsonb_agg(jsonb_build_object(
               'turn_no', t.turn_no, 'point', t.point, 'review', t.review,
               'created_at', t.created_at, 'reviewed_at', t.reviewed_at) order by t.turn_no)
      from app.gd_turns t where t.session_id = p_session.id), '[]'::jsonb),
    'max_turns', 3)
$$;

-- One of the caller's sessions with its turns and reviews.
create or replace function app.gd_session_detail(p_session uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
begin
  return app.gd_session_json(app.own_gd_session(p_session));
end
$$;

-- "My GD notes": the caller's sessions, newest first.
create or replace function app.my_gd_sessions(p_limit integer default 50, p_offset integer default 0)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
begin
  if v_user is null or not app.is_active() or not app.feature_allowed('gd_brainstorm') then
    raise exception 'GD brainstorming is not available' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 100 or p_offset is null or p_offset < 0 then
    raise exception 'limit (1 to 100) and offset are required' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'total', (select count(*) from app.gd_sessions s where s.user_id = v_user),
    'items', coalesce((
      select jsonb_agg(x.item order by x.created_at desc, x.id)
      from (
        select s.created_at, s.id, jsonb_build_object(
          'id', s.id, 'topic_id', s.topic_id, 'topic_title', s.topic_title,
          'created_at', s.created_at,
          'turns', (select count(*) from app.gd_turns t where t.session_id = s.id),
          'reviews', (select count(*) from app.gd_turns t
                      where t.session_id = s.id and t.review is not null),
          'validity', (select (t.review -> 'validity' ->> 'score')::integer from app.gd_turns t
                       where t.session_id = s.id and t.review is not null
                       order by t.turn_no desc limit 1),
          'effectiveness', (select (t.review -> 'effectiveness' ->> 'score')::integer
                            from app.gd_turns t
                            where t.session_id = s.id and t.review is not null
                            order by t.turn_no desc limit 1)) as item
        from app.gd_sessions s
        where s.user_id = v_user
        order by s.created_at desc, s.id
        limit p_limit offset p_offset
      ) x), '[]'::jsonb));
end
$$;

-- What the AI is given for the turn that is waiting for its review: the
-- topic, the trainer's notes for it, and what was said so far. Returns
-- {"pending": false} when every turn is reviewed. The session stays locked
-- for the transaction, so two requests cannot both ask the model.
--   P0002 not the caller's session, or its topic is gone or no longer published
create or replace function app.gd_review_context(p_session uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_session app.gd_sessions%rowtype := app.own_gd_session(p_session);
  v_turn app.gd_turns%rowtype;
  v_context jsonb;
begin
  select t.* into v_turn from app.gd_turns t
  where t.session_id = p_session and t.review is null order by t.turn_no limit 1;
  if not found then
    return jsonb_build_object('pending', false);
  end if;
  select jsonb_build_object(
    'pending', true, 'turn_no', v_turn.turn_no, 'point', v_turn.point,
    'topic_id', g.id, 'title', g.title, 'category', g.category, 'background', g.background,
    'arguments_for', coalesce(n.arguments_for, ''),
    'arguments_against', coalesce(n.arguments_against, ''),
    'facts', coalesce(n.facts, ''),
    'earlier', coalesce((
      select jsonb_agg(jsonb_build_object(
               'point', t.point,
               'question', coalesce(t.review ->> 'follow_up_question', t.review ->> 'next_step', ''))
               order by t.turn_no)
      from app.gd_turns t where t.session_id = p_session and t.turn_no < v_turn.turn_no), '[]'::jsonb))
  into v_context
  from app.gd_topics g left join app.gd_topic_notes n on n.topic_id = g.id
  where g.id = v_session.topic_id and g.is_published;
  if v_context is null then
    raise exception 'topic not found' using errcode = 'P0002';
  end if;
  return v_context;
end
$$;

-- Trainer notes of other GD topics that are close to the waiting point of view.
-- The search text is the stored point, read here.
create or replace function app.gd_related_notes(
  p_session uuid, p_embedding real[], p_model text, p_version integer, p_min_similarity real
) returns table (chunk_id uuid, title text, body text, score real)
language plpgsql security definer set search_path = ''
as $$
declare
  v_session app.gd_sessions%rowtype := app.own_gd_session(p_session);
  v_point text;
begin
  select t.point into v_point from app.gd_turns t
  where t.session_id = p_session and t.review is null order by t.turn_no limit 1;
  if v_point is null then
    return;
  end if;
  return query
  select s.chunk_id, s.title, s.body, s.score
  from app.search_chunks_core(
         v_point, p_embedding, p_model, p_version, array['gd_topic'], array['staff'],
         null, v_session.topic_id, 3, p_min_similarity) s
  order by s.score desc, s.chunk_id;
end
$$;

-- Keeps the checked review of a turn. Once per turn: a turn that has a review
-- keeps it. Returns the session.
create or replace function app.store_gd_review(
  p_session uuid, p_turn integer, p_review jsonb, p_provider text, p_model text,
  p_prompt_version text, p_chunk_ids uuid[]
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_session app.gd_sessions%rowtype := app.own_gd_session(p_session);
begin
  if p_review is null or jsonb_typeof(p_review) <> 'object' then
    raise exception 'the review is not valid' using errcode = '22023';
  end if;
  update app.gd_turns t
  set review = p_review, reviewed_at = now(), provider = left(coalesce(p_provider, ''), 40),
      model = left(coalesce(p_model, ''), 100),
      prompt_version = left(coalesce(p_prompt_version, ''), 40),
      chunk_ids = coalesce(p_chunk_ids[1:50], '{}')
  where t.session_id = p_session and t.turn_no = p_turn and t.review is null;
  return app.gd_session_json(v_session);
end
$$;

-- Staff: how much the bot is used. Counts only.
create or replace function app.gd_brainstorm_counts()
returns table (topic_id uuid, sessions bigint, reviews bigint, average_validity numeric,
               average_effectiveness numeric)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  return query
  select s.topic_id, count(distinct s.id), count(t.review),
         round(avg((t.review -> 'validity' ->> 'score')::numeric), 1),
         round(avg((t.review -> 'effectiveness' ->> 'score')::numeric), 1)
  from app.gd_sessions s
  join app.gd_turns t on t.session_id = s.id and t.review is not null
  where s.topic_id is not null
  group by s.topic_id;
end
$$;

alter table app.gd_sessions enable row level security;
alter table app.gd_turns enable row level security;

-- Owner only: not even staff read what a student wrote to the bot.
create policy gd_sessions_select on app.gd_sessions for select to wingz_api
  using (user_id = (select app.current_user_id()));
create policy gd_turns_select on app.gd_turns for select to wingz_api
  using (user_id = (select app.current_user_id()));

revoke all on all tables in schema app from public;
revoke all on all functions in schema app from public;
grant select on app.gd_sessions, app.gd_turns to wingz_api;
grant execute on all functions in schema app to wingz_api;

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
