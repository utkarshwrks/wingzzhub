-- Client features, phase 2: the Writing section (essay, story, PPDT).
--
-- Staff write prompts; students write one attempt per prompt and one revision
-- after the AI review. What is protected here, not in the API:
--   * Reviewer notes and the model answer live in a staff-only table. A
--     student gets the model answer from a function, after submitting.
--   * Attempts and reviews are readable by their owner only. Staff get counts
--     and average scores from a function, never a student's text.
--   * Attempts are written only by functions: one per prompt, one revision,
--     the word count and the lock on submit, and every PPDT deadline are
--     decided here with the database's own clock.
--   * A PPDT picture is released once per attempt, and only the functions
--     below can say where a prompt's picture is stored.
--
-- Pictures go through the upload register under the purpose 'prompt_image':
-- staff only; JPEG, PNG or WebP as decided from the file's own bytes; 1 MB.

insert into app.feature_access (feature_key, title, mode, sort_order) values
  ('writing', 'Writing section', 'enrolled', 170),
  ('ppdt', 'PPDT', 'enrolled', 180)
on conflict (feature_key) do nothing;

insert into app.settings (key, value, min_value, max_value, unit, description) values
  ('writing_review_min_words', 20, 5, 200, 'words',
   'The shortest piece of writing the AI will review.')
on conflict (key) do nothing;

