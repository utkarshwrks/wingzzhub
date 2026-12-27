-- Client features, phase 1: Fun Fact, three vocabulary games on the word bank.
--
--   meaning_match  a word and four meanings
--   fill_blank     the example sentence with the word taken out, and four words
--   scramble       the meaning and the word's letters mixed up; type the word
--
-- A round is up to 10 questions and two calls: start (questions, no answers)
-- and submit (every answer -> score, right answers, the word's meaning and
-- example). The answers live in app.game_round_items, which the API role
-- cannot read at all; these functions are the only way in.
--
-- Rules, all decided here:
--   * one unfinished round per person; starting the same game again within
--     30 minutes gives the same round back, anything else closes it unscored
--   * a daily cap on rounds started (setting fun_fact_max_rounds_per_day)
--   * 1 point per right answer, and only the first 5 rounds started in a day
--     (India time) earn points
--   * points, streak, personal best and the weekly top 10 are worked out on
--     read from the rounds; nothing is totalled in a column
--   * these points are their own thing: they never touch quiz rankings
--
-- Errors:  WZ821 not enough words for this game
--          WZ822 no published notice board this week (for "this week's words")
--          WZ823 today's rounds are used up
--          WZ824 the round was closed without being submitted

insert into app.feature_access (feature_key, title, mode, sort_order) values
  ('fun_fact', 'Fun Fact', 'enrolled', 160)
on conflict (feature_key) do nothing;

insert into app.settings (key, value, min_value, max_value, unit, description) values
  ('fun_fact_max_rounds_per_day', 30, 1, 200, 'rounds',
   'Fun Fact rounds a student may start in a day. Only the first 5 earn points.')
on conflict (key) do nothing;

create type app.word_game as enum ('meaning_match', 'fill_blank', 'scramble');
create type app.word_game_mode as enum ('all', 'week');

create table app.game_rounds (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app.profiles (id) on delete cascade,
  game app.word_game not null,
  mode app.word_game_mode not null default 'all',
  -- the India day the round was started on: caps and points go by it
  day date not null,
  started_at timestamptz not null default now(),
  submitted_at timestamptz,
  -- closed by starting another round; scores nothing
  abandoned boolean not null default false,
  score integer,
  total integer not null check (total between 1 and 10),
  check (score is null or score between 0 and total),
  check ((submitted_at is null) = (score is null)),
  check (not abandoned or score = 0)
);

create unique index game_rounds_one_open on app.game_rounds (user_id) where submitted_at is null;
create index game_rounds_user_day_idx on app.game_rounds (user_id, day, started_at);
create index game_rounds_day_idx on app.game_rounds (day) where submitted_at is not null;

create table app.game_round_items (
  round_id uuid not null references app.game_rounds (id) on delete cascade,
  position smallint not null check (position between 1 and 10),
  word_id uuid not null references app.words (id) on delete cascade,
  -- what the student sees: the word, the sentence with a gap, or the meaning
  prompt text not null,
  -- four choices (meaning_match, fill_blank), or the mixed-up letters (scramble)
  options jsonb,
  scrambled text,
  -- the key
  correct_index smallint check (correct_index between 0 and 3),
  answer text not null,
  -- filled in by submit
  given text,
  is_correct boolean,
  primary key (round_id, position),
  check ((options is null) = (correct_index is null)),
  check ((options is null) <> (scrambled is null))
);

create index game_round_items_word_idx on app.game_round_items (word_id);

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create or replace function app.fun_fact_point_rounds() returns integer
language sql immutable set search_path = ''
as $$ select 5 $$;

create or replace function app.fun_fact_round_size() returns integer
language sql immutable set search_path = ''
as $$ select 10 $$;

-- The fewest questions worth calling a round.
create or replace function app.fun_fact_min_questions() returns integer
language sql immutable set search_path = ''
as $$ select 4 $$;

-- The example with the first whole-word use of the word replaced by a gap, or
-- null when the example does not use the word as written.
create or replace function app.word_blank(p_word text, p_example text) returns text
language plpgsql immutable set search_path = ''
as $$
declare
  v_pattern text := '\m' || regexp_replace(p_word, '([^[:alnum:][:space:]])', '\\\1', 'g') || '\M';
