-- Phase 2, leaderboard: real rankings from submitted attempts, replacing the
-- old app's demo list.
--
-- Students never get to select other students' attempts or profiles (row-level
-- security stops that). These functions are the only window, and they return
-- a display name, a score and a time: no email, no phone, no user id.
-- Rank is by score, then by the faster time. Staff previews and blocked
-- accounts are left out.

-- May the caller see the results of this quiz? Staff always; otherwise the
-- quiz is published, the caller has the course, and the leaderboard feature
-- is open to them.
create or replace function app.can_see_quiz_results(p_quiz_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select app.is_staff() or exists (
    select 1
    from app.quizzes q
    where q.id = p_quiz_id
      and q.is_published
      and app.has_course_access(q.course_id)
      and app.feature_allowed('leaderboard')
  )
$$;

-- The ranking of one quiz: the top p_limit (1 to 100) and, always, the
-- caller's own row.
--   P0002  no such quiz (or not published, for a student)
--   42501  the caller may not see this quiz's results
create or replace function app.quiz_leaderboard(p_quiz_id uuid, p_limit integer default 50)
returns table (
  rank bigint, display_name text, score integer, total integer, time_seconds integer,
  is_me boolean
)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_user uuid := app.current_user_id();
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
begin
  if v_user is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not exists (
    select 1 from app.quizzes q where q.id = p_quiz_id and (q.is_published or app.is_staff())
  ) then
    raise exception 'quiz not found' using errcode = 'P0002';
  end if;
  if not app.can_see_quiz_results(p_quiz_id) then
    raise exception 'the leaderboard is not open to you' using errcode = '42501';
  end if;
  perform app.finalize_overdue_attempts(p_quiz_id);

  return query
  select r.rank, r.display_name, r.score, r.total, r.time_seconds, r.is_me
  from (
    select rank() over (order by a.score desc, a.time_seconds asc) as rank,
           coalesce(nullif(btrim(p.full_name), ''), 'Student') as display_name,
           a.score, a.total, a.time_seconds, a.submitted_at,
           a.user_id = v_user as is_me
    from app.quiz_attempts a
    join app.profiles p on p.id = a.user_id
    where a.quiz_id = p_quiz_id
      and a.submitted_at is not null
      and p.status = 'active'
      and p.role not in ('admin', 'trainer')
  ) r
  where r.rank <= v_limit or r.is_me
  order by r.rank, r.submitted_at;
end
$$;

-- "Last week's toppers" for the home page: the top p_top (1 to 10) of every
-- quiz that closed in the last p_days (1 to 31) days and that the caller may
-- see. Returns no rows, rather than an error, for a caller with no such quiz.
create or replace function app.recent_toppers(p_days integer default 7, p_top integer default 3)
returns table (
  quiz_id uuid, quiz_title text, course_id uuid, course_title text, level app.level,
  closed_at timestamptz, rank bigint, display_name text,
  score integer, total integer, time_seconds integer
)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_days integer := least(greatest(coalesce(p_days, 7), 1), 31);
  v_top integer := least(greatest(coalesce(p_top, 3), 1), 10);
  r record;
begin
  if app.current_user_id() is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  -- A quiz that has closed has no running attempts; close any left open.
  for r in
    select q.id from app.quizzes q
    where q.is_published and q.ends_at <= now()
      and q.ends_at > now() - make_interval(days => v_days)
      and exists (select 1 from app.quiz_attempts a
                  where a.quiz_id = q.id and a.submitted_at is null)
  loop
    perform app.finalize_overdue_attempts(r.id);
  end loop;

  return query
  select t.quiz_id, t.quiz_title, t.course_id, t.course_title, t.level, t.closed_at,
         t.rank, t.display_name, t.score, t.total, t.time_seconds
  from (
    select q.id as quiz_id, q.title as quiz_title, c.id as course_id, c.title as course_title,
           q.level, q.ends_at as closed_at, c.sort_order,
           rank() over (partition by q.id order by a.score desc, a.time_seconds asc) as rank,
           coalesce(nullif(btrim(p.full_name), ''), 'Student') as display_name,
           a.score, a.total, a.time_seconds, a.submitted_at
    from app.quizzes q
    join app.courses c on c.id = q.course_id
    join app.quiz_attempts a on a.quiz_id = q.id and a.submitted_at is not null
    join app.profiles p on p.id = a.user_id
    where q.is_published
      and q.ends_at <= now()
      and q.ends_at > now() - make_interval(days => v_days)
      and p.status = 'active'
      and p.role not in ('admin', 'trainer')
      and app.can_see_quiz_results(q.id)
  ) t
  where t.rank <= v_top
  order by t.closed_at desc, t.sort_order, t.quiz_id, t.rank, t.submitted_at;
end
$$;

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to wingz_api;