insert into app.upload_rules (rule_key, max_bytes, content_types) values
  ('prompt_image', 1048576, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (rule_key) do nothing;

create or replace function app.upload_rule_key(p_purpose app.upload_purpose, p_asset_kind app.asset_kind)
returns text
language sql immutable set search_path = ''
as $$
  select case
    when p_purpose = 'resume' then 'resume'
    when p_purpose = 'mba_document' then 'mba_pdf'
    when p_purpose = 'prompt_image' then 'prompt_image'
    when p_asset_kind is null or p_asset_kind = 'link' then null
    else 'lesson_' || p_asset_kind::text
  end
$$;

-- As before (migration 20261229000606), with one more purpose:
--   resume        any caller the 'resume_review' feature is open to
--   mba_document  admins and trainers; no asset kind, no lesson
--   prompt_image  admins and trainers; no asset kind, no lesson
--   lesson_asset  admins; p_asset_kind (video/audio/pdf/file) and p_lesson_id required
create or replace function app.begin_upload(
  p_purpose app.upload_purpose,
  p_original_name text,
  p_content_type text,
  p_size_bytes bigint,
  p_asset_kind app.asset_kind default null,
  p_lesson_id uuid default null
) returns table (upload_id uuid, storage_key text, max_bytes bigint)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_user uuid := app.current_user_id();
  v_rule app.upload_rules%rowtype;
  v_name text;
  v_type text := lower(btrim(coalesce(p_content_type, '')));
  v_key text;
  v_id uuid;
begin
  if v_user is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_purpose is null then
    raise exception 'purpose is required' using errcode = '22023';
  end if;

  if p_purpose = 'resume' then
    if not app.feature_allowed('resume_review') then
      raise exception 'resume review is not available to this account' using errcode = '42501';
    end if;
    if p_asset_kind is not null or p_lesson_id is not null then
      raise exception 'a resume upload has no asset kind or lesson' using errcode = '22023';
    end if;
  elsif p_purpose in ('mba_document', 'prompt_image') then
    if not app.is_staff() then
      raise exception 'staff only' using errcode = '42501';
    end if;
    if p_asset_kind is not null or p_lesson_id is not null then
      raise exception 'this upload has no asset kind or lesson' using errcode = '22023';
    end if;
  else
    if not app.is_admin() then
      raise exception 'admin only' using errcode = '42501';
    end if;
    if p_asset_kind is null or p_asset_kind = 'link' or p_lesson_id is null then
      raise exception 'asset kind (video, audio, pdf, file) and lesson are required'
        using errcode = '22023';
    end if;
    if not exists (select 1 from app.lessons l where l.id = p_lesson_id) then
      raise exception 'lesson not found' using errcode = 'P0002';
    end if;
  end if;

  select r.* into v_rule from app.upload_rules r
  where r.rule_key = app.upload_rule_key(p_purpose, p_asset_kind);
  if not found then
    raise exception 'no upload rule for this kind of file' using errcode = '22023';
  end if;

  -- Keep the file name for display only: no path, no control characters.
  v_name := left(btrim(regexp_replace(
    regexp_replace(coalesce(p_original_name, ''), '^.*[/\\]', ''), '[[:cntrl:]]', '', 'g')), 255);
  if v_name = '' then
    raise exception 'file name is required' using errcode = '22023';
  end if;
  if not (v_type = any (v_rule.content_types)) then
    raise exception 'this type of file is not allowed' using errcode = 'WZ101';
  end if;
  if p_size_bytes is null or p_size_bytes < 1 or p_size_bytes > v_rule.max_bytes then
    raise exception 'file size must be between 1 byte and % bytes', v_rule.max_bytes
      using errcode = 'WZ102';
  end if;

  if p_purpose = 'resume' then
    update app.uploads u
    set status = 'discarded', discarded_at = now(), failure_reason = 'superseded'
    where u.owner_id = v_user and u.purpose = 'resume' and u.status in ('initiated', 'completed');
  end if;

  v_key := case p_purpose when 'resume' then 'resumes/' when 'mba_document' then 'mba/'
           when 'prompt_image' then 'prompts/' else 'lessons/' end
    || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');

  insert into app.uploads
    (owner_id, purpose, asset_kind, lesson_id, storage_key, original_name,
     declared_content_type, declared_size_bytes)
  values (v_user, p_purpose, p_asset_kind, p_lesson_id, v_key, v_name, v_type, p_size_bytes)
  returning id into v_id;

  return query select v_id, v_key, v_rule.max_bytes;
end
$$;

-- ---------------------------------------------------------------------------
-- Prompts
-- ---------------------------------------------------------------------------
create type app.writing_kind as enum ('essay', 'story', 'ppdt');

create table app.writing_prompts (
  id uuid primary key default gen_random_uuid(),
  kind app.writing_kind not null,
  title text not null check (char_length(title) between 1 and 200),
  instructions text not null check (char_length(instructions) between 1 and 2000),
  min_words integer not null default 150,
  max_words integer not null default 300,
  -- essay and story only; a PPDT always runs on the fixed clock below
  time_limit_minutes integer check (time_limit_minutes between 1 and 180),
  level app.level not null default 'basic',
  -- the picture, when there is one; written only by the functions below
  image_key text unique,
  image_name text,
  image_type text,
  image_bytes bigint,
  is_published boolean not null default false,
  created_by uuid references app.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint writing_prompts_words check (min_words between 1 and max_words and max_words <= 1500),
  constraint writing_prompts_ppdt_clock check (kind <> 'ppdt' or time_limit_minutes is null),
  constraint writing_prompts_image check (
    (image_key is null) = (image_name is null) and (image_key is null) = (image_type is null)
    and (image_key is null) = (image_bytes is null))
);
create index writing_prompts_list_idx on app.writing_prompts (kind, created_at desc, id);
create trigger writing_prompts_touch before update on app.writing_prompts
  for each row execute function app.touch_updated_at();

-- For staff and the AI only. Never sent to a student, except the model
-- answer, which a student gets from app.writing_attempt_detail after submitting.
create table app.writing_prompt_notes (
  prompt_id uuid primary key references app.writing_prompts (id) on delete cascade,
  reviewer_notes text not null default '' check (char_length(reviewer_notes) <= 4000),
  model_answer text not null default '' check (char_length(model_answer) <= 6000),
  updated_at timestamptz not null default now()
);
create trigger writing_prompt_notes_touch before update on app.writing_prompt_notes
  for each row execute function app.touch_updated_at();

-- Whether anybody has started a prompt. A definer function because staff
-- cannot read attempts themselves; it says yes or no and nothing else.
create or replace function app.writing_prompt_has_attempts(p_prompt uuid) returns boolean
language plpgsql stable security definer set search_path = ''
as $$
begin
  return app.is_staff()
     and exists (select 1 from app.writing_attempts a where a.prompt_id = p_prompt);
end
$$;

-- A picture is attached through an upload, and a published PPDT always has one.
--   42501  the API role tried to write a picture column directly
--   WZ911  a PPDT prompt cannot be published, or stay published, without a picture
create or replace function app.writing_prompt_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.kind = 'ppdt' and new.is_published and new.image_key is null then
    raise exception 'a PPDT prompt needs a picture before it is published' using errcode = 'WZ911';
  end if;
  if current_user <> 'wingz_api' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.image_key is not null then
      raise exception 'a picture is attached through an upload' using errcode = '42501';
    end if;
  elsif new.image_key is distinct from old.image_key
     or new.image_name is distinct from old.image_name
     or new.image_type is distinct from old.image_type
     or new.image_bytes is distinct from old.image_bytes then
    raise exception 'a picture is attached through an upload' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and new.kind is distinct from old.kind
     and app.writing_prompt_has_attempts(old.id) then
    raise exception 'the kind of a prompt with attempts cannot change' using errcode = '22023';
  end if;
  return new;
end
$$;
create trigger writing_prompts_guard before insert or update on app.writing_prompts
  for each row execute function app.writing_prompt_guard();

-- No orphans: a replaced or removed picture, or the picture of a deleted
-- prompt, is queued for deletion in the upload register.
create or replace function app.writing_prompt_release() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.image_key is not null
     and (tg_op = 'DELETE' or new.image_key is distinct from old.image_key) then
    update app.uploads u
    set status = 'discarded', discarded_at = now(),
        failure_reason = case when tg_op = 'DELETE' then 'row_deleted' else 'replaced' end
    where u.storage_key = old.image_key and u.status not in ('discarded', 'deleted');
  end if;
  return null;
end
$$;
create trigger writing_prompts_release after update or delete on app.writing_prompts
  for each row execute function app.writing_prompt_release();

-- Puts a completed 'prompt_image' upload on a prompt, replacing its picture.
-- Staff; the upload must be the caller's own (or the caller an admin).
--   P0002  no such upload or prompt     WZ103  the upload is not completed
create or replace function app.attach_prompt_image(p_upload_id uuid, p_prompt_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_row app.uploads%rowtype;
begin
  if not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  v_row := app.upload_for_caller(p_upload_id);
  if v_row.purpose <> 'prompt_image' then
    raise exception 'upload not found' using errcode = 'P0002';
  end if;
  if v_row.status <> 'completed' then
    raise exception 'upload is %', v_row.status using errcode = 'WZ103';
  end if;
  update app.writing_prompts p
  set image_key = v_row.storage_key, image_name = v_row.original_name,
      image_type = v_row.content_type, image_bytes = v_row.size_bytes
  where p.id = p_prompt_id;
  if not found then
    raise exception 'not found' using errcode = 'P0002';
  end if;
  update app.uploads u set status = 'attached', attached_at = now() where u.id = p_upload_id;
end
$$;

-- Takes the picture off a prompt. Returns whether there was one.
--   P0002  no such prompt     WZ911  a published PPDT prompt keeps its picture
create or replace function app.remove_prompt_image(p_prompt_id uuid) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_key text;
begin
  if not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  select p.image_key into v_key from app.writing_prompts p where p.id = p_prompt_id for update;
  if not found then
    raise exception 'not found' using errcode = 'P0002';
  end if;
  update app.writing_prompts p
  set image_key = null, image_name = null, image_type = null, image_bytes = null
  where p.id = p_prompt_id and p.image_key is not null;
  return v_key is not null;
end
$$;

-- ---------------------------------------------------------------------------
-- Attempts and reviews
-- ---------------------------------------------------------------------------
create table app.writing_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app.profiles (id) on delete cascade,
  prompt_id uuid not null references app.writing_prompts (id) on delete restrict,
  kind app.writing_kind not null,
  -- the first attempt this one revises; null for a first attempt
  revision_of uuid references app.writing_attempts (id) on delete cascade,
  status text not null default 'draft' check (status in ('draft', 'submitted')),
  body text not null default '' check (char_length(body) <= 6000),
  -- PPDT notes: [{"sex": "male"|"female"|"unclear", "age": 1..100,
  --               "mood": "positive"|"negative"|"neutral"}], and what is happening
  characters jsonb not null default '[]'::jsonb,
  action text not null default '' check (char_length(action) <= 300),
  word_count integer check (word_count >= 0),
  started_at timestamptz not null default now(),
  -- PPDT: when the one picture link was released
  picture_issued_at timestamptz,
  -- when notes can no longer change (PPDT), and when writing ends (PPDT, or a timed prompt)
  notes_close_at timestamptz,
  closes_at timestamptz,
  saved_at timestamptz,
  submitted_at timestamptz,
  -- the time ran out: the last autosave was taken as the answer
  late boolean not null default false,
  constraint writing_attempts_submitted check ((status = 'submitted') = (submitted_at is not null)),
  constraint writing_attempts_ppdt_body check (kind <> 'ppdt' or char_length(body) <= 2000)
);
create unique index writing_attempts_one_per_prompt on app.writing_attempts (user_id, prompt_id)
  where revision_of is null;
create unique index writing_attempts_one_revision on app.writing_attempts (revision_of)
  where revision_of is not null;
create index writing_attempts_mine on app.writing_attempts (user_id, started_at desc);
create index writing_attempts_prompt on app.writing_attempts (prompt_id);

create table app.writing_reviews (
  attempt_id uuid primary key references app.writing_attempts (id) on delete cascade,
  user_id uuid not null references app.profiles (id) on delete cascade,
  -- the checked reply: scores, strengths, improvements, vocabulary, summary
  review jsonb not null check (jsonb_typeof(review) = 'object' and pg_column_size(review) < 30000),
  provider text not null default '' check (char_length(provider) <= 40),
  model text not null default '' check (char_length(model) <= 100),
  prompt_version text not null default '' check (char_length(prompt_version) <= 40),
  chunk_ids uuid[] not null default '{}',
  created_at timestamptz not null default now()
);
create index writing_reviews_mine on app.writing_reviews (user_id);

-- Words in a text: runs of non-space characters.
create or replace function app.count_words(p_text text) returns integer
language sql immutable set search_path = ''
as $$
  select case when btrim(coalesce(p_text, ''), E' \t\n\r') = '' then 0
              else array_length(regexp_split_to_array(btrim(p_text, E' \t\n\r'), '\s+'), 1) end
$$;

-- True for a valid list of PPDT characters (none to six).
create or replace function app.ppdt_characters_ok(p_characters jsonb) returns boolean
language sql immutable set search_path = ''
as $$
  select p_characters is not null and jsonb_typeof(p_characters) = 'array'
    and jsonb_array_length(p_characters) <= 6
    and not exists (
      select 1 from jsonb_array_elements(p_characters) c
      where jsonb_typeof(c) <> 'object'
         or (select count(*) from jsonb_object_keys(c)) <> 3
         or coalesce(c ->> 'sex', '') not in ('male', 'female', 'unclear')
         or coalesce(c ->> 'mood', '') not in ('positive', 'negative', 'neutral')
         or jsonb_typeof(c -> 'age') is distinct from 'number'
         or (c ->> 'age') !~ '^[0-9]{1,3}$'
         or (c ->> 'age')::integer not between 1 and 100)
$$;
alter table app.writing_attempts
  add constraint writing_attempts_characters check (app.ppdt_characters_ok(characters));

-- The PPDT clock, counted from the moment the picture link is released:
-- 5 seconds to load, 30 to look, 60 to note the characters and the action,
-- 240 to write the story. A save or a submit is accepted for 10 seconds
-- after its deadline, for slow networks.
create or replace function app.ppdt_clock(p_issued_at timestamptz) returns jsonb
language sql immutable set search_path = ''
as $$
  select jsonb_build_object(
    'starts_at', p_issued_at + interval '5 seconds',
    'view_ends_at', p_issued_at + interval '35 seconds',
    'notes_end_at', p_issued_at + interval '95 seconds',
    'story_ends_at', p_issued_at + interval '335 seconds',
    'grace_seconds', 10)
$$;

-- Internal. One attempt as the API returns it. Never the picture's location.
create or replace function app.writing_attempt_json(p_attempt app.writing_attempts) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_attempt.id, 'prompt_id', p_attempt.prompt_id, 'kind', p_attempt.kind,
    'status', p_attempt.status, 'body', p_attempt.body,
    'characters', p_attempt.characters, 'action', p_attempt.action,
    'word_count', p_attempt.word_count, 'started_at', p_attempt.started_at,
    'saved_at', p_attempt.saved_at, 'submitted_at', p_attempt.submitted_at,
    'late', p_attempt.late, 'revision_of', p_attempt.revision_of,
    'picture_issued', p_attempt.picture_issued_at is not null,
    'clock', case when p_attempt.picture_issued_at is not null
                  then app.ppdt_clock(p_attempt.picture_issued_at) end,
    'closes_at', p_attempt.closes_at,
    'server_now', now())
