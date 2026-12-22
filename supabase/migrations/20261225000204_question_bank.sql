-- Phase 3, company guides and the question bank.
--
-- Everything here comes from research on the web and is shown to students
-- only after a trainer or an admin has approved it:
--   * every company, round and question has a review status. It starts as
--     'draft', whoever inserts it, and changes only through the review
--     functions, which stamp the reviewer;
--   * students can read approved rows only, and a round or a question of a
--     company that is not approved is hidden with it. Row-level security says
--     so, so even a direct select as a student returns no draft;
--   * every row must name its source: an https link (and, for companies and
--     rounds, the date it was checked). A row without one cannot be stored;
--   * questions are "reported by candidates". There is no "official" flag to
--     set by mistake.
--
-- The importer is idempotent. A question is recognised by a hash of its
-- company and its prompt (lower case, spaces collapsed), a company by its
-- slug, a round by its company and name. Importing the same file again
-- changes nothing; a row that was approved, rejected or edited by a reviewer
-- is never touched again.
--
-- State errors: none of its own. 42501, P0002 and 22023 as everywhere.

do $$
begin
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'app' and t.typname = 'review_status') then
    create type app.review_status as enum ('draft', 'approved', 'rejected');
  end if;
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'app' and t.typname = 'difficulty') then
    create type app.difficulty as enum ('easy', 'medium', 'hard');
  end if;
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'app' and t.typname = 'question_kind') then
    create type app.question_kind as enum (
      'aptitude', 'reasoning', 'verbal', 'technical', 'coding', 'hr',
      'managerial', 'group_discussion', 'essay', 'other');
  end if;
end
$$;

-- Test sections of a round: [{"name": "Numerical ability", "questions": 26,
-- "minutes": 40}]. name is required; questions and minutes may be null.
create or replace function app.valid_round_sections(p_sections jsonb) returns boolean
language plpgsql immutable set search_path = ''
as $$
declare
  s jsonb;
  k text;
begin
  if p_sections is null or jsonb_typeof(p_sections) <> 'array'
     or jsonb_array_length(p_sections) > 20 then
    return false;
  end if;
  for s in select * from jsonb_array_elements(p_sections) loop
    if jsonb_typeof(s) <> 'object' or jsonb_typeof(s -> 'name') is distinct from 'string'
       or char_length(s ->> 'name') not between 1 and 120 then
      return false;
    end if;
    for k in select * from jsonb_object_keys(s) loop
      if k not in ('name', 'questions', 'minutes') then
        return false;
      end if;
    end loop;
    foreach k in array array['questions', 'minutes'] loop
      if s ? k and jsonb_typeof(s -> k) not in ('number', 'null') then
        return false;
      end if;
      if jsonb_typeof(s -> k) = 'number'
         and ((s ->> k)::numeric not between 0 and 1000 or (s ->> k)::numeric % 1 <> 0) then
        return false;
      end if;
    end loop;
  end loop;
  return true;
end
$$;

-- Options of a multiple-choice question: 2 to 8 texts of 1 to 1000 characters.
create or replace function app.valid_question_options(p_options jsonb) returns boolean
language sql immutable set search_path = ''
as $$
  select p_options is null or (
    jsonb_typeof(p_options) = 'array'
    and jsonb_array_length(p_options) between 2 and 8
    and not exists (
      select 1 from jsonb_array_elements(
        case when jsonb_typeof(p_options) = 'array' then p_options else '[]'::jsonb end) o
      where jsonb_typeof(o) <> 'string' or char_length(o #>> '{}') not between 1 and 1000
    )
  )
$$;

-- ---------------------------------------------------------------------------
-- Companies and their rounds
-- ---------------------------------------------------------------------------
create table if not exists app.companies (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 60),
  name text not null check (char_length(name) between 1 and 120),
  about text not null default '' check (char_length(about) <= 5000),
  hiring_process text not null default '' check (char_length(hiring_process) <= 10000),
  tips text not null default '' check (char_length(tips) <= 5000),
  source_url text not null,
  checked_on date not null,
  status app.review_status not null default 'draft',
  reviewed_by uuid references app.profiles (id) on delete set null,
  reviewed_at timestamptz,
  review_note text check (review_note is null or char_length(review_note) <= 1000),
  edited_by uuid references app.profiles (id) on delete set null,
  edited_at timestamptz,
  created_by uuid references app.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint companies_source_https
    check (source_url ~* '^https://[^[:space:]]+$' and char_length(source_url) <= 1000)
);