begin
  if p_word is null or p_example is null or p_example !~* v_pattern then
    return null;
  end if;
  return regexp_replace(p_example, v_pattern, '_____', 'i');
end
$$;

-- The word's letters in another order, lower case; null when no other order
-- exists ("aaa") or the word is not one run of 4 to 15 letters.
create or replace function app.scramble_word(p_word text) returns text
language plpgsql volatile set search_path = ''
as $$
declare
  v_word text := lower(p_word);
  v_mixed text;
  v_try integer := 0;
begin
  if v_word is null or v_word !~ '^[a-z]{4,15}$' then
    return null;
  end if;
  loop
    select string_agg(ch, '' order by random()) into v_mixed
    from regexp_split_to_table(v_word, '') as ch;
    v_try := v_try + 1;
    exit when v_mixed <> v_word or v_try >= 20;
  end loop;
  return nullif(v_mixed, v_word);
end
$$;

-- May this word be asked in this game?
create or replace function app.word_fits_game(p_game app.word_game, p_word text, p_example text)
returns boolean
language sql immutable set search_path = ''
as $$
  select case p_game
    when 'fill_blank' then app.word_blank(p_word, p_example) is not null
    when 'scramble' then p_word ~ '^[A-Za-z]{4,15}$'
      and lower(p_word) <> repeat(left(lower(p_word), 1), char_length(p_word))
    else true
  end
$$;

-- This week's live notice board, if there is one.
create or replace function app.fun_fact_week_board() returns uuid
language sql stable security definer set search_path = ''
as $$
  select b.id from app.notice_boards b
  where b.week_start = app.week_start(app.today()) and b.is_published
$$;

-- Points per round, worked out on read: the score of a submitted round that
-- was among the first 5 its player started that day, otherwise nothing.
create view app.fun_fact_round_points as
select g.id as round_id, g.user_id, g.day, g.game,
       case when g.submitted_at is not null and not g.abandoned
                 and row_number() over (partition by g.user_id, g.day order by g.started_at, g.id)
                     <= app.fun_fact_point_rounds()
            then g.score else 0 end as points
from app.game_rounds g;

-- A round as the player sees it before submitting: no answers.
-- Internal: SECURITY INVOKER on purpose (refuses the API role).
create or replace function app.fun_fact_round_view(p_round_id uuid) returns jsonb
language plpgsql stable set search_path = ''
as $$
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  return (
    select jsonb_build_object(
      'round_id', g.id, 'game', g.game, 'mode', g.mode, 'total', g.total,
      'started_at', g.started_at,
      'questions', (
        select jsonb_agg(jsonb_build_object(
                 'position', i.position, 'prompt', i.prompt, 'options', i.options,
                 'scrambled', i.scrambled) order by i.position)
        from app.game_round_items i where i.round_id = g.id))
    from app.game_rounds g where g.id = p_round_id);
end
$$;

-- A submitted round with its answers. Internal, as above.
create or replace function app.fun_fact_result_view(p_round_id uuid) returns jsonb
language plpgsql stable set search_path = ''
as $$
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  return (
    select jsonb_build_object(
      'round_id', g.id, 'game', g.game, 'mode', g.mode, 'score', g.score, 'total', g.total,
      'submitted_at', g.submitted_at,
      'points_earned', (select p.points from app.fun_fact_round_points p where p.round_id = g.id),
      'items', (
        select jsonb_agg(jsonb_build_object(
                 'position', i.position, 'prompt', i.prompt, 'options', i.options,
                 'scrambled', i.scrambled, 'given', i.given, 'is_correct', i.is_correct,
                 'correct_index', i.correct_index, 'word', w.word, 'meaning', w.meaning,
                 'example', w.example) order by i.position)
        from app.game_round_items i
        join app.words w on w.id = i.word_id
        where i.round_id = g.id))
    from app.game_rounds g where g.id = p_round_id);
end
$$;