$$;

-- Internal. The caller's own attempt, locked, or P0002.
create or replace function app.own_writing_attempt(p_attempt uuid) returns app.writing_attempts
language plpgsql set search_path = ''
as $$
declare
  v_row app.writing_attempts%rowtype;
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  if app.current_user_id() is null or not app.is_active()
     or not app.feature_allowed('writing') then
    raise exception 'the writing section is not available' using errcode = '42501';
  end if;
  select a.* into v_row from app.writing_attempts a
  where a.id = p_attempt and a.user_id = app.current_user_id() for update;
  if not found then
    raise exception 'attempt not found' using errcode = 'P0002';
  end if;
  if v_row.kind = 'ppdt' and not app.feature_allowed('ppdt') then
    raise exception 'PPDT is not available' using errcode = '42501';
  end if;
  return v_row;
end
$$;

-- The prompts published to the caller, each with the state of their attempt.
--   42501  the writing section (or, for 'ppdt', PPDT) is not open to the caller
create or replace function app.writing_prompts_for_me(
  p_kind app.writing_kind, p_limit integer default 50, p_offset integer default 0
) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
begin
  if v_user is null or not app.is_active() or not app.feature_allowed('writing')
     or (p_kind = 'ppdt' and not app.feature_allowed('ppdt')) then
    raise exception 'the writing section is not available' using errcode = '42501';
  end if;
  if p_kind is null or p_limit is null or p_limit not between 1 and 100
     or p_offset is null or p_offset < 0 then
    raise exception 'kind, limit (1 to 100) and offset are required' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'total', (select count(*) from app.writing_prompts p where p.is_published and p.kind = p_kind),
    'items', coalesce((
      select jsonb_agg(x.item order by x.created_at desc, x.id)
      from (
        select p.created_at, p.id, jsonb_build_object(
          'id', p.id, 'kind', p.kind, 'title', p.title,
          -- a PPDT's instructions could describe the picture: shown once it is started
          'instructions', case when p.kind = 'ppdt' and a.id is null then '' else p.instructions end,
          'min_words', p.min_words, 'max_words', p.max_words,
          'time_limit_minutes', p.time_limit_minutes, 'level', p.level,
          'has_picture', p.image_key is not null,
          'attempt', case when a.id is null then null else jsonb_build_object(
            'id', a.id, 'status', a.status, 'submitted_at', a.submitted_at,
            'has_review', exists (select 1 from app.writing_reviews r where r.attempt_id = a.id),
            'revision_id', (select v.id from app.writing_attempts v where v.revision_of = a.id),
            'revision_status',
              (select v.status from app.writing_attempts v where v.revision_of = a.id)) end
        ) as item
        from app.writing_prompts p
        left join app.writing_attempts a
          on a.prompt_id = p.id and a.user_id = v_user and a.revision_of is null
        where p.is_published and p.kind = p_kind
        order by p.created_at desc, p.id
        limit p_limit offset p_offset
      ) x), '[]'::jsonb));
