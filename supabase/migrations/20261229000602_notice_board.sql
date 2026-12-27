-- Client features, phase 1: the notice board ("topics of the week").
--
-- One board per week. A week starts on Monday, India time. A board holds
-- 1 to 5 GD topics, 1 to 5 reading sets and 10 to 30 words from the banks.
-- Staff prepare it as a draft, also for weeks to come, and publish it in one
-- transaction: every part must already be published.
--
-- Students never select these tables. app.notice_board() is their window: it
-- returns a published board whose week has begun, and only its published
-- parts. The weekly vocabulary is the one place a student reads the word bank
-- as a list.
--
-- State errors:  WZ811 the board is not ready to be published

insert into app.feature_access (feature_key, title, mode, sort_order) values
  ('notice_board', 'Notice board', 'enrolled', 120)
on conflict (feature_key) do nothing;

create or replace function app.week_start(p_day date) returns date
language sql immutable set search_path = ''
as $$
  select date_trunc('week', p_day::timestamp)::date
$$;

create table app.notice_boards (
  id uuid primary key default gen_random_uuid(),
  week_start date not null unique check (extract(isodow from week_start) = 1),
  is_published boolean not null default false,
  published_at timestamptz,
  created_by uuid references app.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger notice_boards_touch before update on app.notice_boards
  for each row execute function app.touch_updated_at();

-- A bank row that is on a board cannot be deleted from under it (restrict).
create table app.notice_board_gd_topics (
  board_id uuid not null references app.notice_boards (id) on delete cascade,
  topic_id uuid not null references app.gd_topics (id) on delete restrict,
  position integer not null check (position between 1 and 5),
  primary key (board_id, topic_id),
  unique (board_id, position)
);

create table app.notice_board_rc_sets (
  board_id uuid not null references app.notice_boards (id) on delete cascade,
  set_id uuid not null references app.practice_sets (id) on delete restrict,
  position integer not null check (position between 1 and 5),
  primary key (board_id, set_id),
  unique (board_id, position)
);

create table app.notice_board_words (
  board_id uuid not null references app.notice_boards (id) on delete cascade,
  word_id uuid not null references app.words (id) on delete restrict,
  position integer not null check (position between 1 and 30),
  primary key (board_id, word_id),
  unique (board_id, position)
);

create index notice_board_gd_topics_topic_idx on app.notice_board_gd_topics (topic_id);
create index notice_board_rc_sets_set_idx on app.notice_board_rc_sets (set_id);
create index notice_board_words_word_idx on app.notice_board_words (word_id);

-- Internal: what stops a board from being published, or null when it is
-- ready. SECURITY INVOKER; called from the functions below.
create or replace function app.notice_board_problem(p_board_id uuid) returns text
language plpgsql stable set search_path = ''
as $$
declare
  v_topics integer;
  v_sets integer;
  v_words integer;
begin
  select count(*) into v_topics from app.notice_board_gd_topics x where x.board_id = p_board_id;
  select count(*) into v_sets from app.notice_board_rc_sets x where x.board_id = p_board_id;
  select count(*) into v_words from app.notice_board_words x where x.board_id = p_board_id;
  if v_topics not between 1 and 5 then
    return 'a board needs 1 to 5 GD topics';
  end if;
  if v_sets not between 1 and 5 then
    return 'a board needs 1 to 5 reading sets';
  end if;
  if v_words not between 10 and 30 then
    return 'a board needs 10 to 30 words';
  end if;
  if exists (select 1 from app.notice_board_gd_topics x
             join app.gd_topics t on t.id = x.topic_id
             where x.board_id = p_board_id and not t.is_published) then
    return 'every GD topic on the board must be published';
  end if;
  if exists (select 1 from app.notice_board_rc_sets x
             join app.practice_sets s on s.id = x.set_id
             where x.board_id = p_board_id and not s.is_published) then
    return 'every reading set on the board must be published';
  end if;
  if exists (select 1 from app.notice_board_words x
             join app.words w on w.id = x.word_id
             where x.board_id = p_board_id and not w.is_published) then
    return 'every word on the board must be published';
  end if;
  return null;
end
$$;

-- Creates the week's board or replaces its contents. The arrays are the
-- wanted order. A draft may be incomplete; a published board must stay ready.
-- Returns the board id.
--   42501  staff only
--   22023  not a Monday, too many items, a repeated id, an unknown id, or a
--          set that is not a reading set
--   WZ811  the board is published and the change would leave it not ready
create or replace function app.save_notice_board(
  p_week_start date, p_topic_ids uuid[], p_set_ids uuid[], p_word_ids uuid[]
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_topics uuid[] := coalesce(p_topic_ids, '{}');
  v_sets uuid[] := coalesce(p_set_ids, '{}');
  v_words uuid[] := coalesce(p_word_ids, '{}');
  v_board app.notice_boards%rowtype;
  v_problem text;
begin
  if not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  if p_week_start is null or extract(isodow from p_week_start) <> 1 then
    raise exception 'a week starts on a Monday' using errcode = '22023';
  end if;
  if p_week_start < app.week_start(app.today()) - 7 * 104
     or p_week_start > app.week_start(app.today()) + 7 * 26 then
    raise exception 'that week is too far away' using errcode = '22023';
  end if;
  if cardinality(v_topics) > 5 or cardinality(v_sets) > 5 or cardinality(v_words) > 30 then
    raise exception 'a board holds at most 5 GD topics, 5 reading sets and 30 words'
      using errcode = '22023';
  end if;
  if (select count(distinct x) from unnest(v_topics) as t (x)) <> cardinality(v_topics)
     or (select count(distinct x) from unnest(v_sets) as t (x)) <> cardinality(v_sets)
     or (select count(distinct x) from unnest(v_words) as t (x)) <> cardinality(v_words) then
    raise exception 'an item can be on the board once' using errcode = '22023';
  end if;
  if (select count(*) from app.gd_topics t where t.id = any (v_topics)) <> cardinality(v_topics)
     or (select count(*) from app.practice_sets s
         where s.id = any (v_sets) and s.kind = 'rc') <> cardinality(v_sets)
     or (select count(*) from app.words w where w.id = any (v_words)) <> cardinality(v_words) then
    raise exception 'every item must be in its bank, and every set a reading set'
      using errcode = '22023';
  end if;

  insert into app.notice_boards (week_start, created_by)
  values (p_week_start, app.current_user_id())
  on conflict (week_start) do nothing;
  select b.* into v_board from app.notice_boards b where b.week_start = p_week_start for update;

  delete from app.notice_board_gd_topics x where x.board_id = v_board.id;
  delete from app.notice_board_rc_sets x where x.board_id = v_board.id;
  delete from app.notice_board_words x where x.board_id = v_board.id;
  insert into app.notice_board_gd_topics (board_id, topic_id, position)
  select v_board.id, o.id, o.ord::integer from unnest(v_topics) with ordinality as o (id, ord);
  insert into app.notice_board_rc_sets (board_id, set_id, position)
  select v_board.id, o.id, o.ord::integer from unnest(v_sets) with ordinality as o (id, ord);
  insert into app.notice_board_words (board_id, word_id, position)
  select v_board.id, o.id, o.ord::integer from unnest(v_words) with ordinality as o (id, ord);
  update app.notice_boards b set updated_at = now() where b.id = v_board.id;

  if v_board.is_published then
    v_problem := app.notice_board_problem(v_board.id);
    if v_problem is not null then
      raise exception '%', v_problem using errcode = 'WZ811';
    end if;
  end if;
  return v_board.id;
end
$$;

-- Publishes or hides a board, in one transaction.
--   42501  staff only     P0002  no such board     WZ811  not ready
create or replace function app.publish_notice_board(p_board_id uuid, p_publish boolean)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_problem text;
begin
  if not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  perform 1 from app.notice_boards b where b.id = p_board_id for update;
  if not found then
    raise exception 'board not found' using errcode = 'P0002';
  end if;
  if coalesce(p_publish, false) then
    -- The parts are locked so none can be hidden between the check and the
    -- publish.
    perform 1 from app.gd_topics t
    where t.id in (select x.topic_id from app.notice_board_gd_topics x where x.board_id = p_board_id)
    for share;
    perform 1 from app.practice_sets s
    where s.id in (select x.set_id from app.notice_board_rc_sets x where x.board_id = p_board_id)
    for share;
    perform 1 from app.words w
    where w.id in (select x.word_id from app.notice_board_words x where x.board_id = p_board_id)
    for share;
    v_problem := app.notice_board_problem(p_board_id);
    if v_problem is not null then
      raise exception '%', v_problem using errcode = 'WZ811';
    end if;
    update app.notice_boards b
    set is_published = true, published_at = coalesce(b.published_at, now())
    where b.id = p_board_id;
  else
    update app.notice_boards b set is_published = false where b.id = p_board_id;
  end if;
  return coalesce(p_publish, false);
end
$$;

-- The published flag is changed only by the function above.
create or replace function app.notice_boards_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user = 'wingz_api' then
    if tg_op = 'INSERT' then
      new.is_published := false;
      new.published_at := null;
    else
      new.is_published := old.is_published;
      new.published_at := old.published_at;
      new.week_start := old.week_start;
    end if;
  end if;
  return new;
end
$$;

create trigger notice_boards_guard before insert or update on app.notice_boards
  for each row execute function app.notice_boards_guard();

-- Is this board one a student may see? Published, and its week has begun.
create or replace function app.notice_board_is_live(p_board_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from app.notice_boards b
    where b.id = p_board_id and b.is_published and b.week_start <= app.week_start(app.today())
  )
$$;

-- A set is open to a student through the CAT corner (a CAT set) or through a
-- live notice board it is on. Replaces the first version, which knew only
-- the CAT corner.
create or replace function app.can_open_practice_set(p_set_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select app.is_staff() or exists (
    select 1 from app.practice_sets s
    where s.id = p_set_id and s.is_published
      and (
        (s.track = 'cat' and app.feature_allowed('cat_corner'))
        or (app.feature_allowed('notice_board') and exists (
              select 1 from app.notice_board_rc_sets x
              where x.set_id = s.id and app.notice_board_is_live(x.board_id)))
      )
  )
$$;

-- The caller's best result on a set, as a percentage, or null.
create or replace function app.my_best_practice_percent(p_set_id uuid) returns integer
language sql stable security definer set search_path = ''
as $$
  select max(round(a.score * 100.0 / a.total))::integer
  from app.practice_attempts a
  where a.set_id = p_set_id and a.user_id = app.current_user_id()
    and a.submitted_at is not null and a.total > 0
$$;

-- The notice board for students: the board of p_week_start (the current week
-- when null), and a page of the weeks that have one, newest first.
--   {"current_week", "week_start", "board": null | {"gd_topics": [...],
--    "rc_sets": [...], "words": [...]}, "weeks": [date, ...], "weeks_total"}
-- A draft, a week still to come and a week with no board all give
-- "board": null. Parts that were hidden after publishing are left out.
--   42501  not signed in, or the notice board is not open to the caller
create or replace function app.notice_board(
  p_week_start date default null, p_limit integer default 12, p_offset integer default 0
) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_current date := app.week_start(app.today());
  v_week date := coalesce(app.week_start(p_week_start), app.week_start(app.today()));
  v_limit integer := least(greatest(coalesce(p_limit, 12), 1), 100);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_board uuid;
begin
  if app.current_user_id() is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not app.feature_allowed('notice_board') then
    raise exception 'the notice board is not open to you' using errcode = '42501';
  end if;
  select b.id into v_board from app.notice_boards b
  where b.week_start = v_week and b.is_published and b.week_start <= v_current;

  return jsonb_build_object(
    'current_week', v_current,
    'week_start', v_week,
    'board', case when v_board is null then null else jsonb_build_object(
      'gd_topics', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', t.id, 'title', t.title, 'category', t.category)
               order by x.position)
        from app.notice_board_gd_topics x
        join app.gd_topics t on t.id = x.topic_id
        where x.board_id = v_board and t.is_published
      ), '[]'::jsonb),
      'rc_sets', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', s.id, 'title', s.title, 'level', s.level, 'track', s.track,
                 'time_limit_minutes', s.time_limit_minutes,
                 'question_count',
                   (select count(*) from app.practice_questions q where q.set_id = s.id),
                 'best_percent', app.my_best_practice_percent(s.id))
               order by x.position)
        from app.notice_board_rc_sets x
        join app.practice_sets s on s.id = x.set_id
        where x.board_id = v_board and s.is_published
      ), '[]'::jsonb),
      'words', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', w.id, 'word', w.word, 'part_of_speech', w.part_of_speech,
                 'meaning', w.meaning, 'example', w.example, 'level', w.level)
               order by x.position)
        from app.notice_board_words x
        join app.words w on w.id = x.word_id
        where x.board_id = v_board and w.is_published
      ), '[]'::jsonb)
    ) end,
    'weeks', coalesce((
      select jsonb_agg(p.week_start order by p.week_start desc)
      from (
        select b.week_start from app.notice_boards b
        where b.is_published and b.week_start <= v_current
        order by b.week_start desc
        limit v_limit offset v_offset
      ) p
    ), '[]'::jsonb),
    'weeks_total', (
      select count(*) from app.notice_boards b
      where b.is_published and b.week_start <= v_current
    )
  );
