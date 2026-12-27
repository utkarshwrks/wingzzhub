-- Client features, phase 1: the shared content banks.
--
--   GD topic bank    what students read is in app.gd_topics; the trainer notes
--                    (arguments, facts) are in app.gd_topic_notes, a table
--                    students have no policy on.
--   Word bank        app.words. Students have no policy on it: a word reaches
--                    them only through a function (the weekly vocabulary of a
--                    published board, a game round).
--   Practice sets    reading comprehension and parajumbles, tagged general or
--                    CAT. Keys and explanations sit in app.practice_answer_keys,
--                    which students have no policy on, as app.quiz_answer_keys
--                    does. A set runs in two calls: app.start_practice hands out
--                    the questions, app.submit_practice scores every answer and
--                    only then gives the key.
--
-- Rules enforced here and not in the browser:
--   * staff content is a draft until published; students see published rows;
--   * a published reading set has 3 to 8 questions, a published parajumble set
--     5 to 20, and questions are written only by app.save_practice_questions;
--   * the display order of a parajumble is shuffled by the database;
--   * one open attempt per student per set (a refresh or a double tap resumes
--     it); retakes are allowed and every attempt is kept;
--   * the clock of a timed set starts and ends on the server.
--
-- State errors:  WZ801 the set cannot be published with this many questions
--                WZ802 the attempt has already been submitted
--                WZ803 a published set cannot be left with too few questions

create type app.practice_kind as enum ('rc', 'parajumble');
create type app.practice_track as enum ('general', 'cat');

-- ---------------------------------------------------------------------------
-- GD topic bank
-- ---------------------------------------------------------------------------
create table app.gd_topics (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 200),
  -- shown to students
  background text not null default '' check (char_length(background) <= 1000),
  category text not null check (char_length(category) between 1 and 60),
  is_published boolean not null default false,
  created_by uuid references app.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index gd_topics_list_idx on app.gd_topics (created_at desc, id);

create trigger gd_topics_touch before update on app.gd_topics
  for each row execute function app.touch_updated_at();

-- Staff only. Kept apart from the topic so no student query can return it.
create table app.gd_topic_notes (
  topic_id uuid primary key references app.gd_topics (id) on delete cascade,
  arguments_for text not null default '' check (char_length(arguments_for) <= 4000),
  arguments_against text not null default '' check (char_length(arguments_against) <= 4000),
  facts text not null default '' check (char_length(facts) <= 4000),
  updated_at timestamptz not null default now()
);

create trigger gd_topic_notes_touch before update on app.gd_topic_notes
  for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Word bank
