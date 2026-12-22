-- Phase 2, progress.
--
-- app.lesson_progress (Phase 1) records started / completed per student and
-- lesson. This adds the playback position per asset, so a video or audio file
-- resumes where the student stopped, and the completion percentage.

create table if not exists app.asset_progress (
  user_id uuid not null references app.profiles (id) on delete cascade,
  asset_id uuid not null references app.lesson_assets (id) on delete cascade,
  position_seconds integer not null default 0 check (position_seconds >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, asset_id)
);

drop trigger if exists asset_progress_touch on app.asset_progress;
create trigger asset_progress_touch before update on app.asset_progress
  for each row execute function app.touch_updated_at();

alter table app.asset_progress enable row level security;

-- Same shape as lesson_progress: read your own (staff read all), write your
-- own and only for an asset of a lesson you may open right now.
drop policy if exists asset_progress_select on app.asset_progress;
create policy asset_progress_select on app.asset_progress for select to wingz_api
  using (app.is_staff() or (user_id = app.current_user_id() and app.is_active()));
drop policy if exists asset_progress_insert on app.asset_progress;
create policy asset_progress_insert on app.asset_progress for insert to wingz_api
  with check (user_id = app.current_user_id()
              and app.can_view_lesson(app.asset_lesson_id(asset_id)));
drop policy if exists asset_progress_update on app.asset_progress;
create policy asset_progress_update on app.asset_progress for update to wingz_api
  using (user_id = app.current_user_id() and app.can_view_lesson(app.asset_lesson_id(asset_id)))
  with check (user_id = app.current_user_id()
              and app.can_view_lesson(app.asset_lesson_id(asset_id)));

revoke all on app.asset_progress from public;
grant select, insert, update on app.asset_progress to wingz_api;

-- Marks a lesson started, or completed. "Completed" is never undone by a
-- later "started". Returns the stored status.
create or replace function app.record_lesson_progress(
  p_lesson_id uuid, p_completed boolean default false
) returns app.progress_status
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_status app.progress_status;
begin
  if v_user is null or not app.is_active() or not app.can_view_lesson(p_lesson_id) then
    raise exception 'lesson not available' using errcode = '42501';
  end if;
  if not exists (select 1 from app.lessons l where l.id = p_lesson_id) then
    raise exception 'lesson not found' using errcode = 'P0002';
  end if;

  insert into app.lesson_progress as lp (user_id, lesson_id, status, completed_at)
  values (
    v_user, p_lesson_id,
    case when coalesce(p_completed, false) then 'completed' else 'started' end::app.progress_status,
    case when coalesce(p_completed, false) then now() end
  )
  on conflict (user_id, lesson_id) do update
    set status = case when excluded.status = 'completed' then excluded.status else lp.status end,
        completed_at = coalesce(lp.completed_at, excluded.completed_at)
  returning lp.status into v_status;
  return v_status;
end
$$;

-- Saves where the caller stopped in a video or audio asset. Also marks the
-- lesson as started.
create or replace function app.save_asset_position(p_asset_id uuid, p_position_seconds integer)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_lesson uuid;
  v_kind app.asset_kind;
begin
  select a.lesson_id, a.kind into v_lesson, v_kind
  from app.lesson_assets a where a.id = p_asset_id;
  -- Same answer for "does not exist" and "not yours to open".
  if v_user is null or not app.is_active() or v_lesson is null
     or not app.can_view_lesson(v_lesson) then
    raise exception 'asset not available' using errcode = '42501';
  end if;
  if v_kind not in ('video', 'audio') then
    raise exception 'only video and audio have a position' using errcode = '22023';
  end if;
  if p_position_seconds is null or p_position_seconds < 0 then
    raise exception 'position must be zero or more' using errcode = '22023';
  end if;

  insert into app.asset_progress as ap (user_id, asset_id, position_seconds)
  values (v_user, p_asset_id, p_position_seconds)
  on conflict (user_id, asset_id) do update set position_seconds = excluded.position_seconds;

  insert into app.lesson_progress as lp (user_id, lesson_id, last_position_seconds)
  values (v_user, v_lesson, p_position_seconds)
  on conflict (user_id, lesson_id) do update
    set last_position_seconds = excluded.last_position_seconds;
end
$$;

-- Completion per course: published lessons (in published modules) completed,
-- out of all published lessons. One row per enrolment that is not cancelled.
--   p_user_id null    the caller; only courses they can open right now
--   p_user_id given   staff only; any student
-- percent is rounded down, so 100 means every lesson is completed.
create or replace function app.course_progress(p_user_id uuid default null)
returns table (course_id uuid, total_lessons integer, completed_lessons integer, percent integer)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_caller uuid := app.current_user_id();
  v_user uuid := coalesce(p_user_id, app.current_user_id());
  v_staff boolean := app.is_staff();
begin
  if v_caller is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if v_user <> v_caller and not v_staff then
    raise exception 'staff only' using errcode = '42501';
  end if;

  return query
  select e.course_id,
         t.total::integer,
         t.done::integer,
         case when t.total = 0 then 0 else (t.done * 100 / t.total)::integer end
  from app.enrollments e
  join app.courses c on c.id = e.course_id
  cross join lateral (
    select count(*) as total,
           count(*) filter (where lp.status = 'completed') as done
    from app.lessons l
    join app.course_modules m on m.id = l.module_id
    left join app.lesson_progress lp on lp.lesson_id = l.id and lp.user_id = v_user
    where m.course_id = e.course_id and l.is_published and m.is_published
  ) t
  where e.user_id = v_user
    and e.status <> 'cancelled'
    and (v_staff or (c.is_published and app.has_course_access(e.course_id)))
  order by c.sort_order, c.title;
end
$$;

-- The same count per module and level of one course, for the course page.
--   p_user_id null    the caller, who must have access to the course
--   p_user_id given   staff only
create or replace function app.module_progress(p_course_id uuid, p_user_id uuid default null)
returns table (module_id uuid, level app.level, total_lessons integer, completed_lessons integer)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_caller uuid := app.current_user_id();
  v_user uuid := coalesce(p_user_id, app.current_user_id());
begin
  if v_caller is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if v_user <> v_caller and not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  if not app.has_course_access(p_course_id) then
    raise exception 'course not available' using errcode = '42501';
  end if;

  return query
  select m.id, l.level, count(*)::integer,
         (count(*) filter (where lp.status = 'completed'))::integer
  from app.course_modules m
  join app.lessons l on l.module_id = m.id
  left join app.lesson_progress lp on lp.lesson_id = l.id and lp.user_id = v_user
  where m.course_id = p_course_id and m.is_published and l.is_published
  group by m.id, m.sort_order, l.level
  order by m.sort_order, m.id, l.level;
end
$$;

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to wingz_api;
