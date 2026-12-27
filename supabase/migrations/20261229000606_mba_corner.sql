-- Client features, phase 1: the MBA corner.
--
-- Three kinds of staff content, each with a draft and a published state and
-- an order staff set:
--   case studies            summary, then a body and/or one PDF, with
--                           discussion questions
--   presentation topics     a brief, points to cover, a suggested length
--   effective presentations what makes it work, tips, slides as a PDF or an
--                           https link
--
-- The corner is exclusive: its feature row starts as "coming soon" and an
-- admin opens it to the MBA course ("specific courses") in /admin/features.
-- Students read published rows only, and only while the feature is open to
-- them. Staff write; only admins delete.
--
-- PDFs go through the upload register (app.uploads) under the purpose
-- 'mba_document': staff only, PDF only, checked again from the file's own
-- content when the upload completes. A row's file columns are written only by
-- app.attach_mba_upload and app.remove_mba_document; when a file is replaced,
-- removed, or its row deleted, the object is queued for deletion.

insert into app.feature_access (feature_key, title, mode, sort_order) values
  ('mba_corner', 'MBA corner', 'coming_soon', 140)
on conflict (feature_key) do nothing;

insert into app.upload_rules (rule_key, max_bytes, content_types) values
  ('mba_pdf', 20971520, array['application/pdf'])
on conflict (rule_key) do nothing;

create or replace function app.upload_rule_key(p_purpose app.upload_purpose, p_asset_kind app.asset_kind)
returns text
language sql immutable set search_path = ''
as $$
  select case
    when p_purpose = 'resume' then 'resume'
    when p_purpose = 'mba_document' then 'mba_pdf'
    when p_asset_kind is null or p_asset_kind = 'link' then null
    else 'lesson_' || p_asset_kind::text
  end
$$;

-- As before (migration 20261224000102), with one more purpose:
--   resume        any caller the 'resume_review' feature is open to
--   mba_document  admins and trainers; no asset kind, no lesson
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
  elsif p_purpose = 'mba_document' then
    if not app.is_staff() then
      raise exception 'staff only' using errcode = '42501';
    end if;
    if p_asset_kind is not null or p_lesson_id is not null then
      raise exception 'an MBA corner upload has no asset kind or lesson' using errcode = '22023';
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
           else 'lessons/' end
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
-- Tables
-- ---------------------------------------------------------------------------
create table app.mba_case_studies (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 200),
  topic text not null check (char_length(topic) between 1 and 60),
  summary text not null check (char_length(summary) between 1 and 500),
  body text check (body is null or char_length(body) between 1 and 20000),
  questions text[] not null default '{}' check (app.text_list_ok(questions, 0, 10, 300)),
  -- the PDF, when there is one; written only by the functions below
  storage_key text unique,
  original_name text,
  content_type text,
  size_bytes bigint,
  is_published boolean not null default false,
  sort_order integer not null default 0,
  created_by uuid references app.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint mba_case_studies_readable
    check (not is_published or body is not null or storage_key is not null)
);

create table app.mba_presentation_topics (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 200),
  category text not null check (char_length(category) between 1 and 60),
  brief text not null check (char_length(brief) between 1 and 1000),
  points text[] not null default '{}' check (app.text_list_ok(points, 0, 8, 200)),
  suggested_minutes integer check (suggested_minutes is null or suggested_minutes between 1 and 120),
  is_published boolean not null default false,
  sort_order integer not null default 0,
  created_by uuid references app.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table app.mba_presentations (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 200),
  what_works text not null check (char_length(what_works) between 1 and 1500),
  tips text[] not null default '{}' check (app.text_list_ok(tips, 0, 8, 200)),
  slides_url text check (slides_url is null or app.external_url_is_safe(slides_url)),
  storage_key text unique,
  original_name text,
  content_type text,
  size_bytes bigint,
  is_published boolean not null default false,
  sort_order integer not null default 0,
  created_by uuid references app.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index mba_case_studies_list_idx on app.mba_case_studies (sort_order, created_at, id);
create index mba_presentation_topics_list_idx
  on app.mba_presentation_topics (sort_order, created_at, id);
create index mba_presentations_list_idx on app.mba_presentations (sort_order, created_at, id);

create trigger mba_case_studies_touch before update on app.mba_case_studies
  for each row execute function app.touch_updated_at();
create trigger mba_presentation_topics_touch before update on app.mba_presentation_topics
  for each row execute function app.touch_updated_at();
create trigger mba_presentations_touch before update on app.mba_presentations
  for each row execute function app.touch_updated_at();

-- The file columns belong to the upload register. A statement run by the API
-- role itself may not set or change them; the functions below (which run as
-- their owner) may.
create or replace function app.mba_guard_document() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user <> 'wingz_api' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.storage_key is not null or new.original_name is not null
       or new.content_type is not null or new.size_bytes is not null then
      raise exception 'a file is attached through an upload' using errcode = '42501';
    end if;
  elsif new.storage_key is distinct from old.storage_key
     or new.original_name is distinct from old.original_name
     or new.content_type is distinct from old.content_type
     or new.size_bytes is distinct from old.size_bytes then
    raise exception 'a file is attached through an upload' using errcode = '42501';
  end if;
  return new;
end
$$;

create trigger mba_case_studies_guard before insert or update on app.mba_case_studies
  for each row execute function app.mba_guard_document();
create trigger mba_presentations_guard before insert or update on app.mba_presentations
  for each row execute function app.mba_guard_document();

-- No orphans: when a row loses its file (replaced, removed, or the row is
-- deleted) the object is queued for deletion in the upload register.
create or replace function app.mba_release_document() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.storage_key is not null
     and (tg_op = 'DELETE' or new.storage_key is distinct from old.storage_key) then
    update app.uploads u
    set status = 'discarded', discarded_at = now(),
        failure_reason = case when tg_op = 'DELETE' then 'row_deleted' else 'replaced' end
    where u.storage_key = old.storage_key and u.status not in ('discarded', 'deleted');
  end if;
  return null;
