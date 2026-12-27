-- Fixes from the security review of the client features (phase 1).
--
-- 1. The Fun Fact weekly table is academy-wide, so it shows a first name and
--    an initial, not the full name the per-course quiz leaderboard shows.
-- 2. Fill the Blank blanks every use of the word in the example, not only the
--    first, so an example that uses the word twice cannot show the answer.
-- 3. Starting a round never overwrites a round that a submit closed a moment
--    before.
-- 4. A practice attempt can be submitted, and so its key returned, only while
--    the set is still open to the caller. An attempt already submitted still
--    returns its stored result.
-- 5. A student's policy on GD topics is narrowed to topics on a live board,
--    which is all any route ever showed.

-- "Asha Rao" -> "Asha R."; "Asha" -> "Asha"; blank -> "Student".
create or replace function app.short_name(p_full_name text) returns text
language sql immutable set search_path = ''
as $$
  select case
    when n = '' then 'Student'
    when n ~ '\s' then
      split_part(n, ' ', 1) || ' ' || upper(left(regexp_replace(n, '^.*\s', ''), 1)) || '.'
    else n
  end
  from (select regexp_replace(btrim(coalesce(p_full_name, '')), '\s+', ' ', 'g')) as t (n)
$$;

-- The example with every whole-word use of the word replaced by a gap, or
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
  return regexp_replace(p_example, v_pattern, '_____', 'gi');
end
$$;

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
    where g.id = v_open.id and g.submitted_at is null;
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
               app.short_name(pr.full_name) as display_name,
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

create or replace function app.submit_practice(p_attempt_id uuid, p_answers jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_att app.practice_attempts%rowtype;
begin
  if v_user is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  select a.* into v_att from app.practice_attempts a
  where a.id = p_attempt_id and a.user_id = v_user for update;
  if not found then
    raise exception 'attempt not found' using errcode = 'P0002';
  end if;
  if v_att.submitted_at is null then
    -- The key is handed over only while the set is still open to the caller.
    if not app.can_open_practice_set(v_att.set_id) then
      raise exception 'attempt not found' using errcode = 'P0002';
    end if;
    if p_answers is null or jsonb_typeof(p_answers) <> 'object'
       or (select count(*) from jsonb_object_keys(p_answers)) > 40 then
      raise exception 'answers must be an object keyed by question id' using errcode = '22023';
    end if;
    perform app.finalize_practice_attempt(p_attempt_id, p_answers);
    select a.* into v_att from app.practice_attempts a where a.id = p_attempt_id;
  end if;

  return jsonb_build_object(
    'attempt_id', v_att.id, 'set_id', v_att.set_id,
    'score', v_att.score, 'total', v_att.total, 'time_seconds', v_att.time_seconds,
    'submitted_at', v_att.submitted_at, 'timed_out', v_att.timed_out,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
               'question_id', q.id, 'position', q.position, 'prompt', q.prompt,
               'options', q.options,
               'selected', v_att.answers -> q.id::text,
               'is_correct', coalesce(case
                 when k.correct_index is not null then
                   jsonb_typeof(v_att.answers -> q.id::text) = 'number'
                   and (v_att.answers ->> q.id::text) = k.correct_index::text
                 else
                   jsonb_typeof(v_att.answers -> q.id::text) = 'array'
                   and (v_att.answers -> q.id::text) = to_jsonb(k.correct_order)
               end, false),
               'correct_index', k.correct_index,
               'correct_order', k.correct_order,
               'explanation', k.explanation)
             order by q.position)
      from app.practice_questions q
      join app.practice_answer_keys k on k.question_id = q.id
      where q.set_id = v_att.set_id
    ), '[]'::jsonb)
  );
end
$$;

-- The topics on a board a student may see. SECURITY DEFINER so the policy
-- below does not depend on the caller's rights on the board tables; it
-- returns ids only.
create or replace function app.live_gd_topic_ids() returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select x.topic_id
  from app.notice_board_gd_topics x
  join app.notice_boards b on b.id = x.board_id
  where b.is_published and b.week_start <= app.week_start(app.today())
$$;

drop policy gd_topics_select on app.gd_topics;
create policy gd_topics_select on app.gd_topics for select to wingz_api
  using ((select app.is_staff())
         or (is_published and (select app.feature_allowed('notice_board'))
             and id in (select app.live_gd_topic_ids())));

revoke all on all functions in schema app from public;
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