end
$$;

-- Starts the caller's attempt at a prompt, or returns the one they have.
--   42501 not open to the caller      P0002 no such published prompt
create or replace function app.start_writing_attempt(p_prompt uuid) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_prompt app.writing_prompts%rowtype;
  v_id uuid;
begin
  if v_user is null or not app.is_active() or not app.feature_allowed('writing') then
    raise exception 'the writing section is not available' using errcode = '42501';
  end if;
  select p.* into v_prompt from app.writing_prompts p where p.id = p_prompt and p.is_published;
  if not found then
    raise exception 'prompt not found' using errcode = 'P0002';
  end if;
  if v_prompt.kind = 'ppdt' and not app.feature_allowed('ppdt') then
    raise exception 'PPDT is not available' using errcode = '42501';
  end if;
  insert into app.writing_attempts (user_id, prompt_id, kind, closes_at)
  values (v_user, p_prompt, v_prompt.kind,
          case when v_prompt.kind <> 'ppdt' and v_prompt.time_limit_minutes is not null
               then now() + make_interval(mins => v_prompt.time_limit_minutes) end)
  on conflict (user_id, prompt_id) where revision_of is null do nothing
  returning id into v_id;
  if v_id is null then
    select a.id into v_id from app.writing_attempts a
    where a.user_id = v_user and a.prompt_id = p_prompt and a.revision_of is null;
  end if;
  return v_id;
