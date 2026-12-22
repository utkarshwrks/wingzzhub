-- Phase 2, uploads.
--
-- Files go from the browser straight to private object storage (S3 multipart
-- with presigned part URLs). app.uploads is the register of every object the
-- API has asked storage to accept:
--
--   initiated -> completed -> attached
--        \           \           \
--         +-----------+-----------+--> discarded --> deleted
--
--   initiated  the API created the row (and the multipart upload)
--   completed  storage has the whole object and the API has checked its real
--              size and its real (sniffed) content type against the rules
--   attached   a lesson asset or a submission points at the object
--   discarded  nothing should point at the object any more; the API must
--              delete it from storage (or abort the multipart upload)
--   deleted    the API confirmed the object is gone
--
-- So an upload whose save failed is never lost: it stays "initiated" or
-- "completed" and is found by app.discard_stale_uploads; an object whose
-- lesson asset or submission is deleted becomes "discarded" by a trigger.
-- "select ... where status = 'discarded'" is the list of objects to delete.
--
-- Rows are written only by the functions below. The API role can read them
-- (own rows; admins all rows) and nothing else.
--
-- State errors:  WZ101 file type not allowed
--                WZ102 file size not allowed
--                WZ103 the upload is not in the state this call needs

do $$
begin
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'app' and t.typname = 'upload_purpose') then
    create type app.upload_purpose as enum ('lesson_asset', 'resume');
  end if;
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'app' and t.typname = 'upload_status') then
    create type app.upload_status as enum ('initiated', 'completed', 'attached', 'discarded', 'deleted');
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- What may be uploaded. Changed by migration only; readable so the API can
-- tell the browser the limits before it starts.
-- ---------------------------------------------------------------------------
create table if not exists app.upload_rules (
  rule_key text primary key check (rule_key ~ '^[a-z][a-z_]{1,40}$'),
  max_bytes bigint not null check (max_bytes > 0),
  content_types text[] not null check (cardinality(content_types) > 0)
);

