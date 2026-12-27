-- Client features, phase 1: the CAT preparation corner.
--
-- The corner is a view over things that already exist:
--   * practice sets tagged CAT (reading comprehension and parajumbles), with
--     the caller's own best score and progress, worked out on read;
--   * courses an admin has marked for the corner. Lessons, videos and PDFs
--     stay in the course system and keep its enrolment rules: the corner
--     lists a course and says whether the caller can open it, nothing more.
--
-- A course gains a "corner" field: none, cat or mba. The MBA corner uses the
-- same field.

insert into app.feature_access (feature_key, title, mode, sort_order) values
  ('cat_corner', 'CAT corner', 'enrolled', 130)
on conflict (feature_key) do nothing;

create type app.course_corner as enum ('none', 'cat', 'mba');

alter table app.courses add column corner app.course_corner not null default 'none';
create index courses_corner_idx on app.courses (corner, sort_order) where corner <> 'none';

-- Published courses marked for a corner, in course order, each with whether
-- the caller can open it. The same facts the course list already gives every
-- signed-in user.
create or replace function app.corner_courses(p_corner app.course_corner) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'slug', c.slug, 'title', c.title, 'description', c.description,
           'icon', c.icon, 'has_access', app.has_course_access(c.id),
           'lesson_count', (
             select count(*) from app.lessons l
             join app.course_modules m on m.id = l.module_id
             where m.course_id = c.id and l.is_published and m.is_published))
         order by c.sort_order, c.title, c.id), '[]'::jsonb)
  from app.courses c
  where c.corner = p_corner and c.corner <> 'none' and c.is_published and app.is_active()
$$;

-- The CAT corner in one statement: the caller's progress by kind, one page of
-- CAT sets (filtered by kind and level) with the caller's best score, and the
-- CAT courses.
--   {"progress": {"rc": {...}, "parajumble": {...}},
--    "sets": [...], "sets_total": n, "courses": [...]}
--   42501  not signed in, or the CAT corner is not open to the caller
create or replace function app.cat_corner(
  p_kind app.practice_kind default null,
  p_level app.level default null,
  p_limit integer default 25,
  p_offset integer default 0
) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_result jsonb;
begin
  if v_user is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not app.feature_allowed('cat_corner') then
    raise exception 'the CAT corner is not open to you' using errcode = '42501';
  end if;

  with
  cat_sets as (
    select s.id, s.kind, s.title, s.level, s.time_limit_minutes, s.created_at
    from app.practice_sets s
    where s.track = 'cat' and s.is_published
  ),
  mine as (
    select a.set_id, cs.kind,
           count(*) as attempts,
           max(round(a.score * 100.0 / nullif(a.total, 0)))::integer as best_percent,
           avg(a.score * 100.0 / nullif(a.total, 0)) as average_percent,
           max(a.submitted_at) as last_attempt_at
    from app.practice_attempts a
    join cat_sets cs on cs.id = a.set_id
    where a.user_id = v_user and a.submitted_at is not null
    group by a.set_id, cs.kind
  ),
  kinds as (
    select k.kind,
           (select count(*) from cat_sets cs where cs.kind = k.kind) as sets_total,
           (select count(*) from mine m where m.kind = k.kind) as sets_attempted,
           -- the mean of the caller's attempts of this kind
           (select round(avg(a.score * 100.0 / nullif(a.total, 0)))::integer
            from app.practice_attempts a
            join cat_sets cs on cs.id = a.set_id
            where a.user_id = v_user and a.submitted_at is not null and cs.kind = k.kind)
             as average_percent
    from unnest(enum_range(null::app.practice_kind)) as k (kind)
  ),
  filtered as (
    select cs.* from cat_sets cs
    where (p_kind is null or cs.kind = p_kind) and (p_level is null or cs.level = p_level)
  )
  select jsonb_build_object(
    'progress', (
      select jsonb_object_agg(k.kind, jsonb_build_object(
               'sets_total', k.sets_total, 'sets_attempted', k.sets_attempted,
               'average_percent', k.average_percent))
      from kinds k),
    'sets', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id, 'kind', p.kind, 'title', p.title, 'level', p.level,
               'time_limit_minutes', p.time_limit_minutes,
               'question_count',
                 (select count(*) from app.practice_questions q where q.set_id = p.id),
               'attempts', coalesce(m.attempts, 0),
               'best_percent', m.best_percent,
               'last_attempt_at', m.last_attempt_at)
             order by p.created_at desc, p.id)
      from (
        select f.* from filtered f order by f.created_at desc, f.id
        limit v_limit offset v_offset
      ) p
      left join mine m on m.set_id = p.id
    ), '[]'::jsonb),
    'sets_total', (select count(*) from filtered),
    'courses', app.corner_courses('cat')
  ) into v_result;
  return v_result;
end
$$;

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to wingz_api;

do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on all functions in schema app from %I', r);
    end if;
  end loop;
end
$$;
