-- The student dashboard: the caller's own progress, in one statement.
--
-- app.my_dashboard() takes no argument. It reads only rows that belong to
-- app.current_user_id(), so there is no id for anyone to change. It runs as
-- its owner, like app.course_progress and the leaderboard functions, and
-- applies the same rules they do:
--   * courses, lessons and quizzes appear only while the caller can open the
--     course (app.has_course_access) and the feature is open to them
--     (app.feature_allowed), so an expired or paused enrolment shows nothing;
--   * a rank is given only where app.can_see_quiz_results already lets the
--     caller see that quiz's leaderboard, and is counted the same way;
--   * no answer keys, no other student's name or score, no meeting link.
--
-- Days are India days (Asia/Kolkata): an activity at 18:45 UTC belongs to the
-- next day. Weeks start on Monday.
--
-- What "activity" is built from, and what the tables cannot tell:
--   lessons      a lesson counts once on each day it was opened
--                (access_log), completed (lesson_progress.completed_at) or
--                last continued (lesson_progress.updated_at). Earlier days on
--                which a lesson was continued without being opened again are
--                not recorded anywhere.
--   quizzes      attempts by the day they were submitted.
--   practice     question-bank questions the caller revealed or marked as
--                known, on the day first seen and the day last touched (the
--                table keeps only those two times per question), plus AI
--                practice sessions on the day they finished.
--   counselling  sessions marked completed by the trainer, on the day held.
--
--   42501  not signed in, or the account is blocked
create or replace function app.my_dashboard() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  c_zone constant text := 'Asia/Kolkata';
  v_user uuid := app.current_user_id();
  v_today date := app.today();
  -- 26 calendar weeks ending with this one; 8 for the small chart.
  v_from date := date_trunc('week', app.today()::timestamp)::date - 25 * 7;
  v_chart_from date := date_trunc('week', app.today()::timestamp)::date - 7 * 7;
  v_courses boolean;
  v_quiz boolean;
  v_counselling boolean;
  v_staff boolean;
  v_result jsonb;