create table if not exists app.company_rounds (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references app.companies (id) on delete cascade,
  position integer not null check (position between 1 and 50),
  name text not null check (char_length(name) between 1 and 120),
  description text not null default '' check (char_length(description) <= 5000),
  format text not null default '' check (char_length(format) <= 200),
  duration_minutes integer check (duration_minutes is null or duration_minutes between 1 and 1440),
  sections jsonb not null default '[]'::jsonb,
  source_url text not null,
  checked_on date not null,
  status app.review_status not null default 'draft',
  reviewed_by uuid references app.profiles (id) on delete set null,
  reviewed_at timestamptz,
  review_note text check (review_note is null or char_length(review_note) <= 1000),
  edited_by uuid references app.profiles (id) on delete set null,
  edited_at timestamptz,
  created_by uuid references app.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint company_rounds_source_https
    check (source_url ~* '^https://[^[:space:]]+$' and char_length(source_url) <= 1000),
  constraint company_rounds_sections_shape check (app.valid_round_sections(sections))
);

create unique index if not exists company_rounds_name_key
  on app.company_rounds (company_id, lower(name));
create index if not exists company_rounds_order_idx on app.company_rounds (company_id, position);

-- ---------------------------------------------------------------------------
-- Questions
-- ---------------------------------------------------------------------------
-- company_id null: a general question, not tied to a company.
-- options null: an open question (HR, essay); correct_index is then null.
-- verified: the stated answer was worked out and checked by calculation.
-- content_hash: set when the row is created and never changed, so a question
-- whose wording a reviewer improved is still recognised by the importer.
create table if not exists app.questions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid references app.companies (id) on delete cascade,
  round_id uuid references app.company_rounds (id) on delete set null,
  topic text not null check (char_length(topic) between 1 and 120),
  kind app.question_kind not null,
  difficulty app.difficulty not null default 'medium',
  year_reported integer check (year_reported is null or year_reported between 1990 and 2100),
  source_url text not null,
  source_name text not null default '' check (char_length(source_name) <= 200),
  prompt text not null check (char_length(prompt) between 1 and 6000),
  options jsonb,
  correct_index smallint,
  model_answer text not null default '' check (char_length(model_answer) <= 10000),
  working text not null default '' check (char_length(working) <= 10000),
  verified boolean not null default false,
  status app.review_status not null default 'draft',
  reviewed_by uuid references app.profiles (id) on delete set null,
  reviewed_at timestamptz,
  review_note text check (review_note is null or char_length(review_note) <= 1000),
  edited_by uuid references app.profiles (id) on delete set null,
  edited_at timestamptz,
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid references app.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint questions_source_https
    check (source_url ~* '^https://[^[:space:]]+$' and char_length(source_url) <= 1000),
  constraint questions_options_shape check (app.valid_question_options(options)),
  constraint questions_correct_is_an_option
    check (correct_index is null
           or (options is not null and jsonb_typeof(options) = 'array'
               and correct_index between 0 and jsonb_array_length(options) - 1))
);

create unique index if not exists questions_content_hash_key on app.questions (content_hash);
-- The student list: approved rows of a company (or all), paged by id, with
-- kind and difficulty filters. The review queue: by status, oldest first.
create index if not exists questions_company_idx on app.questions (status, company_id, id);
create index if not exists questions_filter_idx on app.questions (status, kind, difficulty, id);
create index if not exists questions_round_idx on app.questions (round_id) where round_id is not null;
create index if not exists questions_queue_idx on app.questions (status, created_at, id);
create index if not exists questions_topic_idx on app.questions (lower(topic));
create index if not exists companies_status_idx on app.companies (status, name);

-- The key a question is recognised by: its company and its prompt in lower
-- case with runs of white space collapsed.
create or replace function app.question_hash(p_company_slug text, p_prompt text) returns text
language sql immutable set search_path = ''
as $$
  select encode(sha256(convert_to(
    coalesce(lower(btrim(p_company_slug)), '') || E'\n'
    || btrim(regexp_replace(lower(coalesce(p_prompt, '')), '\s+', ' ', 'g')), 'UTF8')), 'hex')
$$;