end
$$;

-- Releases the picture of a PPDT attempt, once, and starts its clock.
-- Returns the prompt whose picture may now be opened and the clock.
--   P0002 not the caller's attempt     22023 not a PPDT first attempt
--   WZ912 the picture was already released for this attempt
--   WZ913 the attempt is already submitted
create or replace function app.issue_ppdt_picture(p_attempt uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_row app.writing_attempts%rowtype := app.own_writing_attempt(p_attempt);
begin
  if v_row.kind <> 'ppdt' or v_row.revision_of is not null then
    raise exception 'only a PPDT attempt has a timed picture' using errcode = '22023';
  end if;
  if v_row.status <> 'draft' then
    raise exception 'the attempt is already submitted' using errcode = 'WZ913';
  end if;
  if v_row.picture_issued_at is not null then
    raise exception 'the picture was already shown for this attempt' using errcode = 'WZ912';
  end if;
  if not exists (select 1 from app.writing_prompts p
                 where p.id = v_row.prompt_id and p.is_published and p.image_key is not null) then
    raise exception 'prompt not found' using errcode = 'P0002';
  end if;
  update app.writing_attempts a
  set picture_issued_at = now(),
      notes_close_at = now() + interval '95 seconds',
      closes_at = now() + interval '335 seconds'
  where a.id = p_attempt
  returning a.* into v_row;
  return jsonb_build_object('prompt_id', v_row.prompt_id,
                            'clock', app.ppdt_clock(v_row.picture_issued_at),
                            'server_now', now());
end
$$;

-- Where a prompt's picture is stored, if the caller may open it now:
-- staff always; a student for a published essay or story prompt; for a PPDT
-- only in the 50 seconds after their own attempt's picture was released.
-- Returns no row otherwise.
create or replace function app.writing_picture(p_prompt uuid)
returns table (storage_key text, original_name text, content_type text)
language sql stable security definer set search_path = ''
as $$
  select p.image_key, p.image_name, p.image_type
  from app.writing_prompts p
  where p.id = p_prompt and p.image_key is not null and app.is_active()
    and (app.is_staff()
         or (p.is_published and app.feature_allowed('writing')
             and (p.kind <> 'ppdt'
                  or (app.feature_allowed('ppdt') and exists (
                        select 1 from app.writing_attempts a
                        where a.prompt_id = p.id and a.user_id = app.current_user_id()
                          and a.picture_issued_at > now() - interval '50 seconds')))))
$$;

-- Internal. Applies what the student typed to a draft, inside its deadlines.
-- PPDT notes that arrive after the notes deadline are ignored, not refused,
-- so the story can still be saved.
create or replace function app.apply_writing_text(
  p_row app.writing_attempts, p_body text, p_characters jsonb, p_action text
) returns app.writing_attempts
language plpgsql set search_path = ''
as $$
declare
  v_limit integer := case when p_row.kind = 'ppdt' then 2000 else 6000 end;
  v_notes_open boolean := p_row.kind = 'ppdt'
    and (p_row.notes_close_at is null or now() <= p_row.notes_close_at + interval '10 seconds');
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  if p_body is null or char_length(p_body) > v_limit then
    raise exception 'the text can be at most % characters', v_limit using errcode = '22023';
  end if;
  if p_row.kind = 'ppdt' and v_notes_open then
    if not app.ppdt_characters_ok(coalesce(p_characters, '[]'::jsonb))
       or char_length(coalesce(p_action, '')) > 300 then
      raise exception 'the characters or the action are not valid' using errcode = '22023';
    end if;
    p_row.characters := coalesce(p_characters, '[]'::jsonb);
    p_row.action := coalesce(p_action, '');
  end if;
  p_row.body := p_body;
  update app.writing_attempts a
  set body = p_row.body, characters = p_row.characters, action = p_row.action, saved_at = now()
  where a.id = p_row.id
  returning a.* into p_row;
  return p_row;
end
$$;

-- Autosave.
--   P0002 not the caller's attempt       22023 the text is too long or not valid
--   WZ913 already submitted              WZ914 a PPDT's picture has not been opened yet
--   WZ915 the time is up: the last save stands, submit now
create or replace function app.save_writing_draft(
  p_attempt uuid, p_body text, p_characters jsonb default null, p_action text default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_row app.writing_attempts%rowtype := app.own_writing_attempt(p_attempt);
begin
  if v_row.status <> 'draft' then
    raise exception 'the attempt is already submitted' using errcode = 'WZ913';
  end if;
  if v_row.kind = 'ppdt' and v_row.revision_of is null and v_row.picture_issued_at is null then
    raise exception 'open the picture first' using errcode = 'WZ914';
  end if;
  if v_row.closes_at is not null and now() > v_row.closes_at + interval '10 seconds' then
    raise exception 'the time is up' using errcode = 'WZ915';
  end if;
  v_row := app.apply_writing_text(v_row, p_body, p_characters, p_action);
  return jsonb_build_object('saved_at', v_row.saved_at, 'closes_at', v_row.closes_at,
                            'server_now', now());
end
$$;

-- Submits the attempt: counts the words and locks the text. Inside the
-- deadline (plus 10 seconds) the text sent with the call is saved first;
-- after it, what was sent is ignored and the last autosave is the answer.
-- Submitting twice returns the same attempt.
--   P0002 not the caller's attempt       22023 nothing written, or not valid
--   WZ914 a PPDT's picture has not been opened yet
create or replace function app.submit_writing_attempt(
  p_attempt uuid, p_body text default null, p_characters jsonb default null,
  p_action text default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_row app.writing_attempts%rowtype := app.own_writing_attempt(p_attempt);
  v_on_time boolean;
begin
  if v_row.status = 'submitted' then
    return app.writing_attempt_json(v_row);
  end if;
  if v_row.kind = 'ppdt' and v_row.revision_of is null and v_row.picture_issued_at is null then
    raise exception 'open the picture first' using errcode = 'WZ914';
  end if;
  v_on_time := v_row.closes_at is null or now() <= v_row.closes_at + interval '10 seconds';
  if v_on_time and p_body is not null then
    v_row := app.apply_writing_text(v_row, p_body, p_characters, p_action);
  end if;
  if v_on_time and app.count_words(v_row.body) = 0 then
    raise exception 'write something before you submit' using errcode = '22023';
  end if;
  update app.writing_attempts a
  set status = 'submitted', submitted_at = now(), word_count = app.count_words(a.body),
      late = not v_on_time
  where a.id = p_attempt
  returning a.* into v_row;
  return app.writing_attempt_json(v_row);
end
$$;

-- Starts the one revision of a reviewed first attempt, with its text copied
-- in, or returns the revision that exists. A revision is not timed and, for
-- a PPDT, does not show the picture again.
--   P0002 not the caller's attempt       WZ916 a revision cannot be revised
--   WZ917 the attempt has no review yet
create or replace function app.start_writing_revision(p_attempt uuid) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_row app.writing_attempts%rowtype := app.own_writing_attempt(p_attempt);
  v_id uuid;
begin
  if v_row.revision_of is not null then
    raise exception 'a revision cannot be revised' using errcode = 'WZ916';
  end if;
  if v_row.status <> 'submitted'
     or not exists (select 1 from app.writing_reviews r where r.attempt_id = p_attempt) then
    raise exception 'revise after the review' using errcode = 'WZ917';
  end if;
  insert into app.writing_attempts (user_id, prompt_id, kind, revision_of, body, characters, action)
  values (v_row.user_id, v_row.prompt_id, v_row.kind, v_row.id, v_row.body, v_row.characters,
          v_row.action)
  on conflict (revision_of) where revision_of is not null do nothing
  returning id into v_id;
  if v_id is null then
    select a.id into v_id from app.writing_attempts a where a.revision_of = p_attempt;
  end if;
  return v_id;
end
$$;

-- One of the caller's attempts with its prompt, its review, and, once it is
-- submitted, the model answer. Reviewer notes are never included.
--   P0002 not the caller's attempt
create or replace function app.writing_attempt_detail(p_attempt uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_row app.writing_attempts%rowtype := app.own_writing_attempt(p_attempt);
begin
  return jsonb_build_object(
    'attempt', app.writing_attempt_json(v_row),
    'prompt', (
      select jsonb_build_object(
        'id', p.id, 'kind', p.kind, 'title', p.title, 'instructions', p.instructions,
        'min_words', p.min_words, 'max_words', p.max_words,
        'time_limit_minutes', p.time_limit_minutes, 'level', p.level,
        'has_picture', p.image_key is not null)
      from app.writing_prompts p where p.id = v_row.prompt_id),
    'review', (
      select jsonb_build_object('review', r.review, 'created_at', r.created_at)
      from app.writing_reviews r where r.attempt_id = v_row.id),
    'model_answer', case when v_row.status = 'submitted' then (
      select nullif(n.model_answer, '') from app.writing_prompt_notes n
      where n.prompt_id = v_row.prompt_id) end,
    'revision_id', (select a.id from app.writing_attempts a where a.revision_of = v_row.id),
    'min_review_words', app.setting_int('writing_review_min_words'));
end
$$;

-- "My writing": the caller's attempts, newest first.
create or replace function app.my_writing(p_limit integer default 50, p_offset integer default 0)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
begin
  if v_user is null or not app.is_active() or not app.feature_allowed('writing') then
    raise exception 'the writing section is not available' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 100 or p_offset is null or p_offset < 0 then
    raise exception 'limit (1 to 100) and offset are required' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'total', (select count(*) from app.writing_attempts a where a.user_id = v_user),
    'items', coalesce((
      select jsonb_agg(x.item order by x.at desc, x.id)
      from (
        select coalesce(a.submitted_at, a.started_at) as at, a.id, jsonb_build_object(
          'id', a.id, 'prompt_id', a.prompt_id, 'title', p.title, 'kind', a.kind,
          'status', a.status, 'word_count', a.word_count, 'started_at', a.started_at,
          'submitted_at', a.submitted_at, 'is_revision', a.revision_of is not null,
          'has_review', r.attempt_id is not null,
          'average_score', (
            select round(avg((s.value ->> 'score')::numeric), 1)
            from jsonb_each(r.review -> 'scores') s)
        ) as item
        from app.writing_attempts a
        join app.writing_prompts p on p.id = a.prompt_id
        left join app.writing_reviews r on r.attempt_id = a.id
        where a.user_id = v_user
        order by coalesce(a.submitted_at, a.started_at) desc, a.id
        limit p_limit offset p_offset
      ) x), '[]'::jsonb));
end
$$;

-- What the AI reviewer is given for a submitted attempt, or the review it
-- already has. The row stays locked for the transaction, so two requests
-- cannot both ask the model.
--   P0002 not the caller's attempt       WZ918 not submitted yet
--   WZ919 too short to review
create or replace function app.writing_review_context(p_attempt uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_row app.writing_attempts%rowtype := app.own_writing_attempt(p_attempt);
  v_review jsonb;
begin
  if v_row.status <> 'submitted' then
    raise exception 'submit the attempt first' using errcode = 'WZ918';
  end if;
  select jsonb_build_object('review', r.review, 'created_at', r.created_at) into v_review
  from app.writing_reviews r where r.attempt_id = p_attempt;
  if v_review is not null then
    return jsonb_build_object('stored', v_review);
  end if;
  if coalesce(v_row.word_count, 0) < app.setting_int('writing_review_min_words') then
    raise exception 'too short to review' using errcode = 'WZ919';
  end if;
  return (
    select jsonb_build_object(
      'kind', p.kind, 'title', p.title, 'instructions', p.instructions,
      'min_words', p.min_words, 'max_words', p.max_words, 'level', p.level,
      'reviewer_notes', coalesce(n.reviewer_notes, ''),
      'model_answer', coalesce(n.model_answer, ''),
      'body', v_row.body, 'characters', v_row.characters, 'action', v_row.action,
      'word_count', v_row.word_count, 'is_revision', v_row.revision_of is not null)
    from app.writing_prompts p
    left join app.writing_prompt_notes n on n.prompt_id = p.id
    where p.id = v_row.prompt_id);
end
$$;

-- Words from the academy's word bank that fit a submitted attempt and that
-- the student did not use. The search text is the attempt itself, read here.
create or replace function app.writing_vocabulary(
  p_attempt uuid, p_embedding real[], p_model text, p_version integer, p_min_similarity real
) returns table (
  chunk_id uuid, word_id uuid, word text, part_of_speech text, meaning text, score real
)
language plpgsql security definer set search_path = ''
as $$
declare
  v_row app.writing_attempts%rowtype := app.own_writing_attempt(p_attempt);
begin
  if v_row.status <> 'submitted' then
    raise exception 'submit the attempt first' using errcode = 'WZ918';
  end if;
  return query
  select s.chunk_id, w.id, w.word, w.part_of_speech, w.meaning, s.score
  from app.search_chunks_core(
         v_row.body, p_embedding, p_model, p_version, array['word'], array['students'],
         null, null, 12, p_min_similarity) s
  join app.words w on w.id = s.source_id and w.is_published
  where position(lower(w.word) in lower(v_row.body)) = 0
  order by s.score desc, w.id
  limit 8;
end
$$;

-- Keeps the checked review of a submitted attempt. One per attempt: a second
-- call returns the first review unchanged.
create or replace function app.store_writing_review(
  p_attempt uuid, p_review jsonb, p_provider text, p_model text, p_prompt_version text,
  p_chunk_ids uuid[]
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_row app.writing_attempts%rowtype := app.own_writing_attempt(p_attempt);
begin
  if v_row.status <> 'submitted' then
    raise exception 'submit the attempt first' using errcode = 'WZ918';
  end if;
  if p_review is null or jsonb_typeof(p_review) <> 'object' then
    raise exception 'the review is not valid' using errcode = '22023';
  end if;
  insert into app.writing_reviews
    (attempt_id, user_id, review, provider, model, prompt_version, chunk_ids)
  values (p_attempt, v_row.user_id, p_review, left(coalesce(p_provider, ''), 40),
          left(coalesce(p_model, ''), 100), left(coalesce(p_prompt_version, ''), 40),
          coalesce(p_chunk_ids[1:50], '{}'))
  on conflict (attempt_id) do nothing;
  return (select jsonb_build_object('review', r.review, 'created_at', r.created_at)
          from app.writing_reviews r where r.attempt_id = p_attempt);
end
$$;

-- Staff: counts and average scores for each prompt. Never a student's text
-- or who wrote what.
create or replace function app.writing_prompt_counts()
returns table (prompt_id uuid, attempts bigint, submitted bigint, reviews bigint, average_score numeric)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  return query
  select a.prompt_id, count(*), count(*) filter (where a.status = 'submitted'),
         count(r.attempt_id),
         round(avg((select avg((s.value ->> 'score')::numeric)
                    from jsonb_each(r.review -> 'scores') s)), 1)
  from app.writing_attempts a
  left join app.writing_reviews r on r.attempt_id = a.id
  group by a.prompt_id;
end
$$;

-- ---------------------------------------------------------------------------
-- The search index: prompts are a source too
-- ---------------------------------------------------------------------------
create or replace function app.ai_source_document(p_type text, p_id uuid) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  v_doc jsonb;
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  if p_type = 'gd_topic' then
    select jsonb_build_array(
             jsonb_build_object('visibility', 'students', 'title', t.title,
                                'text', t.category || E'\n\n' || t.background),
             jsonb_build_object('visibility', 'staff', 'title', t.title,
                                'text', concat_ws(E'\n\n',
                                  nullif('Arguments for: ' || btrim(n.arguments_for), 'Arguments for: '),
                                  nullif('Arguments against: ' || btrim(n.arguments_against),
                                         'Arguments against: '),
                                  nullif('Facts: ' || btrim(n.facts), 'Facts: '))))
    into v_doc
    from app.gd_topics t left join app.gd_topic_notes n on n.topic_id = t.id
    where t.id = p_id and t.is_published;
  elsif p_type = 'word' then
    select jsonb_build_array(
             jsonb_build_object('visibility', 'students', 'title', w.word,
                                'text', w.word || ' (' || w.part_of_speech || '): ' || w.meaning
                                        || E'\n' || w.example))
    into v_doc from app.words w where w.id = p_id and w.is_published;
  elsif p_type = 'case_study' then
    select jsonb_build_array(
             jsonb_build_object('visibility', 'students', 'title', c.title,
                                'text', concat_ws(E'\n\n', c.topic, c.summary, c.body)))
    into v_doc from app.mba_case_studies c where c.id = p_id and c.is_published;
  elsif p_type = 'writing_prompt' then
    -- A PPDT's instructions may describe its picture, so they are staff-only.
    select jsonb_build_array(
             jsonb_build_object('visibility', case when p.kind = 'ppdt' then 'staff' else 'students' end,
                                'title', p.title, 'text', p.instructions),
             jsonb_build_object('visibility', 'staff', 'title', p.title,
                                'text', concat_ws(E'\n\n',
                                  nullif('Reviewer notes: ' || btrim(n.reviewer_notes), 'Reviewer notes: '),
                                  nullif('Model answer: ' || btrim(n.model_answer), 'Model answer: '))))
    into v_doc
    from app.writing_prompts p left join app.writing_prompt_notes n on n.prompt_id = p.id
    where p.id = p_id and p.is_published;
  end if;
  return v_doc;
end
$$;

create trigger writing_prompts_index after insert or update or delete on app.writing_prompts
  for each row execute function app.ai_source_changed('writing_prompt', 'id');
create trigger writing_prompt_notes_index after insert or update or delete
  on app.writing_prompt_notes
  for each row execute function app.ai_source_changed('writing_prompt', 'prompt_id');

-- ---------------------------------------------------------------------------
-- Row-level security and grants
-- ---------------------------------------------------------------------------
alter table app.writing_prompts enable row level security;
alter table app.writing_prompt_notes enable row level security;
alter table app.writing_attempts enable row level security;
alter table app.writing_reviews enable row level security;

create policy writing_prompts_select on app.writing_prompts for select to wingz_api
  using ((select app.is_staff())
         or (is_published and (select app.feature_allowed('writing'))
             and (kind <> 'ppdt' or (select app.feature_allowed('ppdt')))));
create policy writing_prompts_insert on app.writing_prompts for insert to wingz_api
  with check ((select app.is_staff()));
create policy writing_prompts_update on app.writing_prompts for update to wingz_api
  using ((select app.is_staff())) with check ((select app.is_staff()));
create policy writing_prompts_delete on app.writing_prompts for delete to wingz_api
  using ((select app.is_admin()));

create policy writing_prompt_notes_select on app.writing_prompt_notes for select to wingz_api
  using ((select app.is_staff()));
create policy writing_prompt_notes_insert on app.writing_prompt_notes for insert to wingz_api
  with check ((select app.is_staff()));
create policy writing_prompt_notes_update on app.writing_prompt_notes for update to wingz_api
  using ((select app.is_staff())) with check ((select app.is_staff()));

-- Owner only: not even staff read a student's writing or its review.
create policy writing_attempts_select on app.writing_attempts for select to wingz_api
  using (user_id = (select app.current_user_id()));
create policy writing_reviews_select on app.writing_reviews for select to wingz_api
  using (user_id = (select app.current_user_id()));

revoke all on all tables in schema app from public;
revoke all on all functions in schema app from public;
grant select, insert, update, delete on app.writing_prompts to wingz_api;
grant select, insert, update on app.writing_prompt_notes to wingz_api;
grant select on app.writing_attempts, app.writing_reviews to wingz_api;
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