end
$$;

create trigger mba_case_studies_release after update or delete on app.mba_case_studies
  for each row execute function app.mba_release_document();
create trigger mba_presentations_release after update or delete on app.mba_presentations
  for each row execute function app.mba_release_document();

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

-- Puts a completed 'mba_document' upload on a case study or an effective
-- presentation, replacing the file it had. p_kind: 'case_study' or
-- 'presentation'. Staff; the upload must be the caller's own (or the caller an
-- admin).
--   P0002  no such upload or row     WZ103  the upload is not completed
create or replace function app.attach_mba_upload(p_upload_id uuid, p_kind text, p_item_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_row app.uploads%rowtype;
  v_found integer;
begin
  if not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('case_study', 'presentation') then
    raise exception 'kind must be case_study or presentation' using errcode = '22023';
  end if;
  v_row := app.upload_for_caller(p_upload_id);
  if v_row.purpose <> 'mba_document' then
    raise exception 'upload not found' using errcode = 'P0002';
  end if;
  if v_row.status <> 'completed' then
    raise exception 'upload is %', v_row.status using errcode = 'WZ103';
  end if;

  if p_kind = 'case_study' then
    update app.mba_case_studies c
    set storage_key = v_row.storage_key, original_name = v_row.original_name,
        content_type = v_row.content_type, size_bytes = v_row.size_bytes
    where c.id = p_item_id;
  else
    update app.mba_presentations p
    set storage_key = v_row.storage_key, original_name = v_row.original_name,
        content_type = v_row.content_type, size_bytes = v_row.size_bytes
    where p.id = p_item_id;
  end if;
  get diagnostics v_found = row_count;
  if v_found = 0 then
    raise exception 'not found' using errcode = 'P0002';
  end if;
  update app.uploads u set status = 'attached', attached_at = now() where u.id = p_upload_id;
end
$$;

-- Takes the file off a row. Returns whether there was one. A published case
-- study with no body keeps its file.
--   P0002  no such row     22023  the case study would have nothing to read
create or replace function app.remove_mba_document(p_kind text, p_item_id uuid) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_key text;
  v_case app.mba_case_studies%rowtype;
begin
  if not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  if p_kind = 'case_study' then
    select c.* into v_case from app.mba_case_studies c where c.id = p_item_id for update;
    if not found then
      raise exception 'not found' using errcode = 'P0002';
    end if;
    if v_case.storage_key is not null and v_case.is_published and v_case.body is null then
      raise exception 'a published case study needs a body or a PDF' using errcode = '22023';
    end if;
    v_key := v_case.storage_key;
    update app.mba_case_studies c
    set storage_key = null, original_name = null, content_type = null, size_bytes = null
    where c.id = p_item_id and c.storage_key is not null;
  elsif p_kind = 'presentation' then
    select p.storage_key into v_key from app.mba_presentations p where p.id = p_item_id for update;
    if not found then
      raise exception 'not found' using errcode = 'P0002';
    end if;
    update app.mba_presentations p
    set storage_key = null, original_name = null, content_type = null, size_bytes = null
    where p.id = p_item_id and p.storage_key is not null;
  else
    raise exception 'kind must be case_study or presentation' using errcode = '22023';
  end if;
  return v_key is not null;
end
$$;

-- Sets the order of one of the three lists. p_kind: 'case_study',
-- 'presentation_topic' or 'presentation'. Every id must be a row of that list.
create or replace function app.reorder_mba(p_kind text, p_ids uuid[]) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_table text;
  v_found integer;
begin
  if not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  v_table := case p_kind
    when 'case_study' then 'mba_case_studies'
    when 'presentation_topic' then 'mba_presentation_topics'
    when 'presentation' then 'mba_presentations'
  end;
  if v_table is null then
    raise exception 'unknown list' using errcode = '22023';
  end if;
  perform app.assert_reorder_ids(p_ids);
  execute format(
    'select count(*) from (select 1 from app.%I t where t.id = any ($1) for update) s', v_table)
    into v_found using p_ids;
  if v_found <> cardinality(p_ids) then
    raise exception 'every id must be in this list' using errcode = '22023';
  end if;
  execute format(
    'update app.%I t set sort_order = o.ord::integer * 10 '
    'from unnest($1) with ordinality as o (id, ord) where t.id = o.id', v_table)
    using p_ids;
  return v_found;
end
$$;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
alter table app.mba_case_studies enable row level security;
alter table app.mba_presentation_topics enable row level security;
alter table app.mba_presentations enable row level security;

do $$
declare
  t text;
begin
  foreach t in array array['mba_case_studies', 'mba_presentation_topics', 'mba_presentations'] loop
    execute format(
      'create policy %I on app.%I for select to wingz_api using ((select app.is_staff()) '
      'or (is_published and (select app.feature_allowed(''mba_corner''))))', t || '_select', t);
    execute format(
      'create policy %I on app.%I for insert to wingz_api with check ((select app.is_staff()))',
      t || '_insert', t);
    execute format(
      'create policy %I on app.%I for update to wingz_api using ((select app.is_staff())) '
      'with check ((select app.is_staff()))', t || '_update', t);
    execute format(
      'create policy %I on app.%I for delete to wingz_api using ((select app.is_admin()))',
      t || '_delete', t);
  end loop;
end
$$;

revoke all on all tables in schema app from public;
revoke all on all functions in schema app from public;
grant select, insert, update, delete
  on app.mba_case_studies, app.mba_presentation_topics, app.mba_presentations to wingz_api;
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
