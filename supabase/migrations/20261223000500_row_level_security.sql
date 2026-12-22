-- Row-level security: on for every table, deny by default.
--
-- This is the second layer. The API checks permissions first; these policies
-- make sure that a mistake in an API query still cannot return or change rows
-- the caller is not entitled to. Policies exist only for wingz_api. The
-- browser-facing Supabase roles (anon, authenticated) have no access at all.

create function app.can_view_lesson(p_lesson_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select app.is_staff() or exists (
    select 1
    from app.lessons l
    join app.course_modules m on m.id = l.module_id
    join app.courses c on c.id = m.course_id
    where l.id = p_lesson_id
      and l.is_published and m.is_published and c.is_published
      and app.has_course_access(c.id)
  )
$$;

do $$
declare
  t record;
begin
  for t in select tablename from pg_tables where schemaname = 'app' loop
    execute format('alter table app.%I enable row level security', t.tablename);
  end loop;
end
$$;

-- profiles ------------------------------------------------------------------
create policy profiles_select on app.profiles for select to wingz_api
  using (app.is_staff() or (id = app.current_user_id() and app.is_active()));
create policy profiles_update on app.profiles for update to wingz_api
  using (app.is_admin() or (id = app.current_user_id() and app.is_active()))
  with check (app.is_admin() or (id = app.current_user_id() and app.is_active()));

-- catalog -------------------------------------------------------------------
create policy courses_select on app.courses for select to wingz_api
  using (app.is_staff() or (is_published and app.is_active()));
create policy courses_write on app.courses for all to wingz_api
  using (app.is_admin()) with check (app.is_admin());

create policy course_modules_select on app.course_modules for select to wingz_api
  using (app.is_staff() or (is_published and app.is_active()));
create policy course_modules_write on app.course_modules for all to wingz_api
  using (app.is_admin()) with check (app.is_admin());

create policy lessons_select on app.lessons for select to wingz_api
  using (app.can_view_lesson(id));
create policy lessons_write on app.lessons for all to wingz_api
  using (app.is_admin()) with check (app.is_admin());

create policy lesson_assets_select on app.lesson_assets for select to wingz_api
  using (app.can_view_lesson(lesson_id));
create policy lesson_assets_write on app.lesson_assets for all to wingz_api
  using (app.is_admin()) with check (app.is_admin());

create policy lesson_progress_select on app.lesson_progress for select to wingz_api
  using (app.is_staff() or (user_id = app.current_user_id() and app.is_active()));
create policy lesson_progress_insert on app.lesson_progress for insert to wingz_api
  with check (user_id = app.current_user_id() and app.can_view_lesson(lesson_id));
create policy lesson_progress_update on app.lesson_progress for update to wingz_api
  using (user_id = app.current_user_id() and app.can_view_lesson(lesson_id))
  with check (user_id = app.current_user_id() and app.can_view_lesson(lesson_id));

-- enrollments and payments --------------------------------------------------
create policy enrollments_select on app.enrollments for select to wingz_api
  using (app.is_staff() or (user_id = app.current_user_id() and app.is_active()));
create policy enrollments_write on app.enrollments for all to wingz_api
  using (app.is_admin()) with check (app.is_admin());

create policy payments_select on app.payments for select to wingz_api
  using (app.is_admin() or (user_id = app.current_user_id() and app.is_active()));
create policy payments_write on app.payments for all to wingz_api
  using (app.is_admin()) with check (app.is_admin());

-- quizzes -------------------------------------------------------------------
create policy quizzes_select on app.quizzes for select to wingz_api
  using (
    app.is_staff()
    or (is_published and app.has_course_access(course_id) and app.feature_allowed('quiz'))
  );
create policy quizzes_write on app.quizzes for all to wingz_api
  using (app.is_staff()) with check (app.is_staff());

create policy quiz_questions_select on app.quiz_questions for select to wingz_api
  using (app.quiz_open_for_caller(quiz_id) and app.feature_allowed('quiz'));
create policy quiz_questions_write on app.quiz_questions for all to wingz_api
  using (app.is_staff()) with check (app.is_staff());

-- Answer keys: staff only. Students have no policy, so they see no rows.
create policy quiz_answer_keys_staff on app.quiz_answer_keys for all to wingz_api
  using (app.is_staff()) with check (app.is_staff());

create policy quiz_attempts_select on app.quiz_attempts for select to wingz_api
  using (app.is_staff() or (user_id = app.current_user_id() and app.is_active()));
-- A student may open an attempt but never write a score: scoring is done by a
-- server-side function added with the quiz feature.
create policy quiz_attempts_insert on app.quiz_attempts for insert to wingz_api
  with check (
    user_id = app.current_user_id()
    and submitted_at is null and score is null and total is null and time_seconds is null
    and app.quiz_open_for_caller(quiz_id) and app.feature_allowed('quiz')
  );
create policy quiz_attempts_admin_delete on app.quiz_attempts for delete to wingz_api
  using (app.is_admin());

create policy quiz_attempt_answers_select on app.quiz_attempt_answers for select to wingz_api
  using (
    app.is_staff() or exists (
      select 1 from app.quiz_attempts a
      where a.id = attempt_id and a.user_id = app.current_user_id()
    )
  );
create policy quiz_attempt_answers_insert on app.quiz_attempt_answers for insert to wingz_api
  with check (
    exists (
      select 1 from app.quiz_attempts a
      where a.id = attempt_id and a.user_id = app.current_user_id() and a.submitted_at is null
    )
  );

-- placement -----------------------------------------------------------------
create policy companies_select on app.companies for select to wingz_api
  using (app.is_staff() or (is_published and app.feature_allowed('companies')));
create policy companies_write on app.companies for all to wingz_api
  using (app.is_admin()) with check (app.is_admin());

create policy question_bank_items_select on app.question_bank_items for select to wingz_api
  using (app.is_staff() or (is_published and app.feature_allowed('question_bank')));
create policy question_bank_items_write on app.question_bank_items for all to wingz_api
  using (app.is_staff()) with check (app.is_staff());

create policy question_bank_answers_staff on app.question_bank_answers for all to wingz_api
  using (app.is_staff()) with check (app.is_staff());

-- submissions ---------------------------------------------------------------
create policy submissions_select on app.submissions for select to wingz_api
  using (app.is_staff() or (user_id = app.current_user_id() and app.is_active()));
create policy submissions_insert on app.submissions for insert to wingz_api
  with check (
    user_id = app.current_user_id() and app.is_active()
    and status = 'pending' and feedback is null and reviewed_by is null and reviewed_at is null
  );
create policy submissions_review on app.submissions for update to wingz_api
  using (app.is_staff()) with check (app.is_staff());
create policy submissions_admin_delete on app.submissions for delete to wingz_api
  using (app.is_admin());

-- library -------------------------------------------------------------------
create policy library_items_select on app.library_items for select to wingz_api
  using (app.is_staff() or (is_published and app.feature_allowed('library')));
create policy library_items_write on app.library_items for all to wingz_api
  using (app.is_admin()) with check (app.is_admin());

-- counselling ---------------------------------------------------------------
create policy counselling_slots_select on app.counselling_slots for select to wingz_api
  using (app.is_staff() or (status = 'open' and app.feature_allowed('counselling')));
create policy counselling_slots_insert on app.counselling_slots for insert to wingz_api
  with check (app.is_admin() or (app.is_staff() and trainer_id = app.current_user_id()));
create policy counselling_slots_update on app.counselling_slots for update to wingz_api
  using (app.is_admin() or (app.is_staff() and trainer_id = app.current_user_id()))
  with check (app.is_admin() or (app.is_staff() and trainer_id = app.current_user_id()));
create policy counselling_slots_delete on app.counselling_slots for delete to wingz_api
  using (app.is_admin());

create policy bookings_select on app.bookings for select to wingz_api
  using (
    app.is_admin()
    or (user_id = app.current_user_id() and app.is_active())
    or (app.is_staff() and app.slot_trainer_id(slot_id) = app.current_user_id())
  );
create policy bookings_insert on app.bookings for insert to wingz_api
  with check (
    user_id = app.current_user_id() and status = 'booked' and app.feature_allowed('counselling')
  );
create policy bookings_update on app.bookings for update to wingz_api
  using (
    app.is_admin()
    or (user_id = app.current_user_id() and app.is_active())
    or (app.is_staff() and app.slot_trainer_id(slot_id) = app.current_user_id())
  )
  with check (
    app.is_admin()
    or (user_id = app.current_user_id() and status in ('booked', 'cancelled'))
    or (app.is_staff() and app.slot_trainer_id(slot_id) = app.current_user_id())
  );

-- AI sessions ---------------------------------------------------------------
create policy ai_sessions_select on app.ai_sessions for select to wingz_api
  using (app.is_admin() or (user_id = app.current_user_id() and app.is_active()));
create policy ai_sessions_insert on app.ai_sessions for insert to wingz_api
  with check (user_id = app.current_user_id() and app.feature_allowed('ai_practice'));
create policy ai_sessions_update on app.ai_sessions for update to wingz_api
  using (user_id = app.current_user_id() and app.is_active())
  with check (user_id = app.current_user_id());

create policy ai_messages_select on app.ai_messages for select to wingz_api
  using (
    app.is_admin()
    or (app.ai_session_owner(session_id) = app.current_user_id() and app.is_active())
  );
create policy ai_messages_insert on app.ai_messages for insert to wingz_api
  with check (
    app.ai_session_owner(session_id) = app.current_user_id() and app.feature_allowed('ai_practice')
  );

-- feature access ------------------------------------------------------------
create policy feature_access_select on app.feature_access for select to wingz_api
  using (app.is_active());
create policy feature_access_write on app.feature_access for all to wingz_api
  using (app.is_admin()) with check (app.is_admin());

create policy feature_access_courses_select on app.feature_access_courses for select to wingz_api
  using (app.is_active());
create policy feature_access_courses_write on app.feature_access_courses for all to wingz_api
  using (app.is_admin()) with check (app.is_admin());

-- devices: rows are written only by app.register_device ----------------------
create policy user_devices_select on app.user_devices for select to wingz_api
  using (app.is_staff() or (user_id = app.current_user_id() and app.is_active()));
create policy user_devices_admin_delete on app.user_devices for delete to wingz_api
  using (app.is_admin());

-- audit and access logs -----------------------------------------------------
create policy audit_log_insert on app.audit_log for insert to wingz_api
  with check (actor_id = app.current_user_id());
create policy audit_log_select on app.audit_log for select to wingz_api
  using (app.is_admin());

-- access_log rows are written only by app.log_access.
create policy access_log_select on app.access_log for select to wingz_api
  using (app.is_admin());

create policy security_flags_select on app.security_flags for select to wingz_api
  using (app.is_admin());
create policy security_flags_update on app.security_flags for update to wingz_api
  using (app.is_admin()) with check (app.is_admin());

-- idempotency ---------------------------------------------------------------
create policy idempotency_keys_own on app.idempotency_keys for all to wingz_api
  using (user_id = app.current_user_id() and app.is_active())
  with check (user_id = app.current_user_id() and app.is_active());

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
revoke all on all tables in schema app from public;
revoke all on all functions in schema app from public;

grant select, insert, update, delete on all tables in schema app to wingz_api;
-- Logs are append-only for the API.
revoke update, delete on app.audit_log from wingz_api;
revoke insert, update, delete on app.access_log from wingz_api;
revoke insert, delete on app.security_flags from wingz_api;
revoke insert, update on app.user_devices from wingz_api;
revoke insert, delete on app.profiles from wingz_api;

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