-- ---------------------------------------------------------------------------
-- Start
-- ---------------------------------------------------------------------------
-- Starts a round, or gives back the caller's unfinished round of the same
-- game and mode if it is under 30 minutes old (so a double tap or a reload
-- costs nothing). Words the caller has not seen come first, then words they
-- last got wrong, then the rest; wrong choices come from the same level when
-- the bank has enough.
--   42501  not signed in, or Fun Fact is not open to the caller
--   WZ821 / WZ822 / WZ823  see the top of this file
create or replace function app.start_fun_fact_round(
  p_game app.word_game, p_mode app.word_game_mode default 'all'
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_mode app.word_game_mode := coalesce(p_mode, 'all');
  v_today date := app.today();
  v_open app.game_rounds%rowtype;
  v_round uuid;
  v_board uuid;
  v_started integer;
  v_pos integer := 0;
  v_wrong text[];
  v_right text;
  v_at integer;
  v_mixed text;
  r record;
begin
  if v_user is null or not app.is_active() or not app.feature_allowed('fun_fact') then
    raise exception 'Fun Fact is not open to you' using errcode = '42501';
  end if;
  if p_game is null then
    raise exception 'game is required' using errcode = '22023';
  end if;
  -- One start at a time per person: the cap and the single open round hold.
  perform pg_advisory_xact_lock(hashtextextended('app.fun_fact:' || v_user::text, 0));

  select g.* into v_open from app.game_rounds g
  where g.user_id = v_user and g.submitted_at is null;
  if found then
    if v_open.game = p_game and v_open.mode = v_mode
       and v_open.started_at > now() - interval '30 minutes' then
      return app.fun_fact_round_view(v_open.id);
    end if;
    update app.game_rounds g
    set submitted_at = now(), score = 0, abandoned = true
    where g.id = v_open.id;
  end if;

  select count(*) into v_started from app.game_rounds g
  where g.user_id = v_user and g.day = v_today;
  if v_started >= app.setting_int('fun_fact_max_rounds_per_day') then
    raise exception 'daily round limit reached' using errcode = 'WZ823';
  end if;

  if v_mode = 'week' then
    v_board := app.fun_fact_week_board();
    if v_board is null then
      raise exception 'no notice board this week' using errcode = 'WZ822';
    end if;
  end if;

  insert into app.game_rounds (user_id, game, mode, day, total)
  values (v_user, p_game, v_mode, v_today, 1)
  returning id into v_round;

  for r in
    select w.id, w.word, w.meaning, w.example, w.level
    from app.words w
    left join lateral (
      select i.is_correct
      from app.game_round_items i
      join app.game_rounds g on g.id = i.round_id
      where g.user_id = v_user and i.word_id = w.id
        and g.submitted_at is not null and not g.abandoned
      order by g.started_at desc
      limit 1
    ) last on true
    where w.is_published
      and app.word_fits_game(p_game, w.word, w.example)
      and (v_mode = 'all' or exists (
            select 1 from app.notice_board_words bw
            where bw.board_id = v_board and bw.word_id = w.id))
    order by case when last.is_correct is null then 0 when not last.is_correct then 1 else 2 end,
             random()
    limit 40
  loop
    exit when v_pos >= app.fun_fact_round_size();

    if p_game = 'scramble' then
      v_mixed := app.scramble_word(r.word);
      continue when v_mixed is null;
      v_pos := v_pos + 1;
      insert into app.game_round_items (round_id, position, word_id, prompt, scrambled, answer)
      values (v_round, v_pos, r.id, r.meaning, v_mixed, lower(r.word));
      continue;
    end if;

    v_right := case when p_game = 'meaning_match' then r.meaning else r.word end;
    -- Three wrong choices, each different from the right one and from each
    -- other, and (fill the blank) not a word the sentence also uses.
    select array_agg(c.txt) into v_wrong
    from (
      select d.txt
      from (
        select distinct on (lower(case when p_game = 'meaning_match' then o.meaning else o.word end))
               case when p_game = 'meaning_match' then o.meaning else o.word end as txt,
               o.level = r.level as same_level
        from app.words o
        where o.is_published and o.id <> r.id
          and lower(case when p_game = 'meaning_match' then o.meaning else o.word end)
              <> lower(v_right)
          and (p_game <> 'fill_blank' or app.word_blank(o.word, r.example) is null)
        order by lower(case when p_game = 'meaning_match' then o.meaning else o.word end),
                 (o.level = r.level) desc
      ) d
      order by d.same_level desc, random()
      limit 3
    ) c;
    continue when coalesce(cardinality(v_wrong), 0) < 3;

    v_at := floor(random() * 4)::integer;  -- where the right choice goes: 0 to 3
    v_pos := v_pos + 1;
    insert into app.game_round_items
      (round_id, position, word_id, prompt, options, correct_index, answer)
    values (
      v_round, v_pos, r.id,
      case when p_game = 'meaning_match' then r.word else app.word_blank(r.word, r.example) end,
      to_jsonb(v_wrong[1:v_at] || v_right || v_wrong[v_at + 1:3]),
      v_at, v_right);
  end loop;

  if v_pos < app.fun_fact_min_questions() then
    raise exception 'not enough words for this game' using errcode = 'WZ821';
  end if;
  update app.game_rounds g set total = v_pos where g.id = v_round;
  return app.fun_fact_round_view(v_round);
end
$$;

-- ---------------------------------------------------------------------------
-- Submit
-- ---------------------------------------------------------------------------
-- p_answers: {"<position>": <choice 0-3> | "<typed word>"}. A question left
-- out is wrong. Submitting again returns the stored result and changes nothing.
--   P0002  no such round of the caller's     WZ824  the round was closed
create or replace function app.submit_fun_fact_round(p_round_id uuid, p_answers jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_round app.game_rounds%rowtype;
  v_score integer;
begin
  if v_user is null or not app.is_active() or not app.feature_allowed('fun_fact') then
    raise exception 'Fun Fact is not open to you' using errcode = '42501';
  end if;
  select g.* into v_round from app.game_rounds g
  where g.id = p_round_id and g.user_id = v_user
  for update;
  if not found then
    raise exception 'round not found' using errcode = 'P0002';
  end if;
  if v_round.abandoned then
    raise exception 'round was closed' using errcode = 'WZ824';
  end if;
  if v_round.submitted_at is not null then
    return app.fun_fact_result_view(v_round.id);
  end if;
  if p_answers is null or jsonb_typeof(p_answers) <> 'object' then
    raise exception 'answers must be an object' using errcode = '22023';
  end if;

  update app.game_round_items i
  set given = left(p_answers ->> i.position::text, 60),
      is_correct = coalesce(case
        when i.correct_index is not null then
          jsonb_typeof(p_answers -> i.position::text) = 'number'
          and (p_answers ->> i.position::text) = i.correct_index::text
        else
          jsonb_typeof(p_answers -> i.position::text) = 'string'
          and lower(btrim(p_answers ->> i.position::text)) = i.answer
      end, false)
  where i.round_id = v_round.id;

  select count(*) filter (where i.is_correct) into v_score
  from app.game_round_items i where i.round_id = v_round.id;
  update app.game_rounds g set submitted_at = now(), score = v_score where g.id = v_round.id;
  return app.fun_fact_result_view(v_round.id);
end
$$;

-- ---------------------------------------------------------------------------
-- The Fun Fact page in one statement
-- ---------------------------------------------------------------------------
-- Today's rounds and what is left, points, the streak of days played, the
-- best round per game, which games have enough words (in the whole bank and
-- in this week's list), the unfinished round if any, and the weekly top 10
-- with the caller's own place. The top 10 follows the leaderboard's rules: a
-- display name, a rank and points; no email, no id; staff and accounts that
-- are not active are left out.
create or replace function app.fun_fact_home() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_today date := app.today();
  v_week date := app.week_start(app.today());
  v_board uuid := app.fun_fact_week_board();
  v_limit integer;
  v_started integer;
  v_streak integer;
begin
  if v_user is null or not app.is_active() or not app.feature_allowed('fun_fact') then
    raise exception 'Fun Fact is not open to you' using errcode = '42501';
  end if;
  v_limit := app.setting_int('fun_fact_max_rounds_per_day');
  select count(*) into v_started from app.game_rounds g
  where g.user_id = v_user and g.day = v_today;

  -- Days played in a row, ending today, or yesterday if today has no round yet.
  with days as (
    select distinct g.day from app.game_rounds g
    where g.user_id = v_user and g.submitted_at is not null and not g.abandoned
  ), runs as (
    select d.day, d.day - (row_number() over (order by d.day))::integer as run from days d
  )
  select count(*) into v_streak
  from runs r
  where r.run = (select r2.run from runs r2 order by r2.day desc limit 1)
    and (select max(d.day) from days d) >= v_today - 1;

  return jsonb_build_object(
    'today', v_today,
    'week_start', v_week,
    'rounds_today', v_started,
    'rounds_limit', v_limit,
    'rounds_left', greatest(v_limit - v_started, 0),
    'point_rounds_left', greatest(app.fun_fact_point_rounds() - v_started, 0),
    'points_today', (select coalesce(sum(p.points), 0) from app.fun_fact_round_points p
                     where p.user_id = v_user and p.day = v_today),
    'points_week', (select coalesce(sum(p.points), 0) from app.fun_fact_round_points p
                    where p.user_id = v_user and p.day >= v_week),
    'points_total', (select coalesce(sum(p.points), 0) from app.fun_fact_round_points p
                     where p.user_id = v_user),
    'streak', v_streak,
    'best', (
      select coalesce(jsonb_object_agg(b.game, b.best), '{}'::jsonb)
      from (select g.game, max(g.score) as best from app.game_rounds g
            where g.user_id = v_user and g.submitted_at is not null and not g.abandoned
            group by g.game) b),
    'games', (
      select jsonb_agg(jsonb_build_object(
               'game', x.game,
               'words', x.words,
               'week_words', x.week_words,
               'can_play', x.words >= app.fun_fact_min_questions() and x.bank >= 4,
               'can_play_week', x.week_words >= app.fun_fact_min_questions() and x.bank >= 4)
             order by x.game)
      from (
        select e.game,
               (select count(*) from app.words w where w.is_published) as bank,
               (select count(*) from app.words w
                where w.is_published and app.word_fits_game(e.game, w.word, w.example)) as words,
               (select count(*) from app.words w
                join app.notice_board_words bw on bw.word_id = w.id and bw.board_id = v_board
                where w.is_published and app.word_fits_game(e.game, w.word, w.example))
                 as week_words
        from unnest(enum_range(null::app.word_game)) as e (game)
      ) x),
    'has_week_words', v_board is not null,
    'open_round', (
      select jsonb_build_object('round_id', g.id, 'game', g.game, 'mode', g.mode)
      from app.game_rounds g
      where g.user_id = v_user and g.submitted_at is null
        and g.started_at > now() - interval '30 minutes'),
    'leaderboard', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'rank', t.rank, 'display_name', t.display_name, 'points', t.points,
               'is_me', t.is_me) order by t.place), '[]'::jsonb)
      from (
        select rank() over (order by s.points desc) as rank,
               -- ties share a rank, but the list is still ten rows long
               row_number() over (order by s.points desc, s.user_id) as place,
               coalesce(nullif(btrim(pr.full_name), ''), 'Student') as display_name,
               s.points, s.user_id = v_user as is_me
        from (select p.user_id, sum(p.points) as points
              from app.fun_fact_round_points p
              where p.day >= v_week
              group by p.user_id
              having sum(p.points) > 0) s
        join app.profiles pr on pr.id = s.user_id
        where pr.status = 'active' and pr.role not in ('admin', 'trainer')
      ) t
      where t.place <= 10 or t.is_me)
  );
end
$$;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
alter table app.game_rounds enable row level security;
alter table app.game_round_items enable row level security;

-- A player reads their own rounds. Nobody writes except the functions.
create policy game_rounds_select on app.game_rounds for select to wingz_api
  using (user_id = (select app.current_user_id()) and (select app.is_active()));
-- The answers: closed to the API role altogether.
create policy game_round_items_none on app.game_round_items for all to wingz_api
  using (false);

revoke all on all tables in schema app from public;
revoke all on all functions in schema app from public;
revoke all on app.game_round_items, app.fun_fact_round_points from wingz_api;
grant select on app.game_rounds to wingz_api;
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
