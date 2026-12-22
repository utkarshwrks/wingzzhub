-- Phase 2, resume and LinkedIn review.
--
-- A student submits a resume (a file, through a verified upload) or a
-- LinkedIn profile link. Trainers and admins read the queue, write feedback
-- and mark it reviewed. Students see only their own.
--
-- Changes to the Phase 1 rules:
--   * a student can no longer insert a submission that names a stored file.
--     A file submission is created only by app.submit_resume from the caller's
--     own completed upload, so a submission can never point at somebody
--     else's object;
--   * a reviewer can change the status and the feedback, nothing else, and
--     the reviewer's id and the time are stamped by the database;
--   * a student may have at most 3 pending submissions of one kind.
--
-- State errors:  WZ103 the upload is not completed (see the uploads migration)
--                WZ401 too many pending submissions of this kind

-- NOT VALID: applies to every new or changed row without failing the
-- migration on rows that might already exist.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'submissions_resume_has_file'
                 and conrelid = 'app.submissions'::regclass) then
    alter table app.submissions add constraint submissions_resume_has_file
      check (kind <> 'resume' or storage_key is not null) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'submissions_linkedin_has_url'
                 and conrelid = 'app.submissions'::regclass) then
    alter table app.submissions add constraint submissions_linkedin_has_url
      check (kind <> 'linkedin'
             or (storage_key is null and url ~* '^https://([a-z0-9-]+\.)*linkedin\.com/'
                 and char_length(url) <= 500)) not valid;
  end if;
end
$$;

create index if not exists submissions_kind_queue_idx
  on app.submissions (kind, status, created_at);

-- Direct inserts by the API role: LinkedIn links only, for yourself, pending.
drop policy if exists submissions_insert on app.submissions;
create policy submissions_insert on app.submissions for insert to wingz_api
  with check (
    user_id = app.current_user_id() and app.is_active()
    and kind = 'linkedin' and storage_key is null and url is not null
    and original_name is null and content_type is null and size_bytes is null
    and status = 'pending' and feedback is null and reviewed_by is null and reviewed_at is null
    and app.feature_allowed('linkedin_review')
  );

-- Limit on pending submissions, for anyone submitting for themselves.
create or replace function app.submissions_limit() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.user_id = app.current_user_id() and not app.is_staff() and (
    select count(*) from app.submissions s
    where s.user_id = new.user_id and s.kind = new.kind and s.status <> 'reviewed'
  ) >= 3 then
    raise exception 'wait for a review before submitting again' using errcode = 'WZ401';
  end if;
  return new;
end
$$;

drop trigger if exists submissions_limit on app.submissions;
create trigger submissions_limit before insert on app.submissions
  for each row execute function app.submissions_limit();

-- What a reviewer may change. Runs for the API role only.
--   status 'reviewed'   reviewed_by = caller, reviewed_at = now (kept if the
--                       row was already reviewed and nothing changed)
--   status 'in_review'  reviewed_by = caller (who picked it up), reviewed_at null
--   status 'pending'    both null
create or replace function app.submissions_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user <> 'wingz_api' then
    return new;
  end if;
  if new.id is distinct from old.id
     or new.user_id is distinct from old.user_id
     or new.kind is distinct from old.kind
     or new.course_id is distinct from old.course_id
     or new.storage_key is distinct from old.storage_key
     or new.original_name is distinct from old.original_name
     or new.content_type is distinct from old.content_type
     or new.size_bytes is distinct from old.size_bytes
     or new.url is distinct from old.url
     or new.created_at is distinct from old.created_at then
    raise exception 'only the status and the feedback of a submission can be changed'
      using errcode = '42501';
  end if;

  if new.status = 'reviewed' then
    if old.status = 'reviewed' and new.feedback is not distinct from old.feedback then
      new.reviewed_by := old.reviewed_by;
      new.reviewed_at := old.reviewed_at;
    else
      new.reviewed_by := app.current_user_id();
      new.reviewed_at := now();
    end if;
  elsif new.status = 'in_review' then
    new.reviewed_by := app.current_user_id();
    new.reviewed_at := null;
  else
    new.reviewed_by := null;
    new.reviewed_at := null;
  end if;
  return new;
end
$$;

drop trigger if exists submissions_guard on app.submissions;
create trigger submissions_guard before update on app.submissions
  for each row execute function app.submissions_guard();

-- Turns the caller's completed resume upload into a pending submission.
-- Returns the submission id. If this fails, the upload stays "completed" in
-- app.uploads, where it is found and its object deleted: no orphaned file.
--   42501  resume review is not open to the caller
--   P0002  not the caller's resume upload      WZ103  the upload is not completed
--   WZ401  three resumes are already waiting for review
create or replace function app.submit_resume(p_upload_id uuid, p_course_id uuid default null)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_row app.uploads%rowtype;
  v_id uuid;
begin
  if v_user is null or not app.is_active() or not app.feature_allowed('resume_review') then
    raise exception 'resume review is not available to this account' using errcode = '42501';
  end if;
  select u.* into v_row from app.uploads u where u.id = p_upload_id for update;
  if not found or v_row.owner_id is distinct from v_user or v_row.purpose <> 'resume' then
    raise exception 'upload not found' using errcode = 'P0002';
  end if;
  if v_row.status <> 'completed' then
    raise exception 'upload is %', v_row.status using errcode = 'WZ103';
  end if;
  if p_course_id is not null and not app.has_course_access(p_course_id) then
    raise exception 'course not available' using errcode = '42501';
  end if;

  insert into app.submissions
    (user_id, kind, course_id, storage_key, original_name, content_type, size_bytes)
  values (v_user, 'resume', p_course_id, v_row.storage_key, v_row.original_name,
          v_row.content_type, v_row.size_bytes)
  returning id into v_id;

  update app.uploads u set status = 'attached', attached_at = now() where u.id = p_upload_id;
  return v_id;
end
$$;

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to wingz_api;
