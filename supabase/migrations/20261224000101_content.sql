-- Phase 2, content manager.
--
-- Courses > modules > lessons > assets, the three levels, notes, draft and
-- published states and sort orders already exist from Phase 1. This adds:
--   * reordering as one atomic call per parent (no half-saved order);
--   * a guard so a file asset can only come from a verified upload
--     (app.attach_lesson_upload, next migration), never from a hand-written
--     insert that names an arbitrary object in storage.
--
-- Error codes raised by Phase 2 functions (SQLSTATE):
--   42501  caller is not allowed
--   P0002  the thing does not exist, or is hidden from the caller
--   22023  bad argument
--   WZxxx  the request is valid but the current state forbids it (listed in
--          each migration next to the function that raises it)

create or replace function app.asset_lesson_id(p_asset_id uuid) returns uuid
language sql stable security definer set search_path = ''
as $$
  select a.lesson_id from app.lesson_assets a where a.id = p_asset_id
$$;

-- ---------------------------------------------------------------------------
-- Reordering. p_ids is the wanted order; rows get sort_order 10, 20, 30, ...
-- Every id must belong to the given parent, otherwise nothing changes.
-- ---------------------------------------------------------------------------
create or replace function app.assert_reorder_ids(p_ids uuid[]) returns void
language plpgsql set search_path = ''
as $$
begin
  if p_ids is null or cardinality(p_ids) = 0 or cardinality(p_ids) > 1000 then
    raise exception 'between 1 and 1000 ids are required' using errcode = '22023';
  end if;
  if (select count(distinct x) from unnest(p_ids) as t (x)) <> cardinality(p_ids) then
    raise exception 'ids must be unique and not null' using errcode = '22023';
  end if;
end
$$;

create or replace function app.reorder_courses(p_ids uuid[]) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_found integer;
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  perform app.assert_reorder_ids(p_ids);
  select count(*) into v_found
  from (select 1 from app.courses c where c.id = any (p_ids) for update) s;
  if v_found <> cardinality(p_ids) then
    raise exception 'unknown course id' using errcode = '22023';
  end if;
  update app.courses c set sort_order = o.ord::integer * 10
  from unnest(p_ids) with ordinality as o (id, ord)
  where c.id = o.id;
  return v_found;
end
$$;

create or replace function app.reorder_modules(p_course_id uuid, p_ids uuid[]) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_found integer;
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  perform app.assert_reorder_ids(p_ids);
  select count(*) into v_found
  from (
    select 1 from app.course_modules m
    where m.course_id = p_course_id and m.id = any (p_ids) for update
  ) s;
  if v_found <> cardinality(p_ids) then
    raise exception 'every module must belong to the course' using errcode = '22023';
  end if;
  update app.course_modules m set sort_order = o.ord::integer * 10
  from unnest(p_ids) with ordinality as o (id, ord)
  where m.id = o.id;
  return v_found;
end
$$;

-- Lessons are listed per level, so the caller normally sends the lessons of
-- one level; only membership of the module is enforced.
create or replace function app.reorder_lessons(p_module_id uuid, p_ids uuid[]) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_found integer;
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  perform app.assert_reorder_ids(p_ids);
  select count(*) into v_found
  from (
    select 1 from app.lessons l
    where l.module_id = p_module_id and l.id = any (p_ids) for update
  ) s;
  if v_found <> cardinality(p_ids) then
    raise exception 'every lesson must belong to the module' using errcode = '22023';
  end if;
  update app.lessons l set sort_order = o.ord::integer * 10
  from unnest(p_ids) with ordinality as o (id, ord)
  where l.id = o.id;
  return v_found;
end
$$;

create or replace function app.reorder_assets(p_lesson_id uuid, p_ids uuid[]) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_found integer;
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  perform app.assert_reorder_ids(p_ids);
  select count(*) into v_found
  from (
    select 1 from app.lesson_assets a
    where a.lesson_id = p_lesson_id and a.id = any (p_ids) for update
  ) s;
  if v_found <> cardinality(p_ids) then
    raise exception 'every asset must belong to the lesson' using errcode = '22023';
  end if;
  update app.lesson_assets a set sort_order = o.ord::integer * 10
  from unnest(p_ids) with ordinality as o (id, ord)
  where a.id = o.id;
  return v_found;
end
$$;

-- ---------------------------------------------------------------------------
-- Asset guard
-- ---------------------------------------------------------------------------
-- The API role may insert link assets and may edit an asset's title, order,
-- duration and link. Everything that describes a stored file is written only
-- by app.attach_lesson_upload, which copies it from a verified upload.
-- (Inside that SECURITY DEFINER function current_user is the owner, not
-- wingz_api, so it passes.)
create or replace function app.lesson_assets_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user <> 'wingz_api' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.kind <> 'link' or new.storage_key is not null then
      raise exception 'file assets are created with app.attach_lesson_upload'
        using errcode = '42501';
    end if;
    return new;
  end if;
  if new.id is distinct from old.id
     or new.lesson_id is distinct from old.lesson_id
     or new.kind is distinct from old.kind
     or new.storage_key is distinct from old.storage_key
     or new.original_name is distinct from old.original_name
     or new.content_type is distinct from old.content_type
     or new.size_bytes is distinct from old.size_bytes
     or new.created_at is distinct from old.created_at then
    raise exception 'this field of an asset cannot be changed' using errcode = '42501';
  end if;
  return new;
end
$$;

drop trigger if exists lesson_assets_guard on app.lesson_assets;
create trigger lesson_assets_guard before insert or update on app.lesson_assets
  for each row execute function app.lesson_assets_guard();

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to wingz_api;
