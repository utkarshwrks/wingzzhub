-- Fix from the security review of the opportunities feature.
--
-- The limit of 8 resume readings a day counted the rows that existed, and the
-- same request deleted the caller's unfinished rows first, as did deleting
-- the career profile. A student could therefore ask for a reading again and
-- again and keep the count at zero, giving the reader one more file to parse
-- each time.
--
-- A replaced or removed reading now stays as a row with nothing in it: no
-- resume text, no draft, no file. Only its time remains, so it still counts
-- towards today's limit. Rows older than a day are deleted as before.

create or replace function app.request_career_extraction(p_upload uuid, p_text text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_text text := nullif(btrim(coalesce(p_text, '')), '');
  v_id uuid;
begin
  if v_user is null or not app.feature_allowed('opportunities') then
    raise exception 'not open to you' using errcode = '42501';
  end if;
  if (p_upload is null) = (v_text is null) then
    raise exception 'a file or text, not both' using errcode = '22023';
  end if;
  if v_text is not null and char_length(v_text) not between 200 and 30000 then
    raise exception 'text must be 200 to 30,000 characters' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('career_extraction:' || v_user::text, 0));
  if (select count(*) from app.career_extractions e
      where e.user_id = v_user and e.created_at > now() - interval '24 hours') >= 8 then
    raise exception 'too many resume readings today' using errcode = 'WZ931';
  end if;
  if p_upload is not null and not exists (
       select 1 from app.uploads u
       where u.id = p_upload and u.owner_id = v_user and u.purpose = 'resume'
         and u.status in ('completed', 'attached')
         and coalesce(u.size_bytes, 0) between 1 and 5242880
         and u.content_type in (
           'application/pdf',
           'application/vnd.openxmlformats-officedocument.wordprocessingml.document')) then
    raise exception 'this file cannot be used' using errcode = 'WZ932';
  end if;
  delete from app.career_extractions e
  where e.user_id = v_user and e.created_at < now() - interval '7 days';
  -- the unfinished one is replaced: emptied, and kept for today's count
  update app.career_extractions e
  set status = 'failed', error = 'replaced', resume_text = null, result = null,
      upload_id = null, updated_at = now()
  where e.user_id = v_user and e.status in ('pending', 'running', 'text_ready');
  insert into app.career_extractions (user_id, source, upload_id, resume_text, status)
  values (v_user, case when p_upload is null then 'text' else 'upload' end, p_upload, v_text,
          case when p_upload is null then 'text_ready' else 'pending' end)
  returning id into v_id;
  return v_id;
end
$$;

-- Deleting the profile removes everything it held. Today's readings are
-- emptied instead of deleted, so deleting cannot be used to start the day's
-- count again; the next request or the next day removes them.
create or replace function app.delete_my_career_profile() returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
begin
  if v_user is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  delete from app.job_matches m where m.user_id = v_user;
  delete from app.job_explanations x where x.user_id = v_user;
  delete from app.career_extractions e
  where e.user_id = v_user and e.created_at <= now() - interval '24 hours';
  update app.career_extractions e
  set status = 'failed', error = 'removed', resume_text = null, result = null,
      upload_id = null, updated_at = now()
  where e.user_id = v_user;
  delete from app.career_profiles p where p.user_id = v_user;
end
$$;

-- The same read as before, except that an emptied reading is not shown.
create or replace function app.my_career_profile() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
begin
  if v_user is null or not app.feature_allowed('opportunities') then
    raise exception 'not open to you' using errcode = '42501';
  end if;
  return jsonb_build_object(
    -- a resume file is uploaded under the resume review rules, unchanged:
    -- without that section the student pastes the text or uses the form
    'can_upload', app.feature_allowed('resume_review'),
    'profile', (
      select jsonb_build_object(
               'version', p.version, 'use_for_matching', p.use_for_matching, 'source', p.source,
               'skills', p.skills, 'education', p.education,
               'experience_level', p.experience_level, 'past_roles', p.past_roles,
               'target_roles', p.target_roles, 'locations', p.locations,
               'remote_ok', p.remote_ok, 'wants', p.wants, 'seniority', p.seniority,
               'updated_at', p.updated_at)
      from app.career_profiles p where p.user_id = v_user),
    'reading', (
      select jsonb_build_object('id', e.id, 'source', e.source, 'status', e.status,
                                'error', e.error, 'draft', e.result, 'created_at', e.created_at)
      from app.career_extractions e
      where e.user_id = v_user and coalesce(e.error, '') not in ('replaced', 'removed')
      order by e.created_at desc limit 1));
end
$$;

-- A row that only marks time must never hold anything.
alter table app.career_extractions add constraint career_extractions_emptied
  check (coalesce(error, '') not in ('replaced', 'removed')
         or (resume_text is null and result is null and upload_id is null and status = 'failed'));