-- ---------------------------------------------------------------------------
create table app.words (
  id uuid primary key default gen_random_uuid(),
  word text not null check (char_length(word) between 1 and 60 and word = btrim(word)),
  part_of_speech text not null check (
    part_of_speech in ('noun', 'verb', 'adjective', 'adverb', 'phrase', 'idiom', 'other')),
  meaning text not null check (char_length(meaning) between 1 and 300),
  example text not null check (char_length(example) between 1 and 400),
  level app.level not null default 'basic',
  is_published boolean not null default false,
  created_by uuid references app.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Unique ignoring case: "Candid" and "candid" are one word.
create unique index words_word_key on app.words (lower(word));
create index words_level_idx on app.words (level) where is_published;

create trigger words_touch before update on app.words
  for each row execute function app.touch_updated_at();

-- Bulk paste. p_words is a JSON array of
--   {"word", "part_of_speech", "meaning", "example", "level"}
-- A word already in the bank (ignoring case), or given twice in the paste, is
-- reported and left exactly as it was: nothing is ever overwritten. Returns
--   {"added": n, "duplicates": [word, ...]}
--   42501  staff only          22023  a row is not valid (all or nothing)
create or replace function app.add_words(p_words jsonb, p_publish boolean default false)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_item jsonb;
  v_n integer := 0;
  v_added integer := 0;
  v_duplicates text[] := '{}';
  v_word text;
  v_id uuid;
begin
  if not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  if p_words is null or jsonb_typeof(p_words) <> 'array'
     or jsonb_array_length(p_words) not between 1 and 500 then
    raise exception 'between 1 and 500 words are required' using errcode = '22023';
  end if;

  for v_item in select e from jsonb_array_elements(p_words) as t (e) loop
    v_n := v_n + 1;
    if jsonb_typeof(v_item) <> 'object'
       or jsonb_typeof(v_item -> 'word') is distinct from 'string'
       or char_length(btrim(v_item ->> 'word')) not between 1 and 60
       or coalesce(v_item ->> 'part_of_speech', '') not in
            ('noun', 'verb', 'adjective', 'adverb', 'phrase', 'idiom', 'other')
       or jsonb_typeof(v_item -> 'meaning') is distinct from 'string'
       or char_length(btrim(v_item ->> 'meaning')) not between 1 and 300
       or jsonb_typeof(v_item -> 'example') is distinct from 'string'
       or char_length(btrim(v_item ->> 'example')) not between 1 and 400
       or coalesce(v_item ->> 'level', '') not in ('basic', 'intermediate', 'advanced') then
      raise exception 'word % is not valid', v_n using errcode = '22023';
    end if;
    v_word := btrim(v_item ->> 'word');

    insert into app.words (word, part_of_speech, meaning, example, level, is_published, created_by)
    values (v_word, v_item ->> 'part_of_speech', btrim(v_item ->> 'meaning'),
            btrim(v_item ->> 'example'), (v_item ->> 'level')::app.level,
            coalesce(p_publish, false), app.current_user_id())
    on conflict (lower(word)) do nothing
    returning id into v_id;
    if v_id is null then
      v_duplicates := v_duplicates || v_word;
    else
      v_added := v_added + 1;
    end if;
    v_id := null;
  end loop;
  return jsonb_build_object('added', v_added, 'duplicates', to_jsonb(v_duplicates));
end
$$;

-- ---------------------------------------------------------------------------
-- Practice sets
-- ---------------------------------------------------------------------------
create table app.practice_sets (
  id uuid primary key default gen_random_uuid(),
  kind app.practice_kind not null,
  track app.practice_track not null default 'general',
  title text not null check (char_length(title) between 1 and 200),
  level app.level not null default 'basic',
  -- reading sets only
  passage text check (passage is null or char_length(passage) between 1 and 8000),
  source_credit text check (source_credit is null or char_length(source_credit) between 1 and 200),
  -- null = untimed
  time_limit_minutes integer check (time_limit_minutes is null or time_limit_minutes between 1 and 180),
  is_published boolean not null default false,
  created_by uuid references app.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint practice_sets_passage check ((kind = 'rc') = (passage is not null)),
  constraint practice_sets_credit check (kind = 'rc' or source_credit is null)
);

create index practice_sets_list_idx on app.practice_sets (kind, track, level, created_at desc);

create trigger practice_sets_touch before update on app.practice_sets
  for each row execute function app.touch_updated_at();

-- What a student is shown. For a reading question: the prompt and 4 options.
-- For a parajumble: no prompt, and the sentences in the shuffled order.
create table app.practice_questions (
  id uuid primary key default gen_random_uuid(),
  set_id uuid not null references app.practice_sets (id) on delete cascade,
  position integer not null check (position >= 1),
  prompt text not null default '' check (char_length(prompt) <= 2000),
  options jsonb not null check (jsonb_typeof(options) = 'array'),
  unique (set_id, position)
);

-- Staff only. correct_index for a reading question; correct_order for a
-- parajumble: the display indexes in the order that makes the paragraph.
create table app.practice_answer_keys (
  question_id uuid primary key references app.practice_questions (id) on delete cascade,
  correct_index smallint check (correct_index is null or correct_index between 0 and 3),
  correct_order smallint[],
  explanation text check (explanation is null or char_length(explanation) <= 2000),
  constraint practice_answer_keys_one check ((correct_index is null) <> (correct_order is null))
);

-- Every attempt is kept. The answers sent at submit are stored, so submitting
-- again (a retry on a poor connection) returns the same result.
create table app.practice_attempts (
  id uuid primary key default gen_random_uuid(),
  set_id uuid not null references app.practice_sets (id) on delete cascade,
  user_id uuid not null references app.profiles (id) on delete cascade,
  started_at timestamptz not null default now(),
  -- null = untimed
  deadline_at timestamptz,
  submitted_at timestamptz,
  timed_out boolean not null default false,
  answers jsonb,
  score integer check (score is null or score >= 0),
  total integer check (total is null or total >= 0),
  time_seconds integer check (time_seconds is null or time_seconds >= 0),
  constraint practice_attempts_closed check (
    (submitted_at is null) = (score is null)
    and (submitted_at is null) = (total is null)
    and (submitted_at is null) = (time_seconds is null))
);

-- One open attempt per student per set: a second start resumes the first.
create unique index practice_attempts_one_open on app.practice_attempts (user_id, set_id)
  where submitted_at is null;
create index practice_attempts_user_idx on app.practice_attempts (user_id, set_id, submitted_at desc);
create index practice_attempts_set_idx on app.practice_attempts (set_id) where submitted_at is not null;

-- How many questions a published set of this kind must have.
create or replace function app.practice_question_range(p_kind app.practice_kind)
returns int4range
language sql immutable set search_path = ''
as $$
  select case p_kind when 'rc' then int4range(3, 8, '[]') else int4range(5, 20, '[]') end
$$;

-- Writes the questions of a set. p_questions is a JSON array of
--   reading:     {"prompt", "options": [4 texts], "correct_index": 0..3, "explanation"?}
--   parajumble:  {"sentences": [4 to 6 texts, in the correct order], "explanation"?}
-- They are appended after the existing ones; with p_replace the existing ones
-- are removed first. The display order of a parajumble is shuffled here and is
-- never the correct order. All or nothing. Returns how many were written.
--   42501  staff only          P0002  no such set
--   22023  a question is not valid, or the set would have too many
--   WZ803  the set is published and would be left with too few
create or replace function app.save_practice_questions(
  p_set_id uuid, p_questions jsonb, p_replace boolean default false
) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_set app.practice_sets%rowtype;
  v_range int4range;
  v_item jsonb;
  v_n integer := 0;
  v_pos integer;
  v_count integer;
  v_qid uuid;
  v_size integer;
  v_perm integer[];
  v_tries integer;
begin
  if not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  select s.* into v_set from app.practice_sets s where s.id = p_set_id for update;
  if not found then
    raise exception 'set not found' using errcode = 'P0002';
  end if;
  v_range := app.practice_question_range(v_set.kind);
  if p_questions is null or jsonb_typeof(p_questions) <> 'array'
     or jsonb_array_length(p_questions) > 20
     or (jsonb_array_length(p_questions) = 0 and not coalesce(p_replace, false)) then
    raise exception 'between 1 and 20 questions are required' using errcode = '22023';
  end if;

  if coalesce(p_replace, false) then
    delete from app.practice_questions q where q.set_id = p_set_id;
  end if;
  select coalesce(max(q.position), 0), count(*) into v_pos, v_count
  from app.practice_questions q where q.set_id = p_set_id;

  v_count := v_count + jsonb_array_length(p_questions);
  if v_count >= upper(v_range) then
    raise exception 'a set of this kind holds at most % questions', upper(v_range) - 1
      using errcode = '22023';
  end if;
  if v_set.is_published and v_count < lower(v_range) then
    raise exception 'a published set needs at least % questions', lower(v_range)
      using errcode = 'WZ803';
  end if;

  for v_item in select e from jsonb_array_elements(p_questions) as t (e) loop
    v_n := v_n + 1;
    if jsonb_typeof(v_item) <> 'object'
       or (v_item ? 'explanation'
           and jsonb_typeof(v_item -> 'explanation') not in ('string', 'null'))
       or char_length(coalesce(v_item ->> 'explanation', '')) > 2000 then
      raise exception 'question % is not valid', v_n using errcode = '22023';
    end if;

    if v_set.kind = 'rc' then
      if jsonb_typeof(v_item -> 'prompt') is distinct from 'string'
         or char_length(btrim(v_item ->> 'prompt')) not between 1 and 2000
         or jsonb_typeof(v_item -> 'options') is distinct from 'array'
         or jsonb_array_length(v_item -> 'options') <> 4
         or exists (
              select 1 from jsonb_array_elements(v_item -> 'options') o
              where jsonb_typeof(o) <> 'string'
                 or char_length(btrim(o #>> '{}')) not between 1 and 500)
         or jsonb_typeof(v_item -> 'correct_index') is distinct from 'number'
         or (v_item ->> 'correct_index') !~ '^[0-3]$' then
        raise exception 'question % is not valid', v_n using errcode = '22023';
      end if;
      insert into app.practice_questions (set_id, position, prompt, options)
      values (p_set_id, v_pos + v_n, btrim(v_item ->> 'prompt'),
              (select jsonb_agg(btrim(o #>> '{}') order by ord)
               from jsonb_array_elements(v_item -> 'options') with ordinality as t (o, ord)))
      returning id into v_qid;
      insert into app.practice_answer_keys (question_id, correct_index, explanation)
      values (v_qid, (v_item ->> 'correct_index')::smallint,
              nullif(btrim(v_item ->> 'explanation'), ''));
    else
      if jsonb_typeof(v_item -> 'sentences') is distinct from 'array'
         or jsonb_array_length(v_item -> 'sentences') not between 4 and 6
         or exists (
              select 1 from jsonb_array_elements(v_item -> 'sentences') o
              where jsonb_typeof(o) <> 'string'
                 or char_length(btrim(o #>> '{}')) not between 1 and 500) then
        raise exception 'question % is not valid', v_n using errcode = '22023';
      end if;
      v_size := jsonb_array_length(v_item -> 'sentences');
      -- v_perm[j] = which sentence (0-based, in the correct order) is shown
      -- at display position j. Drawn again until it is not the correct order.
      v_tries := 0;
      loop
        select array_agg(i order by random()) into v_perm
        from generate_series(0, v_size - 1) as g (i);
        v_tries := v_tries + 1;
        exit when v_perm <> (select array_agg(i order by i)
                             from generate_series(0, v_size - 1) as g (i))
               or v_tries >= 50;
      end loop;
      if v_tries >= 50 then
        -- Never in practice; a rotation is always a different order.
        select array_agg((i + 1) % v_size order by i) into v_perm
        from generate_series(0, v_size - 1) as g (i);
      end if;

      insert into app.practice_questions (set_id, position, prompt, options)
      values (p_set_id, v_pos + v_n, '',
              (select jsonb_agg(btrim((v_item -> 'sentences') ->> v_perm[j]) order by j)
               from generate_subscripts(v_perm, 1) as g (j)))
      returning id into v_qid;
      insert into app.practice_answer_keys (question_id, correct_order, explanation)
      values (v_qid,
              -- for each sentence of the correct order, where it is displayed
              (select array_agg((array_position(v_perm, k) - 1)::smallint order by k)
               from generate_series(0, v_size - 1) as g (k)),
              nullif(btrim(v_item ->> 'explanation'), ''));
    end if;
  end loop;
  return v_n;
end
$$;

-- Publishes or hides a set. Publishing needs the right number of questions.
--   42501  staff only     P0002  no such set     WZ801  wrong number of questions
create or replace function app.publish_practice_set(p_set_id uuid, p_publish boolean)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_set app.practice_sets%rowtype;
  v_count integer;
begin
  if not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  select s.* into v_set from app.practice_sets s where s.id = p_set_id for update;
  if not found then
    raise exception 'set not found' using errcode = 'P0002';
  end if;
  if coalesce(p_publish, false) then
    select count(*) into v_count from app.practice_questions q where q.set_id = p_set_id;
    if not app.practice_question_range(v_set.kind) @> v_count then
      raise exception 'the set does not have the right number of questions'
        using errcode = 'WZ801';
    end if;
  end if;
  update app.practice_sets s set is_published = coalesce(p_publish, false) where s.id = p_set_id;
  return coalesce(p_publish, false);
end
$$;

-- The published flag is changed only by the function above, whoever writes.
create or replace function app.practice_sets_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user = 'wingz_api' then
    if tg_op = 'INSERT' then
      new.is_published := false;
    else
      new.is_published := old.is_published;
      new.kind := old.kind;
    end if;
  end if;
  return new;
end
$$;

create trigger practice_sets_guard before insert or update on app.practice_sets
  for each row execute function app.practice_sets_guard();

-- May the caller open this set? Staff always. A student: the set is
-- published and either it is a CAT set and the CAT corner is open to them, or
-- it is on a published notice board whose week has begun and the notice board
-- is open to them. The notice board half is added with the boards themselves.
create or replace function app.can_open_practice_set(p_set_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select app.is_staff() or exists (
    select 1 from app.practice_sets s
    where s.id = p_set_id and s.is_published
      and s.track = 'cat' and app.feature_allowed('cat_corner')
  )
$$;

-- Internal: closes one attempt and scores p_answers against the keys.
-- SECURITY INVOKER on purpose, like app.finalize_quiz_attempt.
-- p_answers is {"<question id>": index} for reading questions and
-- {"<question id>": [display indexes in the chosen order]} for parajumbles.
-- Anything else in it is ignored. Past the deadline nothing is counted.
create or replace function app.finalize_practice_attempt(p_attempt_id uuid, p_answers jsonb)
returns void
language plpgsql set search_path = ''
as $$
declare
  v_att app.practice_attempts%rowtype;
  v_late boolean;
  v_answers jsonb;
  v_end timestamptz;
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  select a.* into v_att from app.practice_attempts a where a.id = p_attempt_id for update;
  if not found or v_att.submitted_at is not null then
    return;
  end if;
  -- Thirty seconds of grace for a slow connection.
  v_late := v_att.deadline_at is not null and now() > v_att.deadline_at + interval '30 seconds';
  v_answers := case when v_late or p_answers is null or jsonb_typeof(p_answers) <> 'object'
                    then '{}'::jsonb else p_answers end;
  v_end := case when v_att.deadline_at is null then now() else least(now(), v_att.deadline_at) end;

  update app.practice_attempts a
  set submitted_at = v_end,
      timed_out = v_late,
      answers = (
        -- only this set's questions are kept
        select coalesce(jsonb_object_agg(q.id::text, v_answers -> q.id::text), '{}'::jsonb)
        from app.practice_questions q
        where q.set_id = v_att.set_id and v_answers ? q.id::text
      ),
      time_seconds = greatest(0, floor(extract(epoch from v_end - v_att.started_at)))::integer,
      total = (select count(*) from app.practice_questions q where q.set_id = v_att.set_id)::integer,
      score = (
        select count(*)
        from app.practice_questions q
        join app.practice_answer_keys k on k.question_id = q.id
        where q.set_id = v_att.set_id
          and case
                when k.correct_index is not null then
                  jsonb_typeof(v_answers -> q.id::text) = 'number'
                  and (v_answers ->> q.id::text) = k.correct_index::text
                else
                  jsonb_typeof(v_answers -> q.id::text) = 'array'
                  and (v_answers -> q.id::text) = to_jsonb(k.correct_order)
              end
      )::integer
  where a.id = v_att.id;
end
$$;

-- Starts the caller's attempt, or resumes the open one (a refresh, a second
-- tab, a double tap). An open attempt whose time ran out is closed first, with
-- nothing counted, and a new one is started. Returns the attempt and the
-- questions, never a key:
--   {"attempt_id", "set_id", "kind", "track", "title", "level", "passage",
--    "source_credit", "time_limit_minutes", "started_at", "deadline_at",
--    "remaining_seconds", "is_new", "questions": [{"id", "position", "prompt", "options"}]}
--   42501  not signed in, or the set is not open to the caller
--   P0002  no such set (or a draft, for a student)
create or replace function app.start_practice(p_set_id uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_set app.practice_sets%rowtype;
  v_att app.practice_attempts%rowtype;
  v_new boolean := false;
begin
  if v_user is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  select s.* into v_set from app.practice_sets s where s.id = p_set_id;
  if not found or (not v_set.is_published and not app.is_staff()) then
    raise exception 'set not found' using errcode = 'P0002';
  end if;
  if not app.can_open_practice_set(p_set_id) then
    raise exception 'this set is not open to you' using errcode = '42501';
  end if;

  select a.* into v_att from app.practice_attempts a
  where a.set_id = p_set_id and a.user_id = v_user and a.submitted_at is null for update;
  if found and v_att.deadline_at is not null and now() > v_att.deadline_at + interval '30 seconds' then
    perform app.finalize_practice_attempt(v_att.id, null);
    v_att := null;
  end if;

  if v_att.id is null then
    insert into app.practice_attempts (set_id, user_id, started_at, deadline_at)
    values (p_set_id, v_user, now(),
            now() + make_interval(mins => v_set.time_limit_minutes))
    on conflict (user_id, set_id) where submitted_at is null do nothing;
    v_new := found;
    select a.* into v_att from app.practice_attempts a
    where a.set_id = p_set_id and a.user_id = v_user and a.submitted_at is null for update;
  end if;

  return jsonb_build_object(
    'attempt_id', v_att.id, 'set_id', v_set.id, 'kind', v_set.kind, 'track', v_set.track,
    'title', v_set.title, 'level', v_set.level, 'passage', v_set.passage,
    'source_credit', v_set.source_credit, 'time_limit_minutes', v_set.time_limit_minutes,
    'started_at', v_att.started_at, 'deadline_at', v_att.deadline_at,
    'remaining_seconds',
      case when v_att.deadline_at is null then null
           else greatest(0, floor(extract(epoch from v_att.deadline_at - now())))::integer end,
    'is_new', v_new,
    'questions', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', q.id, 'position', q.position, 'prompt', q.prompt, 'options', q.options)
             order by q.position)
      from app.practice_questions q where q.set_id = v_set.id
    ), '[]'::jsonb)
  );
end
$$;

-- Submits every answer of the caller's attempt and returns the result with the
-- key. Submitting again returns the same result from the answers stored the
-- first time; what is sent the second time is ignored.
--   {"attempt_id", "set_id", "score", "total", "time_seconds", "submitted_at",
--    "timed_out", "items": [{"question_id", "position", "prompt", "options",
--    "selected", "is_correct", "correct_index", "correct_order", "explanation"}]}
--   42501  not signed in           P0002  not the caller's attempt
--   22023  p_answers is not an object, or is too large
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

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
alter table app.gd_topics enable row level security;
alter table app.gd_topic_notes enable row level security;
alter table app.words enable row level security;
alter table app.practice_sets enable row level security;
alter table app.practice_questions enable row level security;
alter table app.practice_answer_keys enable row level security;
alter table app.practice_attempts enable row level security;

-- GD topics: staff, or a published topic for a student the notice board is
-- open to. Trainer notes: staff only.
create policy gd_topics_select on app.gd_topics for select to wingz_api
  using ((select app.is_staff())
         or (is_published and (select app.feature_allowed('notice_board'))));
create policy gd_topics_insert on app.gd_topics for insert to wingz_api
  with check ((select app.is_staff()));
create policy gd_topics_update on app.gd_topics for update to wingz_api
  using ((select app.is_staff())) with check ((select app.is_staff()));
create policy gd_topics_delete on app.gd_topics for delete to wingz_api
  using ((select app.is_admin()));

create policy gd_topic_notes_select on app.gd_topic_notes for select to wingz_api
  using ((select app.is_staff()));
create policy gd_topic_notes_insert on app.gd_topic_notes for insert to wingz_api
  with check ((select app.is_staff()));
create policy gd_topic_notes_update on app.gd_topic_notes for update to wingz_api
  using ((select app.is_staff())) with check ((select app.is_staff()));

-- Words: staff only. Students are answered by functions.
create policy words_select on app.words for select to wingz_api
  using ((select app.is_staff()));
create policy words_insert on app.words for insert to wingz_api
  with check ((select app.is_staff()));
create policy words_update on app.words for update to wingz_api
  using ((select app.is_staff())) with check ((select app.is_staff()));
create policy words_delete on app.words for delete to wingz_api
  using ((select app.is_admin()));

-- Practice sets: staff, or a set the caller may open. Questions and keys are
-- read by staff only; a student gets questions from app.start_practice.
create policy practice_sets_select on app.practice_sets for select to wingz_api
  using ((select app.is_staff()) or app.can_open_practice_set(id));
create policy practice_sets_insert on app.practice_sets for insert to wingz_api
  with check ((select app.is_staff()));
create policy practice_sets_update on app.practice_sets for update to wingz_api
  using ((select app.is_staff())) with check ((select app.is_staff()));
create policy practice_sets_delete on app.practice_sets for delete to wingz_api
  using ((select app.is_admin()));

create policy practice_questions_staff on app.practice_questions for select to wingz_api
  using ((select app.is_staff()));
create policy practice_answer_keys_staff on app.practice_answer_keys for select to wingz_api
  using ((select app.is_staff()));

-- Attempts: the caller's own, or staff. Written by functions only.
create policy practice_attempts_select on app.practice_attempts for select to wingz_api
  using ((select app.is_staff())
         or (user_id = app.current_user_id() and (select app.is_active())));

revoke all on all tables in schema app from public;
revoke all on all functions in schema app from public;

grant select, insert, update, delete on app.gd_topics, app.words, app.practice_sets to wingz_api;
grant select, insert, update on app.gd_topic_notes to wingz_api;
-- Questions, keys and attempts are written only by the functions above.
grant select on app.practice_questions, app.practice_answer_keys, app.practice_attempts to wingz_api;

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