-- ---------------------------------------------------------------------------
-- Guard: what the API role may write
-- ---------------------------------------------------------------------------
-- Staff create and edit rows through the API. Whatever they send:
--   insert  the row is a draft, with no reviewer, created by the caller;
--   update  the review columns and the hash cannot be changed (the review
--           functions do that, running as their owner), and the edit is
--           stamped so the importer leaves the row alone from now on.
create or replace function app.review_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if tg_table_name = 'questions' then
      if new.content_hash is null then
        new.content_hash := app.question_hash(
          (select c.slug from app.companies c where c.id = new.company_id), new.prompt);
      end if;
    end if;
    if current_user = 'wingz_api' then
      new.status := 'draft';
      new.reviewed_by := null;
      new.reviewed_at := null;
      new.review_note := null;
      new.edited_by := null;
      new.edited_at := null;
      new.created_by := app.current_user_id();
      new.created_at := now();
    end if;
    return new;
  end if;

  if current_user <> 'wingz_api' then
    return new;
  end if;
  if new.id is distinct from old.id
     or new.status is distinct from old.status
     or new.reviewed_by is distinct from old.reviewed_by
     or new.reviewed_at is distinct from old.reviewed_at
     or new.review_note is distinct from old.review_note
     or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at then
    raise exception 'the review status is changed with the review functions'
      using errcode = '42501';
  end if;
  if tg_table_name = 'questions' then
    if new.content_hash is distinct from old.content_hash then
      raise exception 'the content hash of a question cannot be changed' using errcode = '42501';
    end if;
  end if;
  new.edited_by := app.current_user_id();
  new.edited_at := now();
  return new;
end
$$;

do $$
declare
  t text;
begin
  foreach t in array array['companies', 'company_rounds', 'questions'] loop
    execute format('drop trigger if exists %I on app.%I', t || '_guard', t);
    execute format(
      'create trigger %I before insert or update on app.%I '
      'for each row execute function app.review_guard()', t || '_guard', t);
    execute format('drop trigger if exists %I on app.%I', t || '_touch', t);
    execute format(
      'create trigger %I before update on app.%I '
      'for each row execute function app.touch_updated_at()', t || '_touch', t);
  end loop;
end
$$;

-- A round must stay in the company of its question.
create or replace function app.questions_round_check() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.round_id is not null and not exists (
    select 1 from app.company_rounds r
    where r.id = new.round_id and r.company_id is not distinct from new.company_id
  ) then
    raise exception 'the round does not belong to the company of the question'
      using errcode = '22023';
  end if;
  return new;
end
$$;

drop trigger if exists questions_round_check on app.questions;
create trigger questions_round_check before insert or update of round_id, company_id
  on app.questions for each row execute function app.questions_round_check();

-- ---------------------------------------------------------------------------
-- Who may see what
-- ---------------------------------------------------------------------------
create or replace function app.company_is_approved(p_company_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from app.companies c where c.id = p_company_id and c.status = 'approved'
  )
$$;