end
$$;

-- One GD topic, for the student's topic page: only a published topic that is
-- on a live board. Never the trainer notes.
--   42501  not signed in, or the notice board is not open     P0002  not found
create or replace function app.notice_gd_topic(p_topic_id uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if app.current_user_id() is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not app.feature_allowed('notice_board') then
    raise exception 'the notice board is not open to you' using errcode = '42501';
  end if;
  select jsonb_build_object(
           'id', t.id, 'title', t.title, 'category', t.category, 'background', t.background,
           'weeks', (
             select jsonb_agg(b.week_start order by b.week_start desc)
             from app.notice_board_gd_topics x
             join app.notice_boards b on b.id = x.board_id
             where x.topic_id = t.id and app.notice_board_is_live(b.id)))
  into v_result
  from app.gd_topics t
  where t.id = p_topic_id and (t.is_published or app.is_staff())
    and (app.is_staff() or exists (
          select 1 from app.notice_board_gd_topics x
          where x.topic_id = t.id and app.notice_board_is_live(x.board_id)));
  if v_result is null then
    raise exception 'topic not found' using errcode = 'P0002';
  end if;
  return v_result;
end
$$;

-- ---------------------------------------------------------------------------
-- The home page card. The dashboard stays one statement: the function that
-- built it keeps its body under a new name and app.my_dashboard() adds the
-- week's topics to its answer.
-- ---------------------------------------------------------------------------
alter function app.my_dashboard() rename to my_dashboard_progress;

--   "topics_of_week": null when the notice board is not open to the caller or
--   the current week has no published board; otherwise
--   {"week_start", "gd_topics": [{"id", "title"}], "rc_sets": [{"id", "title"}],
--    "word_count"}
create or replace function app.my_dashboard() returns jsonb
language sql stable security definer set search_path = ''
as $$
  select app.my_dashboard_progress() || jsonb_build_object(
    'topics_of_week', (
      select jsonb_build_object(
        'week_start', b.week_start,
        'gd_topics', coalesce((
          select jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title) order by x.position)
          from app.notice_board_gd_topics x
          join app.gd_topics t on t.id = x.topic_id
          where x.board_id = b.id and t.is_published
        ), '[]'::jsonb),
        'rc_sets', coalesce((
          select jsonb_agg(jsonb_build_object('id', s.id, 'title', s.title) order by x.position)
          from app.notice_board_rc_sets x
          join app.practice_sets s on s.id = x.set_id
          where x.board_id = b.id and s.is_published
        ), '[]'::jsonb),
        'word_count', (
          select count(*) from app.notice_board_words x
          join app.words w on w.id = x.word_id
          where x.board_id = b.id and w.is_published))
      from app.notice_boards b
      where b.week_start = app.week_start(app.today()) and b.is_published
        and app.feature_allowed('notice_board')
    )
  )
$$;

-- ---------------------------------------------------------------------------
-- Row-level security: staff read, functions write, admins delete a board.
-- ---------------------------------------------------------------------------
alter table app.notice_boards enable row level security;
alter table app.notice_board_gd_topics enable row level security;
alter table app.notice_board_rc_sets enable row level security;
alter table app.notice_board_words enable row level security;

create policy notice_boards_select on app.notice_boards for select to wingz_api
  using ((select app.is_staff()));
create policy notice_boards_delete on app.notice_boards for delete to wingz_api
  using ((select app.is_admin()));
create policy notice_board_gd_topics_select on app.notice_board_gd_topics for select to wingz_api
  using ((select app.is_staff()));
create policy notice_board_rc_sets_select on app.notice_board_rc_sets for select to wingz_api
  using ((select app.is_staff()));
create policy notice_board_words_select on app.notice_board_words for select to wingz_api
  using ((select app.is_staff()));

revoke all on all tables in schema app from public;
revoke all on all functions in schema app from public;

grant select, delete on app.notice_boards to wingz_api;
grant select on app.notice_board_gd_topics, app.notice_board_rc_sets, app.notice_board_words
  to wingz_api;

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