begin
  if v_user is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  v_courses := app.feature_allowed('courses');
  v_quiz := app.feature_allowed('quiz');
  v_counselling := app.feature_allowed('counselling');
  v_staff := app.is_staff();

  with
  lesson_days as (
    select distinct x.lesson_id, (x.at at time zone c_zone)::date as day
    from (
      select al.resource_id as lesson_id, al.at
      from app.access_log al
      where al.user_id = v_user and al.resource_type = 'lesson'
      union all
      select lp.lesson_id, lp.completed_at
      from app.lesson_progress lp
      where lp.user_id = v_user and lp.completed_at is not null
      union all
      select lp.lesson_id, lp.updated_at
      from app.lesson_progress lp
      where lp.user_id = v_user
    ) x
  ),
  question_days as (
    select distinct x.question_id, (x.at at time zone c_zone)::date as day
    from (
      select g.question_id, g.first_seen_at as at
      from app.question_progress g
      where g.user_id = v_user and (g.revealed_count > 0 or g.known)
      union all
      select g.question_id, g.updated_at
      from app.question_progress g
      where g.user_id = v_user and (g.revealed_count > 0 or g.known)
    ) x
  ),
  events as (
    select day, 1 as lessons, 0 as quizzes, 0 as practice, 0 as counselling from lesson_days
    union all
    select (a.submitted_at at time zone c_zone)::date, 0, 1, 0, 0
    from app.quiz_attempts a
    where a.user_id = v_user and a.submitted_at is not null
    union all
    select day, 0, 0, 1, 0 from question_days
    union all
    select (s.finished_at at time zone c_zone)::date, 0, 0, 1, 0
    from app.ai_sessions s
    where s.user_id = v_user and s.status = 'finished'
    union all
    select (b.starts_at at time zone c_zone)::date, 0, 0, 0, 1
    from app.bookings b
    where b.student_id = v_user and b.status = 'completed'
  ),
  -- Every day the caller has ever been active, so the longest streak is the
  -- longest ever and not only the longest in the window shown.
  days as (
    select e.day,
           sum(e.lessons)::integer as lessons,
           sum(e.quizzes)::integer as quizzes,
           sum(e.practice)::integer as practice,
           sum(e.counselling)::integer as counselling
    from events e
    where e.day <= v_today
    group by e.day
  ),
  runs as (
    select max(i.day) as last_day, count(*)::integer as length
    from (select d.day, d.day - (row_number() over (order by d.day))::integer as island
          from days d) i
    group by i.island
  ),
  my_courses as (
    select c.id, c.slug, c.title, c.icon, c.sort_order, e.access_until,
           t.total, t.done, t.last_activity_at
    from app.enrollments e
    join app.courses c on c.id = e.course_id
    cross join lateral (
      select count(*)::integer as total,
             (count(*) filter (where lp.status = 'completed'))::integer as done,
             max(greatest(lp.updated_at, lp.completed_at)) as last_activity_at
      from app.lessons l
      join app.course_modules m on m.id = l.module_id
      left join app.lesson_progress lp on lp.lesson_id = l.id and lp.user_id = v_user
      where m.course_id = c.id and l.is_published and m.is_published
    ) t
    where e.user_id = v_user
      and e.status = 'active'
      and c.is_published
      and v_courses
      and app.has_course_access(c.id)
  ),
  my_attempts as (
    select a.id, a.quiz_id, a.score, a.total, a.time_seconds, a.submitted_at
    from app.quiz_attempts a
    where a.user_id = v_user and a.submitted_at is not null
  )
  select jsonb_build_object(
    'today', v_today,
    'activity_from', v_from,
    'activity', coalesce((
      select jsonb_agg(
               jsonb_build_object(
                 'date', d.day, 'lessons', d.lessons, 'quizzes', d.quizzes,
                 'practice', d.practice, 'counselling', d.counselling,
                 'total', d.lessons + d.quizzes + d.practice + d.counselling)
               order by d.day)
      from days d
      where d.day >= v_from
    ), '[]'::jsonb),
    'streak', jsonb_build_object(
      -- The run that reaches today, or yesterday when today has nothing yet:
      -- a streak is not lost until a whole day has passed without activity.
      'current', coalesce((select r.length from runs r where r.last_day >= v_today - 1), 0),
      'longest', coalesce((select max(r.length) from runs r), 0),
      'active_today', exists (select 1 from days d where d.day = v_today)
    ),
    'totals', jsonb_build_object(
      'lessons_completed', coalesce((select sum(mc.done) from my_courses mc), 0),
      'lessons_available', coalesce((select sum(mc.total) from my_courses mc), 0),
      'quizzes_taken', (select count(*) from my_attempts),
      'average_score_percent',
        (select round(avg(ma.score * 100.0 / ma.total))::integer
         from my_attempts ma where ma.total > 0),
      'best_score_percent',
        (select max(round(ma.score * 100.0 / ma.total))::integer
         from my_attempts ma where ma.total > 0),
      'practice_questions',
        (select count(*) from app.question_progress g
         where g.user_id = v_user and (g.revealed_count > 0 or g.known)),
      'ai_sessions',
        (select count(*) from app.ai_sessions s
         where s.user_id = v_user and s.status = 'finished'),
      'counselling_attended',
        (select count(*) from app.bookings b
         where b.student_id = v_user and b.status = 'completed')
    ),
    'courses', coalesce((
      select jsonb_agg(
               jsonb_build_object(
                 'course_id', mc.id, 'slug', mc.slug, 'title', mc.title, 'icon', mc.icon,
                 'lessons_total', mc.total, 'lessons_completed', mc.done,
                 'percent', case when mc.total = 0 then 0 else mc.done * 100 / mc.total end,
                 'access_until', mc.access_until,
                 'days_left', mc.access_until - v_today,
                 'last_activity_at', mc.last_activity_at,
                 'next_lesson', (
                   select jsonb_build_object(
                            'id', l.id, 'title', l.title,
                            'module_id', m.id, 'module_title', m.title)
                   from app.lessons l
                   join app.course_modules m on m.id = l.module_id
                   where m.course_id = mc.id and l.is_published and m.is_published
                     and not exists (
                       select 1 from app.lesson_progress lp
                       where lp.lesson_id = l.id and lp.user_id = v_user
                         and lp.status = 'completed')
                   order by m.sort_order, m.id, l.level, l.sort_order, l.created_at, l.id
                   limit 1
                 ))
               order by mc.sort_order, mc.title, mc.id)
      from my_courses mc
    ), '[]'::jsonb),
    'recent_quizzes', coalesce((
      select jsonb_agg(to_jsonb(r) - 'position' order by r.position)
      from (
        select row_number() over (order by ma.submitted_at desc, ma.id) as position,
               q.id as quiz_id, q.title, c.title as course_title,
               ma.score, ma.total,
               case when ma.total > 0 then round(ma.score * 100.0 / ma.total)::integer end
                 as percent,
               ma.submitted_at,
               -- Counted as app.quiz_leaderboard counts it: better score
               -- first, then the faster time; staff and blocked accounts are
               -- not ranked.
               case when not v_staff and app.can_see_quiz_results(q.id) then (
                 select 1 + count(*)
                 from app.quiz_attempts o
                 join app.profiles p on p.id = o.user_id
                 where o.quiz_id = q.id and o.submitted_at is not null
                   and p.status = 'active' and p.role not in ('admin', 'trainer')
                   and (o.score > ma.score
                        or (o.score = ma.score and o.time_seconds < ma.time_seconds))
               ) end as rank
        from my_attempts ma
        join app.quizzes q on q.id = ma.quiz_id
        join app.courses c on c.id = q.course_id
        where v_quiz and q.is_published and app.has_course_access(q.course_id)
        order by ma.submitted_at desc, ma.id
        limit 5
      ) r
    ), '[]'::jsonb),
    'upcoming', jsonb_build_object(
      'counselling', (
        select jsonb_build_object(
                 'booking_id', b.id, 'starts_at', b.starts_at, 'ends_at', b.ends_at,
                 'trainer_name', coalesce(nullif(btrim(t.full_name), ''), 'Trainer'))
        from app.bookings b
        join app.profiles t on t.id = b.trainer_id
        where v_counselling and b.student_id = v_user and b.status = 'booked'
          and b.ends_at > now()
        order by b.starts_at, b.id
        limit 1
      ),
      'quizzes', coalesce((
        select jsonb_agg(to_jsonb(o) order by o.closes_at, o.id)
        from (
          select q.id, q.title, c.title as course_title, q.ends_at as closes_at
          from app.quizzes q
          join app.courses c on c.id = q.course_id
          where v_quiz and q.is_published
            and q.starts_at <= now() and q.ends_at > now()
            and exists (
              select 1 from app.enrollments e
              where e.user_id = v_user and e.course_id = q.course_id and e.status = 'active')
            and app.has_course_access(q.course_id)
            and not exists (
              select 1 from app.quiz_attempts a
              where a.quiz_id = q.id and a.user_id = v_user)
          order by q.ends_at, q.id
          limit 3
        ) o
      ), '[]'::jsonb)
    ),
    'weekly', (
      select jsonb_agg(
               jsonb_build_object(
                 'week_start', w.week_start,
                 'lessons', coalesce(s.lessons, 0), 'quizzes', coalesce(s.quizzes, 0),
                 'practice', coalesce(s.practice, 0), 'counselling', coalesce(s.counselling, 0))
               order by w.week_start)
      from (select v_chart_from + 7 * n as week_start from generate_series(0, 7) n) w
      left join lateral (
        select sum(d.lessons)::integer as lessons, sum(d.quizzes)::integer as quizzes,
               sum(d.practice)::integer as practice, sum(d.counselling)::integer as counselling
        from days d
        where d.day >= w.week_start and d.day < w.week_start + 7
      ) s on true
    )
  ) into v_result;
  return v_result;
end
$$;

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to wingz_api;