-- True when the caller may see the question: staff always; anybody else when
-- the question bank is open to them, the question is approved and so is its
-- company (if it has one).
create or replace function app.can_view_question(p_question_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select app.is_staff() or (
    app.feature_allowed('question_bank') and exists (
      select 1
      from app.questions q
      left join app.companies c on c.id = q.company_id
      where q.id = p_question_id and q.status = 'approved'
        and (q.company_id is null or c.status = 'approved')
    )
  )
$$;

-- ---------------------------------------------------------------------------
-- Review
-- ---------------------------------------------------------------------------
-- Internal: sets the status of up to 200 rows of one table and stamps the
-- reviewer. All or nothing.
create or replace function app.review_rows(
  p_table text, p_ids uuid[], p_status app.review_status, p_note text
) returns integer
language plpgsql set search_path = ''
as $$
declare
  v_found integer;
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  if not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  if p_status is null then
    raise exception 'a status is required' using errcode = '22023';
  end if;
  if p_ids is null or cardinality(p_ids) not between 1 and 200
     or array_position(p_ids, null) is not null
     or cardinality(p_ids) <> (select count(distinct i) from unnest(p_ids) i) then
    raise exception 'between 1 and 200 different ids are required' using errcode = '22023';
  end if;
  if char_length(coalesce(p_note, '')) > 1000 then
    raise exception 'the note must be 1000 characters or fewer' using errcode = '22023';
  end if;

  execute format(
    'select count(*) from (select 1 from app.%I t where t.id = any ($1) for update) s', p_table)
    into v_found using p_ids;
  if v_found <> cardinality(p_ids) then
    raise exception 'one of the rows was not found' using errcode = 'P0002';
  end if;
  execute format(
    'update app.%I t set status = $2, reviewed_by = $3, reviewed_at = now(), review_note = $4 '
    'where t.id = any ($1)', p_table)
    using p_ids, p_status, app.current_user_id(), nullif(btrim(coalesce(p_note, '')), '');
  return v_found;
end
$$;

-- Approve, reject or send back to draft, with an optional note. Staff only
-- (trainers and admins). 1 to 200 ids at a time; all or nothing. The reviewer
-- and the time are stamped by the database. Each returns the number of rows.
--   42501  not staff      22023  bad id list, no status, or note over 1000 characters
--   P0002  one of the ids does not exist
create or replace function app.review_companies(
  p_ids uuid[], p_status app.review_status, p_note text default null
) returns integer
language sql security definer set search_path = ''
as $$ select app.review_rows('companies', p_ids, p_status, p_note) $$;

create or replace function app.review_rounds(
  p_ids uuid[], p_status app.review_status, p_note text default null
) returns integer
language sql security definer set search_path = ''
as $$ select app.review_rows('company_rounds', p_ids, p_status, p_note) $$;

create or replace function app.review_questions(
  p_ids uuid[], p_status app.review_status, p_note text default null
) returns integer
language sql security definer set search_path = ''
as $$ select app.review_rows('questions', p_ids, p_status, p_note) $$;

-- ---------------------------------------------------------------------------
-- Import
-- ---------------------------------------------------------------------------
-- Internal: text from a JSON value that is a string or a list of strings
-- (joined one per line). Anything else is empty.
create or replace function app.json_text(p_value jsonb) returns text
language sql immutable set search_path = ''
as $$
  select case jsonb_typeof(p_value)
    when 'string' then btrim(p_value #>> '{}')
    when 'array' then coalesce((
      select string_agg(btrim(e.v #>> '{}'), E'\n' order by e.ord)
      from jsonb_array_elements(p_value) with ordinality as e (v, ord)
      where jsonb_typeof(e.v) = 'string' and btrim(e.v #>> '{}') <> ''), '')
    else ''
  end
$$;

-- Imports researched companies, rounds and questions, all as drafts. Admin
-- only. The shape of p_payload is described in the Phase 3 contract; in short
--   {"companies": [{slug, name, about, hiring_process, tips, source_url,
--                   checked_on, rounds: [{position, name, description, format,
--                   duration_minutes, sections, source_url, checked_on}]}],
--    "questions": [{company_slug, round_name, topic, kind, difficulty,
--                   year_reported, source_url, source_name, prompt, options,
--                   correct_index, answer, working, verified}]}
-- A row that is new is inserted as a draft. A row already there is
--   unchanged   when nothing differs;
--   updated     when it is still an untouched draft and the file differs;
--   protected   when it was approved, rejected or edited by a reviewer:
--               it is left exactly as it is, status included.
-- A row that breaks a rule (no https source, no prompt, unknown company or
-- kind, a correct answer that is not one of the options ...) is skipped and
-- listed under "problems" with the reason; the rest of the file still loads.
-- Returns
--   {"companies": {"inserted", "updated", "unchanged", "protected", "skipped"},
--    "rounds":    {...same...},
--    "questions": {...same..., "round_not_found"},
--    "problems":  [{"type", "ref", "reason"}]   (the first 200)}
--   42501  not an admin
--   22023  not an object, lists that are not lists, more than 200 companies
--          or 5000 questions in one call
create or replace function app.import_question_bank(p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_companies jsonb;
  v_questions jsonb;
  c jsonb;
  r jsonb;
  q jsonb;
  v_ord integer;
  v_slug text;
  v_name text;
  v_ref text;
  v_reason text;
  v_constraint text;
  v_column text;
  v_ok boolean;
  v_company app.companies%rowtype;
  v_round app.company_rounds%rowtype;
  v_question app.questions%rowtype;
  v_new_company app.companies%rowtype;
  v_new_round app.company_rounds%rowtype;
  v_new_question app.questions%rowtype;
  v_hash text;
  -- counters: [inserted, updated, unchanged, protected, skipped]
  n_c integer[] := array[0, 0, 0, 0, 0];
  n_r integer[] := array[0, 0, 0, 0, 0];
  n_q integer[] := array[0, 0, 0, 0, 0];
  n_round_not_found integer := 0;
  v_problems jsonb := '[]'::jsonb;
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'the import must be a JSON object' using errcode = '22023';
  end if;
  v_companies := coalesce(nullif(p_payload -> 'companies', 'null'::jsonb), '[]'::jsonb);
  v_questions := coalesce(nullif(p_payload -> 'questions', 'null'::jsonb), '[]'::jsonb);
  if jsonb_typeof(v_companies) <> 'array' or jsonb_typeof(v_questions) <> 'array' then
    raise exception 'companies and questions must be lists' using errcode = '22023';
  end if;
  if jsonb_array_length(v_companies) > 200 or jsonb_array_length(v_questions) > 5000 then
    raise exception 'at most 200 companies and 5000 questions per import' using errcode = '22023';
  end if;

  -- Companies and their rounds ----------------------------------------------
  for c in select * from jsonb_array_elements(v_companies) loop
    v_slug := lower(btrim(coalesce(c ->> 'slug', '')));
    v_ok := false;
    v_reason := null;
    begin
      if jsonb_typeof(c) <> 'object' or v_slug = '' then
        raise exception 'no slug' using errcode = '22023';
      end if;
      if btrim(coalesce(c ->> 'source_url', '')) = '' then
        raise exception 'no source url' using errcode = '22023';
      end if;
      v_new_company.name := btrim(coalesce(c ->> 'name', ''));
      v_new_company.about := app.json_text(c -> 'about');
      v_new_company.hiring_process := app.json_text(c -> 'hiring_process');
      v_new_company.tips := app.json_text(c -> 'tips');
      v_new_company.source_url := btrim(c ->> 'source_url');
      v_new_company.checked_on := (c ->> 'checked_on')::date;

      select x.* into v_company from app.companies x where x.slug = v_slug for update;
      if not found then
        insert into app.companies
          (slug, name, about, hiring_process, tips, source_url, checked_on, created_by)
        values (v_slug, v_new_company.name, v_new_company.about, v_new_company.hiring_process,
                v_new_company.tips, v_new_company.source_url, v_new_company.checked_on, v_user)
        returning * into v_company;
        n_c[1] := n_c[1] + 1;
      elsif v_company.status <> 'draft' or v_company.edited_at is not null then
        n_c[4] := n_c[4] + 1;
      elsif (v_company.name, v_company.about, v_company.hiring_process, v_company.tips,
             v_company.source_url, v_company.checked_on)
            is distinct from
            (v_new_company.name, v_new_company.about, v_new_company.hiring_process,
             v_new_company.tips, v_new_company.source_url, v_new_company.checked_on) then
        update app.companies x
        set name = v_new_company.name, about = v_new_company.about,
            hiring_process = v_new_company.hiring_process, tips = v_new_company.tips,
            source_url = v_new_company.source_url, checked_on = v_new_company.checked_on
        where x.id = v_company.id;
        n_c[2] := n_c[2] + 1;
      else
        n_c[3] := n_c[3] + 1;
      end if;
      v_ok := true;
    exception when data_exception or integrity_constraint_violation then
      get stacked diagnostics v_constraint = constraint_name, v_column = column_name,
                              v_reason = message_text;
      v_reason := case when v_constraint <> '' then 'breaks the rule ' || v_constraint
                       when v_column <> '' then 'missing ' || v_column
                       else left(v_reason, 200) end;
    end;
    if not v_ok then
      n_c[5] := n_c[5] + 1;
      v_problems := v_problems || jsonb_build_object(
        'type', 'company', 'ref', left(v_slug, 80), 'reason', v_reason);
    end if;

    v_ord := 0;
    for r in
      select * from jsonb_array_elements(
        case when jsonb_typeof(c) = 'object' and jsonb_typeof(c -> 'rounds') = 'array'
             then c -> 'rounds' else '[]'::jsonb end)
    loop
      v_ord := v_ord + 1;
      v_name := btrim(coalesce(r ->> 'name', ''));
      v_ref := left(v_slug || ' / ' || v_name, 160);
      if not v_ok then
        n_r[5] := n_r[5] + 1;
        v_problems := v_problems || jsonb_build_object(
          'type', 'round', 'ref', v_ref, 'reason', 'its company was skipped');
        continue;
      end if;
      v_reason := null;
      begin
        if jsonb_typeof(r) <> 'object' or v_name = '' then
          raise exception 'no name' using errcode = '22023';
        end if;
        v_new_round.position := coalesce((r ->> 'position')::integer, v_ord);
        v_new_round.description := app.json_text(r -> 'description');
        v_new_round.format := app.json_text(r -> 'format');
        v_new_round.duration_minutes := (r ->> 'duration_minutes')::integer;
        v_new_round.sections := coalesce(nullif(r -> 'sections', 'null'::jsonb), '[]'::jsonb);
        -- A round usually comes from the same page as its company.
        v_new_round.source_url :=
          coalesce(nullif(btrim(coalesce(r ->> 'source_url', '')), ''), v_company.source_url);
        v_new_round.checked_on := coalesce((r ->> 'checked_on')::date, v_company.checked_on);

        select x.* into v_round from app.company_rounds x
        where x.company_id = v_company.id and lower(x.name) = lower(v_name) for update;
        if not found then
          insert into app.company_rounds
            (company_id, position, name, description, format, duration_minutes, sections,
             source_url, checked_on, created_by)
          values (v_company.id, v_new_round.position, v_name, v_new_round.description,
                  v_new_round.format, v_new_round.duration_minutes, v_new_round.sections,
                  v_new_round.source_url, v_new_round.checked_on, v_user);
          n_r[1] := n_r[1] + 1;
        elsif v_round.status <> 'draft' or v_round.edited_at is not null then
          n_r[4] := n_r[4] + 1;
        elsif (v_round.position, v_round.name, v_round.description, v_round.format,
               v_round.duration_minutes, v_round.sections, v_round.source_url,
               v_round.checked_on)
              is distinct from
              (v_new_round.position, v_name, v_new_round.description, v_new_round.format,
               v_new_round.duration_minutes, v_new_round.sections, v_new_round.source_url,
               v_new_round.checked_on) then
          update app.company_rounds x
          set position = v_new_round.position, name = v_name,
              description = v_new_round.description, format = v_new_round.format,
              duration_minutes = v_new_round.duration_minutes, sections = v_new_round.sections,
              source_url = v_new_round.source_url, checked_on = v_new_round.checked_on
          where x.id = v_round.id;
          n_r[2] := n_r[2] + 1;
        else
          n_r[3] := n_r[3] + 1;
        end if;
      exception when data_exception or integrity_constraint_violation then
        get stacked diagnostics v_constraint = constraint_name, v_column = column_name,
                                v_reason = message_text;
        v_reason := case when v_constraint <> '' then 'breaks the rule ' || v_constraint
                         when v_column <> '' then 'missing ' || v_column
                         else left(v_reason, 200) end;
        n_r[5] := n_r[5] + 1;
        v_problems := v_problems || jsonb_build_object(
          'type', 'round', 'ref', v_ref, 'reason', v_reason);
      end;
    end loop;
  end loop;

  -- Questions ----------------------------------------------------------------
  v_ord := 0;
  for q in select * from jsonb_array_elements(v_questions) loop
    v_ord := v_ord + 1;
    v_ref := '#' || v_ord::text || ' '
             || left(btrim(regexp_replace(coalesce(q ->> 'prompt', ''), '\s+', ' ', 'g')), 80);
    v_reason := null;
    begin
      if jsonb_typeof(q) <> 'object' then
        raise exception 'not an object' using errcode = '22023';
      end if;
      if btrim(coalesce(q ->> 'prompt', '')) = '' then
        raise exception 'no prompt' using errcode = '22023';
      end if;
      -- The brief: skip any question that cannot be traced to a source.
      if btrim(coalesce(q ->> 'source_url', '')) = '' then
        raise exception 'no source url' using errcode = '22023';
      end if;

      v_slug := nullif(lower(btrim(coalesce(q ->> 'company_slug', ''))), '');
      v_new_question.company_id := null;
      v_new_question.round_id := null;
      if v_slug is not null then
        select x.id into v_new_question.company_id from app.companies x where x.slug = v_slug;
        if not found then
          raise exception 'unknown company %', left(v_slug, 60) using errcode = '22023';
        end if;
        v_name := nullif(btrim(coalesce(q ->> 'round_name', '')), '');
        if v_name is not null then
          select x.id into v_new_question.round_id from app.company_rounds x
          where x.company_id = v_new_question.company_id and lower(x.name) = lower(v_name);
          if not found then
            n_round_not_found := n_round_not_found + 1;
          end if;
        end if;
      end if;

      v_new_question.topic := btrim(coalesce(q ->> 'topic', ''));
      v_new_question.kind := (q ->> 'kind')::app.question_kind;
      v_new_question.difficulty :=
        coalesce((q ->> 'difficulty')::app.difficulty, 'medium'::app.difficulty);
      v_new_question.year_reported := (q ->> 'year_reported')::integer;
      v_new_question.source_url := btrim(q ->> 'source_url');
      v_new_question.source_name := left(app.json_text(q -> 'source_name'), 200);
      v_new_question.prompt := btrim(q ->> 'prompt');
      v_new_question.options := nullif(q -> 'options', 'null'::jsonb);
      v_new_question.correct_index := (q ->> 'correct_index')::smallint;
      v_new_question.model_answer := app.json_text(q -> 'answer');
      v_new_question.working := app.json_text(q -> 'working');
      v_new_question.verified := coalesce((q ->> 'verified')::boolean, false);
      v_hash := app.question_hash(v_slug, v_new_question.prompt);

      select x.* into v_question from app.questions x where x.content_hash = v_hash for update;
      if not found then
        insert into app.questions
          (company_id, round_id, topic, kind, difficulty, year_reported, source_url,
           source_name, prompt, options, correct_index, model_answer, working, verified,
           content_hash, created_by)
        values (v_new_question.company_id, v_new_question.round_id, v_new_question.topic,
                v_new_question.kind, v_new_question.difficulty, v_new_question.year_reported,
                v_new_question.source_url, v_new_question.source_name, v_new_question.prompt,
                v_new_question.options, v_new_question.correct_index,
                v_new_question.model_answer, v_new_question.working, v_new_question.verified,
                v_hash, v_user);
        n_q[1] := n_q[1] + 1;
      elsif v_question.status <> 'draft' or v_question.edited_at is not null then
        n_q[4] := n_q[4] + 1;
      elsif (v_question.round_id, v_question.topic, v_question.kind, v_question.difficulty,
             v_question.year_reported, v_question.source_url, v_question.source_name,
             v_question.prompt, v_question.options, v_question.correct_index,
             v_question.model_answer, v_question.working, v_question.verified)
            is distinct from
            (v_new_question.round_id, v_new_question.topic, v_new_question.kind,
             v_new_question.difficulty, v_new_question.year_reported, v_new_question.source_url,
             v_new_question.source_name, v_new_question.prompt, v_new_question.options,
             v_new_question.correct_index, v_new_question.model_answer, v_new_question.working,
             v_new_question.verified) then
        update app.questions x
        set round_id = v_new_question.round_id, topic = v_new_question.topic,
            kind = v_new_question.kind, difficulty = v_new_question.difficulty,
            year_reported = v_new_question.year_reported,
            source_url = v_new_question.source_url, source_name = v_new_question.source_name,
            prompt = v_new_question.prompt, options = v_new_question.options,
            correct_index = v_new_question.correct_index,
            model_answer = v_new_question.model_answer, working = v_new_question.working,
            verified = v_new_question.verified
        where x.id = v_question.id;
        n_q[2] := n_q[2] + 1;
      else
        n_q[3] := n_q[3] + 1;
      end if;
    exception when data_exception or integrity_constraint_violation then
      get stacked diagnostics v_constraint = constraint_name, v_column = column_name,
                              v_reason = message_text;
      v_reason := case when v_constraint <> '' then 'breaks the rule ' || v_constraint
                       when v_column <> '' then 'missing ' || v_column
                       else left(v_reason, 200) end;
      n_q[5] := n_q[5] + 1;
      v_problems := v_problems || jsonb_build_object(
        'type', 'question', 'ref', v_ref, 'reason', v_reason);
    end;
  end loop;

  return jsonb_build_object(
    'companies', jsonb_build_object('inserted', n_c[1], 'updated', n_c[2], 'unchanged', n_c[3],
                                    'protected', n_c[4], 'skipped', n_c[5]),
    'rounds', jsonb_build_object('inserted', n_r[1], 'updated', n_r[2], 'unchanged', n_r[3],
                                 'protected', n_r[4], 'skipped', n_r[5]),
    'questions', jsonb_build_object('inserted', n_q[1], 'updated', n_q[2], 'unchanged', n_q[3],
                                    'protected', n_q[4], 'skipped', n_q[5],
                                    'round_not_found', n_round_not_found),
    'problems', (select coalesce(jsonb_agg(p.v order by p.ord), '[]'::jsonb)
                 from jsonb_array_elements(v_problems) with ordinality as p (v, ord)
                 where p.ord <= 200)
  );
end
$$;

-- ---------------------------------------------------------------------------
-- Student side
-- ---------------------------------------------------------------------------
-- What a student did with a question. One row per student and question.
create table if not exists app.question_progress (
  user_id uuid not null references app.profiles (id) on delete cascade,
  question_id uuid not null references app.questions (id) on delete cascade,
  known boolean not null default false,
  bookmarked boolean not null default false,
  revealed_count integer not null default 0 check (revealed_count >= 0),
  first_seen_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, question_id)
);

create index if not exists question_progress_question_idx on app.question_progress (question_id);
create index if not exists question_progress_recent_idx
  on app.question_progress (user_id, updated_at desc);

drop trigger if exists question_progress_touch on app.question_progress;
create trigger question_progress_touch before update on app.question_progress
  for each row execute function app.touch_updated_at();

-- Approved questions, paged by id: pass the last id of a page as p_after to
-- get the next. All filters are optional; p_topic matches the whole topic,
-- ignoring case; p_general_only lists questions that belong to no company.
-- The answer is not here (see app.question_answer); has_answer and has_options
-- say what there is to reveal. known, bookmarked and revealed are the
-- caller's own marks. Staff get the same list a student would.
--   42501  the question bank is not open to the caller
--   22023  p_limit not 1..50
create or replace function app.list_questions(
  p_company uuid default null, p_round uuid default null, p_topic text default null,
  p_kind app.question_kind default null, p_difficulty app.difficulty default null,
  p_after uuid default null, p_limit integer default 20,
  p_general_only boolean default false, p_bookmarked_only boolean default false
)
returns table (
  id uuid, company_id uuid, company_slug text, company_name text, round_id uuid,
  round_name text, topic text, kind app.question_kind, difficulty app.difficulty,
  year_reported integer, source_url text, source_name text, prompt text, options jsonb,
  has_answer boolean, verified boolean, known boolean, bookmarked boolean, revealed boolean
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_user uuid := app.current_user_id();
begin
  if v_user is null or not app.is_active() or not app.feature_allowed('question_bank') then
    raise exception 'the question bank is not available to this account' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 50 then
    raise exception 'limit must be between 1 and 50' using errcode = '22023';
  end if;
  return query
  select q.id, q.company_id, c.slug, c.name, r.id, r.name, q.topic, q.kind, q.difficulty,
         q.year_reported, q.source_url, q.source_name, q.prompt, q.options,
         q.correct_index is not null or q.model_answer <> '' or q.working <> '',
         q.verified,
         coalesce(g.known, false), coalesce(g.bookmarked, false),
         coalesce(g.revealed_count, 0) > 0
  from app.questions q
  left join app.companies c on c.id = q.company_id
  left join app.company_rounds r on r.id = q.round_id and r.status = 'approved'
  left join app.question_progress g on g.question_id = q.id and g.user_id = v_user
  where q.status = 'approved'
    and (q.company_id is null or c.status = 'approved')
    and (p_company is null or q.company_id = p_company)
    and (not coalesce(p_general_only, false) or q.company_id is null)
    and (p_round is null or q.round_id = p_round)
    and (p_topic is null or lower(q.topic) = lower(btrim(p_topic)))
    and (p_kind is null or q.kind = p_kind)
    and (p_difficulty is null or q.difficulty = p_difficulty)
    and (not coalesce(p_bookmarked_only, false) or coalesce(g.bookmarked, false))
    and (p_after is null or q.id > p_after)
  order by q.id
  limit p_limit;
end
$$;

-- Reveals the answer of a question the caller may see, and notes that they
-- looked (revealed_count). correct_index is null for an open question.
--   42501  the question bank is not open to the caller
--   P0002  no such question, or not approved
create or replace function app.question_answer(p_question_id uuid)
returns table (correct_index smallint, model_answer text, working text, verified boolean)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_user uuid := app.current_user_id();
begin
  if v_user is null or not app.is_active() or not app.feature_allowed('question_bank') then
    raise exception 'the question bank is not available to this account' using errcode = '42501';
  end if;
  if not app.can_view_question(p_question_id)
     or not exists (select 1 from app.questions q where q.id = p_question_id) then
    raise exception 'question not found' using errcode = 'P0002';
  end if;
  insert into app.question_progress as g (user_id, question_id, revealed_count)
  values (v_user, p_question_id, 1)
  on conflict (user_id, question_id)
  do update set revealed_count = g.revealed_count + 1;
  return query
  select q.correct_index, q.model_answer, q.working, q.verified
  from app.questions q where q.id = p_question_id;
end
$$;

-- Marks a question as known or bookmarked for the caller. A null argument
-- leaves that mark as it is.
--   42501  the question bank is not open to the caller
--   P0002  no such question, or not approved
create or replace function app.set_question_progress(
  p_question_id uuid, p_known boolean default null, p_bookmarked boolean default null
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
begin
  if v_user is null or not app.is_active() or not app.feature_allowed('question_bank') then
    raise exception 'the question bank is not available to this account' using errcode = '42501';
  end if;
  if not app.can_view_question(p_question_id)
     or not exists (select 1 from app.questions q where q.id = p_question_id) then
    raise exception 'question not found' using errcode = 'P0002';
  end if;
  insert into app.question_progress as g (user_id, question_id, known, bookmarked)
  values (v_user, p_question_id, coalesce(p_known, false), coalesce(p_bookmarked, false))
  on conflict (user_id, question_id)
  do update set known = coalesce(p_known, g.known),
                bookmarked = coalesce(p_bookmarked, g.bookmarked);
end
$$;

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to wingz_api;