insert into app.upload_rules (rule_key, max_bytes, content_types) values
  ('resume', 5242880, array[
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document']),
  ('lesson_video', 2147483648, array['video/mp4', 'video/webm']),
  ('lesson_audio', 209715200, array[
    'audio/mpeg', 'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/wav', 'audio/x-wav',
    'audio/ogg', 'audio/webm']),
  ('lesson_pdf', 52428800, array['application/pdf']),
  ('lesson_file', 52428800, array[
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/plain', 'image/jpeg', 'image/png'])
on conflict (rule_key) do nothing;

create or replace function app.upload_rule_key(p_purpose app.upload_purpose, p_asset_kind app.asset_kind)
returns text
language sql immutable set search_path = ''
as $$
  select case
    when p_purpose = 'resume' then 'resume'
    when p_asset_kind is null or p_asset_kind = 'link' then null
    else 'lesson_' || p_asset_kind::text
  end
$$;

-- ---------------------------------------------------------------------------
-- The register
-- ---------------------------------------------------------------------------
create table if not exists app.uploads (
  id uuid primary key default gen_random_uuid(),
  -- Null once the account is gone, or for objects registered by the release
  -- trigger. The row must outlive its owner so the object can still be deleted.
  owner_id uuid references app.profiles (id) on delete set null,
  purpose app.upload_purpose not null,
  asset_kind app.asset_kind check (asset_kind is null or asset_kind <> 'link'),
  lesson_id uuid references app.lessons (id) on delete set null,
  storage_key text not null unique check (char_length(storage_key) between 1 and 300),
  multipart_id text check (multipart_id is null or char_length(multipart_id) <= 1024),
  original_name text not null check (char_length(original_name) between 1 and 255),
  declared_content_type text not null check (char_length(declared_content_type) <= 100),
  declared_size_bytes bigint not null check (declared_size_bytes >= 0),
  -- What storage really holds, filled in by app.complete_upload.
  content_type text check (content_type is null or char_length(content_type) <= 100),
  size_bytes bigint check (size_bytes is null or size_bytes >= 0),
  status app.upload_status not null default 'initiated',
  failure_reason text check (failure_reason is null or char_length(failure_reason) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  attached_at timestamptz,
  discarded_at timestamptz,
  deleted_at timestamptz,
  check ((purpose = 'lesson_asset') = (asset_kind is not null))
);

create index if not exists uploads_owner_idx on app.uploads (owner_id, created_at desc);
create index if not exists uploads_open_idx on app.uploads (status, created_at)
  where status in ('initiated', 'completed', 'discarded');

drop trigger if exists uploads_touch on app.uploads;
create trigger uploads_touch before update on app.uploads
  for each row execute function app.touch_updated_at();

alter table app.upload_rules enable row level security;
alter table app.uploads enable row level security;

drop policy if exists upload_rules_select on app.upload_rules;
create policy upload_rules_select on app.upload_rules for select to wingz_api
  using (app.is_active());

-- A student sees only their own uploads. Trainers have no business here.
drop policy if exists uploads_select on app.uploads;
create policy uploads_select on app.uploads for select to wingz_api
  using (app.is_admin() or (owner_id = app.current_user_id() and app.is_active()));

revoke all on app.upload_rules, app.uploads from public;
grant select on app.upload_rules, app.uploads to wingz_api;

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

-- Step 1. Checks who may upload what, and the declared type and size, then
-- creates the row and the random object name. The browser never chooses or
-- sees the object name.
--   resume        any caller the 'resume_review' feature is open to
--   lesson_asset  admins; p_asset_kind (video/audio/pdf/file) and p_lesson_id required
-- Starting a new resume upload discards the caller's earlier unattached
-- resume uploads, so a student has at most one in flight.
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

  v_key := case when p_purpose = 'resume' then 'resumes/' else 'lessons/' end
    || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');

  insert into app.uploads
    (owner_id, purpose, asset_kind, lesson_id, storage_key, original_name,
     declared_content_type, declared_size_bytes)
  values (v_user, p_purpose, p_asset_kind, p_lesson_id, v_key, v_name, v_type, p_size_bytes)
  returning id into v_id;

  return query select v_id, v_key, v_rule.max_bytes;
end
$$;

-- Loads and locks an upload the caller may act on (its owner, or an admin).
-- Internal: SECURITY INVOKER on purpose. Called from the SECURITY DEFINER
-- functions below it runs as their owner; called by the API role directly it
-- refuses.
create or replace function app.upload_for_caller(p_upload_id uuid) returns app.uploads
language plpgsql set search_path = ''
as $$
declare
  v_row app.uploads%rowtype;
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  if app.current_user_id() is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  select u.* into v_row from app.uploads u where u.id = p_upload_id for update;
  if not found or not (app.is_admin() or v_row.owner_id = app.current_user_id()) then
    raise exception 'upload not found' using errcode = 'P0002';
  end if;
  return v_row;
end
$$;

-- Step 2. Remember the storage provider's multipart upload id, so an
-- abandoned upload can be aborted there.
create or replace function app.set_upload_multipart(p_upload_id uuid, p_multipart_id text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_row app.uploads%rowtype := app.upload_for_caller(p_upload_id);
begin
  if p_multipart_id is null or char_length(p_multipart_id) not between 1 and 1024 then
    raise exception 'invalid multipart id' using errcode = '22023';
  end if;
  if v_row.status <> 'initiated' then
    raise exception 'upload is %', v_row.status using errcode = 'WZ103';
  end if;
  update app.uploads u set multipart_id = p_multipart_id where u.id = p_upload_id;
end
$$;

-- Step 3. Called after the API has completed the multipart upload and looked
-- at the object itself. p_size_bytes is the size storage reports;
-- p_content_type is the type the API worked out from the file's content
-- (never the header the browser sent).
-- Returns 'completed', or 'discarded' when the real object breaks the rules
-- (failure_reason says why: size_mismatch, too_large, type_not_allowed). It
-- returns rather than raises so that the "discarded" mark is committed and the
-- object is cleaned up.
create or replace function app.complete_upload(
  p_upload_id uuid, p_size_bytes bigint, p_content_type text
) returns app.upload_status
language plpgsql security definer set search_path = ''
as $$
declare
  v_row app.uploads%rowtype := app.upload_for_caller(p_upload_id);
  v_rule app.upload_rules%rowtype;
  v_type text := lower(btrim(coalesce(p_content_type, '')));
  v_reason text;
begin
  if v_row.status = 'completed' then
    return 'completed';
  end if;
  if v_row.status <> 'initiated' then
    raise exception 'upload is %', v_row.status using errcode = 'WZ103';
  end if;

  select r.* into v_rule from app.upload_rules r
  where r.rule_key = app.upload_rule_key(v_row.purpose, v_row.asset_kind);

  v_reason := case
    when v_rule.rule_key is null then 'no_rule'
    when p_size_bytes is null or p_size_bytes < 1 or p_size_bytes > v_rule.max_bytes then 'too_large'
    when p_size_bytes <> v_row.declared_size_bytes then 'size_mismatch'
    when not (v_type = any (v_rule.content_types)) then 'type_not_allowed'
  end;

  if v_reason is not null then
    update app.uploads u
    set status = 'discarded', discarded_at = now(), failure_reason = v_reason,
        size_bytes = p_size_bytes, content_type = left(v_type, 100)
    where u.id = p_upload_id;
    return 'discarded';
  end if;

  update app.uploads u
  set status = 'completed', completed_at = now(), size_bytes = p_size_bytes, content_type = v_type
  where u.id = p_upload_id;
  return 'completed';
end
$$;

-- Give up on an upload (browser cancelled, storage call failed, save failed).
-- Returns the resulting status. An attached upload cannot be discarded here:
-- delete the lesson asset or the submission instead.
create or replace function app.discard_upload(p_upload_id uuid, p_reason text default null)
returns app.upload_status
language plpgsql security definer set search_path = ''
as $$
declare
  v_row app.uploads%rowtype := app.upload_for_caller(p_upload_id);
begin
  if v_row.status in ('discarded', 'deleted') then
    return v_row.status;
  end if;
  if v_row.status = 'attached' then
    raise exception 'upload is attached' using errcode = 'WZ103';
  end if;
  update app.uploads u
  set status = 'discarded', discarded_at = now(),
      failure_reason = left(coalesce(nullif(btrim(p_reason), ''), 'cancelled'), 200)
  where u.id = p_upload_id;
  return 'discarded';
end
$$;

-- Called after the API has removed the object (and aborted the multipart
-- upload) in storage.
create or replace function app.mark_upload_deleted(p_upload_id uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_row app.uploads%rowtype := app.upload_for_caller(p_upload_id);
begin
  if v_row.status = 'deleted' then
    return;
  end if;
  if v_row.status <> 'discarded' then
    raise exception 'upload is %', v_row.status using errcode = 'WZ103';
  end if;
  update app.uploads u set status = 'deleted', deleted_at = now() where u.id = p_upload_id;
end
$$;

-- Sweeps uploads that were started but never attached. Admin only. Never
-- touches anything younger than one hour, so a large upload in progress on a
-- slow connection is safe. Returns how many were discarded.
create or replace function app.discard_stale_uploads(p_older_than interval default interval '24 hours')
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_count integer;
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  update app.uploads u
  set status = 'discarded', discarded_at = now(), failure_reason = 'stale'
  where u.status in ('initiated', 'completed')
    and u.created_at < now() - greatest(coalesce(p_older_than, interval '24 hours'), interval '1 hour');
  get diagnostics v_count = row_count;
  return v_count;
end
$$;

-- Step 4 for lesson files: turns a completed upload into a lesson asset, in
-- one statement-level unit. The asset's type and size are the verified ones.
-- Returns the new asset id.
create or replace function app.attach_lesson_upload(
  p_upload_id uuid, p_title text, p_duration_seconds integer default null
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_row app.uploads%rowtype;
  v_title text := btrim(coalesce(p_title, ''));
  v_asset uuid;
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  v_row := app.upload_for_caller(p_upload_id);
  if v_row.purpose <> 'lesson_asset' then
    raise exception 'upload not found' using errcode = 'P0002';
  end if;
  if v_row.status <> 'completed' then
    raise exception 'upload is %', v_row.status using errcode = 'WZ103';
  end if;
  if v_row.lesson_id is null then
    raise exception 'lesson not found' using errcode = 'P0002';
  end if;
  if char_length(v_title) not between 1 and 200 then
    raise exception 'title must be 1 to 200 characters' using errcode = '22023';
  end if;
  if p_duration_seconds is not null and p_duration_seconds < 0 then
    raise exception 'duration cannot be negative' using errcode = '22023';
  end if;

  insert into app.lesson_assets
    (lesson_id, kind, title, storage_key, original_name, content_type, size_bytes,
     duration_seconds, sort_order)
  select v_row.lesson_id, v_row.asset_kind, v_title, v_row.storage_key, v_row.original_name,
         v_row.content_type, v_row.size_bytes, p_duration_seconds,
         coalesce((select max(a.sort_order) from app.lesson_assets a
                   where a.lesson_id = v_row.lesson_id), 0) + 10
  returning id into v_asset;

  update app.uploads u set status = 'attached', attached_at = now() where u.id = p_upload_id;
  return v_asset;
end
$$;

-- ---------------------------------------------------------------------------
-- No orphans on delete
-- ---------------------------------------------------------------------------
-- When a lesson asset or a submission row goes away (directly, or because its
-- lesson, module, course or account was deleted), its object is queued for
-- deletion. Objects that predate this register get a row here at that moment.
create or replace function app.release_storage_object() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.storage_key is null then
    return old;
  end if;
  insert into app.uploads
    (owner_id, purpose, asset_kind, storage_key, original_name,
     declared_content_type, declared_size_bytes, content_type, size_bytes,
     status, discarded_at, failure_reason)
  values (
    null,
    case when tg_table_name = 'lesson_assets' then 'lesson_asset' else 'resume' end::app.upload_purpose,
    case when tg_table_name = 'lesson_assets' then (to_jsonb(old) ->> 'kind')::app.asset_kind end,
    old.storage_key,
    coalesce(nullif(old.original_name, ''), 'unknown'),
    coalesce(old.content_type, 'application/octet-stream'),
    coalesce(old.size_bytes, 0),
    old.content_type, old.size_bytes,
    'discarded', now(), 'row_deleted'
  )
  on conflict (storage_key) do update
    set status = 'discarded', discarded_at = now(), failure_reason = 'row_deleted'
    where app.uploads.status not in ('discarded', 'deleted');
  return old;
end
$$;

drop trigger if exists lesson_assets_release on app.lesson_assets;
create trigger lesson_assets_release after delete on app.lesson_assets
  for each row execute function app.release_storage_object();

drop trigger if exists submissions_release on app.submissions;
create trigger submissions_release after delete on app.submissions
  for each row execute function app.release_storage_object();

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to wingz_api;
