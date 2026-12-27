-- Client features, phase 3: career profiles and matching.
--
-- A student turns their resume into a short career profile, reviews it, and
-- sees the live listings that fit it. What is protected here, not in the API:
--   * A profile, its search vector, its matches, its explanations and the
--     resume text waiting to be read are readable by their owner only. There
--     is no staff policy on any of them.
--   * Resume text is kept only until the profile draft is made (a day at
--     most), then cleared. The search vector is made from a summary of the
--     profile fields, never from the resume.
--   * Nothing is matched until the student ticks "use my resume to suggest
--     opportunities". Unticking removes the vector and the matches at once;
--     deleting the profile removes everything.
--   * Matching is one database function: no generation model is called. It
--     ranks live listings by similarity to the profile and by a word match on
--     skills and target roles, joined by reciprocal rank, with a small boost
--     for newer listings and the academy's own.
--   * Strength is a band (high, medium, low), from thresholds in settings
--     that the evaluation sets. A listing under the lowest band is never
--     called a match.

insert into app.feature_access (feature_key, title, mode, sort_order) values
  ('opportunities', 'Internships and jobs', 'enrolled', 200)
on conflict (feature_key) do nothing;

insert into app.settings (key, value, min_value, max_value, unit, description) values
  ('ai_cap_career_profile_student', 2, 0, 20, 'profiles',
   'Times a day (India time) one student may have a resume turned into a career profile.'),
  ('ai_cap_career_profile_academy', 40, 0, 5000, 'profiles',
   'Resumes turned into career profiles for the whole academy in a day.'),
  ('ai_cap_job_explain_student', 5, 0, 50, 'explanations',
   '"Why this fits" explanations one student may ask for in a day (India time).'),
  ('ai_cap_job_explain_academy', 40, 0, 5000, 'explanations',
   '"Why this fits" explanations for the whole academy in a day.'),
  ('jobs_match_low', 55, 0, 100, 'hundredths',
   'Lowest similarity (in hundredths) at which a listing is called a match. Set from the evaluation.'),
  ('jobs_match_medium', 65, 0, 100, 'hundredths',
   'Similarity (in hundredths) from which a match is shown as Medium. Set from the evaluation.'),
  ('jobs_match_high', 75, 0, 100, 'hundredths',
   'Similarity (in hundredths) from which a match is shown as High. Set from the evaluation.')
on conflict (key) do nothing;

-- [{"degree", "field", "year"}], at most 5.
create or replace function app.education_ok(p jsonb) returns boolean
language sql immutable set search_path = ''
as $$
  select p is not null and jsonb_typeof(p) = 'array' and jsonb_array_length(p) <= 5
    and not exists (
      select 1 from jsonb_array_elements(p) e
      where jsonb_typeof(e) <> 'object'
         or (select count(*) from jsonb_object_keys(e) k
             where k not in ('degree', 'field', 'year')) > 0
         or jsonb_typeof(e -> 'degree') is distinct from 'string'
         or char_length(e ->> 'degree') not between 1 and 100
         or jsonb_typeof(coalesce(e -> 'field', '""'::jsonb)) <> 'string'
         or char_length(coalesce(e ->> 'field', '')) > 100
         or (jsonb_typeof(coalesce(e -> 'year', 'null'::jsonb)) <> 'null'
             and (jsonb_typeof(e -> 'year') <> 'number'
                  or (e ->> 'year') !~ '^[0-9]{4}$'
                  or (e ->> 'year')::integer not between 1970 and 2100)))
$$;

create table app.career_profiles (
  user_id uuid primary key references app.profiles (id) on delete cascade,
  -- what the search chunk is filed under
  id uuid not null unique default gen_random_uuid(),
  version integer not null default 1 check (version >= 1),
  use_for_matching boolean not null default false,
  source text not null check (source in ('upload', 'text', 'form')),
  skills text[] not null default '{}' check (app.text_list_ok(skills, 0, 40, 40)),
  education jsonb not null default '[]'::jsonb check (app.education_ok(education)),
  experience_level text not null
    check (experience_level in ('student', 'fresher', 'junior', 'mid', 'senior')),
  past_roles text[] not null default '{}' check (app.text_list_ok(past_roles, 0, 10, 100)),
  target_roles text[] not null default '{}' check (app.text_list_ok(target_roles, 0, 5, 100)),
  locations text[] not null default '{}' check (app.text_list_ok(locations, 0, 5, 60)),
  remote_ok boolean not null default true,
  wants text not null default 'both' check (wants in ('internships', 'jobs', 'both')),
  seniority text[] not null default array['intern', 'entry', 'junior']
    check (cardinality(seniority) >= 1
           and seniority <@ array['intern', 'entry', 'junior', 'mid', 'senior', 'lead']),
  matched_version integer,
  matched_at timestamptz,
  matched_with_vectors boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table app.career_extractions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app.profiles (id) on delete cascade,
  source text not null check (source in ('upload', 'text')),
  upload_id uuid references app.uploads (id) on delete set null,
  -- the resume as text, held only until the draft is made
  resume_text text check (resume_text is null or char_length(resume_text) <= 30000),
  status text not null default 'pending'
    check (status in ('pending', 'running', 'text_ready', 'done', 'failed')),
  attempts integer not null default 0,
  claimed_at timestamptz,
  error text check (error is null or error ~ '^[a-z0-9_]{1,60}$'),
  result jsonb check (result is null
                      or (jsonb_typeof(result) = 'object' and pg_column_size(result) < 20000)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index career_extractions_one_active on app.career_extractions (user_id)
  where status in ('pending', 'running', 'text_ready');
create index career_extractions_mine on app.career_extractions (user_id, created_at desc);
create index career_extractions_due on app.career_extractions (created_at)
  where status in ('pending', 'running');
create index career_extractions_upload on app.career_extractions (upload_id)
  where upload_id is not null;

create table app.job_matches (
  user_id uuid not null references app.profiles (id) on delete cascade,
  job_id uuid not null references app.jobs (id) on delete cascade,
  profile_version integer not null,
  similarity real,
  text_rank real,
  score real not null,
  strength text not null check (strength in ('high', 'medium', 'low')),
  primary key (user_id, job_id)
);
create index job_matches_job on app.job_matches (job_id);

create table app.job_explanations (
  user_id uuid not null references app.profiles (id) on delete cascade,
  job_id uuid not null references app.jobs (id) on delete cascade,
  profile_version integer not null,
  explanation jsonb not null
    check (jsonb_typeof(explanation) = 'object' and pg_column_size(explanation) < 20000),
  provider text not null default '' check (char_length(provider) <= 40),
  model text not null default '' check (char_length(model) <= 100),
  prompt_version text not null default '' check (char_length(prompt_version) <= 40),
  created_at timestamptz not null default now(),
  primary key (user_id, job_id)
);
create index job_explanations_job on app.job_explanations (job_id);

-- The profile as a few lines of text: what its search vector is made from.
create or replace function app.career_summary(p app.career_profiles) returns text
language sql stable set search_path = ''
as $$
  select concat_ws(E'\n',
    nullif('Target roles: ' || array_to_string(p.target_roles, ', '), 'Target roles: '),
    nullif('Skills: ' || array_to_string(p.skills, ', '), 'Skills: '),
    nullif('Past roles: ' || array_to_string(p.past_roles, ', '), 'Past roles: '),
    nullif('Education: ' || coalesce((
      select string_agg(btrim((e ->> 'degree') || ' ' || coalesce(e ->> 'field', '')), '; ')
      from jsonb_array_elements(p.education) e), ''), 'Education: '),
    'Experience level: ' || p.experience_level,
    'Looking for: ' || case p.wants when 'both' then 'internships and jobs' else p.wants end)
$$;

-- The text the search index is made from, now with listings and career profiles.
create or replace function app.ai_source_document(p_type text, p_id uuid) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  v_doc jsonb;
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  if p_type = 'gd_topic' then
    select jsonb_build_array(
             jsonb_build_object('visibility', 'students', 'title', t.title,
                                'text', t.category || E'\n\n' || t.background),
             jsonb_build_object('visibility', 'staff', 'title', t.title,
                                'text', concat_ws(E'\n\n',
                                  nullif('Arguments for: ' || btrim(n.arguments_for), 'Arguments for: '),
                                  nullif('Arguments against: ' || btrim(n.arguments_against),
                                         'Arguments against: '),
                                  nullif('Facts: ' || btrim(n.facts), 'Facts: '))))
    into v_doc
    from app.gd_topics t left join app.gd_topic_notes n on n.topic_id = t.id
    where t.id = p_id and t.is_published;
  elsif p_type = 'word' then
    select jsonb_build_array(
             jsonb_build_object('visibility', 'students', 'title', w.word,
                                'text', w.word || ' (' || w.part_of_speech || '): ' || w.meaning
                                        || E'\n' || w.example))
    into v_doc from app.words w where w.id = p_id and w.is_published;
  elsif p_type = 'case_study' then
    select jsonb_build_array(
             jsonb_build_object('visibility', 'students', 'title', c.title,
                                'text', concat_ws(E'\n\n', c.topic, c.summary, c.body)))
    into v_doc from app.mba_case_studies c where c.id = p_id and c.is_published;
  elsif p_type = 'writing_prompt' then
    -- A PPDT's instructions may describe its picture, so they are staff-only.
    select jsonb_build_array(
             jsonb_build_object('visibility', case when p.kind = 'ppdt' then 'staff' else 'students' end,
                                'title', p.title, 'text', p.instructions),
             jsonb_build_object('visibility', 'staff', 'title', p.title,
                                'text', concat_ws(E'\n\n',
                                  nullif('Reviewer notes: ' || btrim(n.reviewer_notes), 'Reviewer notes: '),
                                  nullif('Model answer: ' || btrim(n.model_answer), 'Model answer: '))))
    into v_doc
    from app.writing_prompts p left join app.writing_prompt_notes n on n.prompt_id = p.id
    where p.id = p_id and p.is_published;
  elsif p_type = 'job' then
    -- one chunk a listing: its title, skills and the start of its description
    select jsonb_build_array(
             jsonb_build_object('visibility', 'students', 'title', j.title || ' at ' || j.company,
                                'text', concat_ws(E'\n',
                                  'Type: ' || replace(j.kind::text, '_', ' '),
                                  nullif('Skills: ' || array_to_string(j.skills, ', '), 'Skills: '),
                                  nullif('Categories: ' || array_to_string(j.categories, ', '),
                                         'Categories: '),
                                  array_to_string(
                                    (regexp_split_to_array(btrim(j.description), '\s+'))[1:220],
                                    ' '))))
    into v_doc from app.jobs j where j.id = p_id and app.job_is_live(j);
  elsif p_type = 'career_profile' then
    -- a summary of the profile fields, for its owner only; never the resume
    select jsonb_build_array(
             jsonb_build_object('visibility', 'owner', 'title', 'Career profile',
                                'text', app.career_summary(p)))
    into v_doc from app.career_profiles p where p.id = p_id and p.use_for_matching;
  end if;
  return v_doc;
end
$$;

-- As in the AI foundation, and a chunk may now belong to one person: a career
-- profile's summary. The owner comes from the profile row, never from the caller.
create or replace function app.plan_index_job(p_job uuid, p_chunks jsonb)
returns table (chunk_id uuid, slot text, model text, version integer, title text, body text)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_job app.ai_index_jobs%rowtype;
  v_state app.ai_index_state%rowtype;
  v_has_state boolean;
  v_moving boolean;
  v_owner uuid;
begin
  perform app.assert_indexer();
  select j.* into v_job from app.ai_index_jobs j
  where j.id = p_job and j.status = 'running' for update;
  if not found then
    raise exception 'job not found' using errcode = 'P0002';
  end if;
  if p_chunks is null or jsonb_typeof(p_chunks) <> 'array' or jsonb_array_length(p_chunks) > 200
     or exists (
       select 1 from jsonb_array_elements(p_chunks) e
       where jsonb_typeof(e) <> 'object'
          or (e ->> 'chunk_no') !~ '^[0-9]{1,3}$'
          or (e ->> 'visibility') not in ('staff', 'students', 'owner')
          or coalesce(e ->> 'hash', '') !~ '^[0-9a-f]{64}$'
          or char_length(coalesce(e ->> 'body', '')) not between 1 and 6000
          or char_length(coalesce(e ->> 'title', '')) > 300)
     or (select count(distinct e ->> 'chunk_no') from jsonb_array_elements(p_chunks) e)
        <> jsonb_array_length(p_chunks) then
    raise exception 'chunks are not valid' using errcode = '22023';
  end if;
  -- A career profile's chunk belongs to its owner, and nothing else does.
  if v_job.source_type = 'career_profile' then
    select p.user_id into v_owner from app.career_profiles p where p.id = v_job.source_id;
  end if;
  if exists (select 1 from jsonb_array_elements(p_chunks) e
             where ((e ->> 'visibility') = 'owner') is distinct from (v_owner is not null)) then
    raise exception 'chunks are not valid' using errcode = '22023';
  end if;
  -- With no model set yet (embeddings are off) the text is stored for
  -- full-text search and no vector is asked for.
  select s.* into v_state from app.ai_index_state s;
  v_has_state := found;
  v_moving := v_has_state and (v_state.active_model, v_state.active_version)
              is distinct from (v_state.target_model, v_state.target_version);

  delete from app.ai_chunks c
  where c.source_type = v_job.source_type and c.source_id = v_job.source_id
    and c.chunk_no not in (
      select (e ->> 'chunk_no')::integer from jsonb_array_elements(p_chunks) e);

  insert into app.ai_chunks as c
    (source_type, source_id, chunk_no, visibility, owner_id, title, body, content_hash)
  select v_job.source_type, v_job.source_id, (e ->> 'chunk_no')::integer, e ->> 'visibility',
         v_owner,
         coalesce(e ->> 'title', ''), e ->> 'body', e ->> 'hash'
  from jsonb_array_elements(p_chunks) e
  on conflict (source_type, source_id, chunk_no) do update
    set visibility = excluded.visibility, owner_id = excluded.owner_id, title = excluded.title, body = excluded.body,
        content_hash = excluded.content_hash, updated_at = now(),
        -- a vector belongs to the text it was made from
        embedding = case when c.content_hash = excluded.content_hash then c.embedding end,
        embedding_model = case when c.content_hash = excluded.content_hash
                               then c.embedding_model end,
        embedding_version = case when c.content_hash = excluded.content_hash
                                 then c.embedding_version end,
        pending_embedding = case when c.content_hash = excluded.content_hash
                                 then c.pending_embedding end,
        pending_model = case when c.content_hash = excluded.content_hash
                             then c.pending_model end,
        pending_version = case when c.content_hash = excluded.content_hash
                               then c.pending_version end;

  if not v_has_state then
    return;
  end if;

  -- Reuse a vector made from the same text by the same model.
  if not v_moving then
    update app.ai_chunks c
    set embedding = d.embedding, embedding_model = d.embedding_model,
        embedding_version = d.embedding_version
    from (
      select distinct on (x.content_hash) x.content_hash, x.embedding, x.embedding_model,
             x.embedding_version
      from app.ai_chunks x
      where x.embedding_model = v_state.active_model
        and x.embedding_version = v_state.active_version
    ) d
    where c.source_type = v_job.source_type and c.source_id = v_job.source_id
      and d.content_hash = c.content_hash
      and (c.embedding_model, c.embedding_version)
          is distinct from (v_state.active_model, v_state.active_version);
  else
    update app.ai_chunks c
    set pending_embedding = d.vector, pending_model = v_state.target_model,
        pending_version = v_state.target_version
    from (
      select distinct on (x.content_hash) x.content_hash,
             case when (x.pending_model, x.pending_version)
                       = (v_state.target_model, v_state.target_version)
                  then x.pending_embedding else x.embedding end as vector
      from app.ai_chunks x
      where (x.pending_model, x.pending_version)
            = (v_state.target_model, v_state.target_version)
         or (x.embedding_model, x.embedding_version)
            = (v_state.target_model, v_state.target_version)
    ) d
    where c.source_type = v_job.source_type and c.source_id = v_job.source_id
      and d.content_hash = c.content_hash
      and (c.pending_model, c.pending_version)
          is distinct from (v_state.target_model, v_state.target_version);
  end if;

  return query
  select c.id,
         case when v_moving then 'pending' else 'active' end,
         v_state.target_model, v_state.target_version, c.title, c.body
  from app.ai_chunks c
  where c.source_type = v_job.source_type and c.source_id = v_job.source_id
    and case when v_moving
             then (c.pending_model, c.pending_version)
                  is distinct from (v_state.target_model, v_state.target_version)
             else (c.embedding_model, c.embedding_version)
                  is distinct from (v_state.active_model, v_state.active_version) end
  order by c.chunk_no;
end
$$;

-- As in the AI foundation, with the two new counted features.
create or replace function app.claim_ai_call(p_feature text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_day date := app.today();
  v_mine integer;
  v_all integer;
begin
  if v_user is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_feature is null or p_feature not in (
       'embedding', 'writing_review', 'gd_review', 'career_profile', 'job_explain') then
    raise exception 'unknown feature' using errcode = '22023';
  end if;
  -- one claim at a time per feature, so the academy total cannot be overshot
  perform pg_advisory_xact_lock(hashtextextended('ai_cap:' || p_feature, 0));
  select coalesce((select u.calls from app.ai_feature_usage u
                   where u.user_id = v_user and u.day = v_day and u.feature = p_feature), 0),
         coalesce((select t.calls from app.ai_daily_totals t
                   where t.day = v_day and t.feature = p_feature), 0)
  into v_mine, v_all;
  if v_mine >= app.setting_int('ai_cap_' || p_feature || '_student') then
    raise exception 'your allowance for today is used up' using errcode = 'WZ901';
  end if;
  if v_all >= app.setting_int('ai_cap_' || p_feature || '_academy') then
    raise exception 'the academy allowance for today is used up' using errcode = 'WZ902';
  end if;
  insert into app.ai_feature_usage as u (user_id, day, feature, calls)
  values (v_user, v_day, p_feature, 1)
  on conflict (user_id, day, feature) do update set calls = u.calls + 1;
  insert into app.ai_daily_totals as t (day, feature, calls) values (v_day, p_feature, 1)
  on conflict (day, feature) do update set calls = t.calls + 1;
end
$$;

create or replace function app.career_profiles_changed() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid := case when tg_op = 'DELETE' then old.id else new.id end;
begin
  if tg_op <> 'DELETE' and new.use_for_matching then
    if tg_op = 'INSERT' or new.version is distinct from old.version
       or not old.use_for_matching then
      perform app.queue_index('career_profile', v_id);
    end if;
  else
    delete from app.ai_chunks c where c.source_type = 'career_profile' and c.source_id = v_id;
    delete from app.ai_index_jobs j
    where j.source_type = 'career_profile' and j.source_id = v_id and j.status = 'pending';
  end if;
  return null;
end
$$;
create trigger career_profiles_index after insert or update or delete on app.career_profiles
  for each row execute function app.career_profiles_changed();

-- Saves the caller's profile as they reviewed it. Returns the new version.
-- Old matches and explanations belong to the old version and are removed.
--   42501 the section is not open to the caller   23514 a field breaks its rule
create or replace function app.save_career_profile(
  p_source text, p_skills text[], p_education jsonb, p_experience_level text,
  p_past_roles text[], p_target_roles text[], p_locations text[], p_remote_ok boolean,
  p_wants text, p_seniority text[], p_use_for_matching boolean
) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_version integer;
begin
  if v_user is null or not app.feature_allowed('opportunities') then
    raise exception 'not open to you' using errcode = '42501';
  end if;
  insert into app.career_profiles as p
    (user_id, source, skills, education, experience_level, past_roles, target_roles, locations,
     remote_ok, wants, seniority, use_for_matching)
  values
    (v_user, p_source, app.normal_skills(p_skills, 40), coalesce(p_education, '[]'::jsonb),
     p_experience_level, coalesce(p_past_roles, '{}'), coalesce(p_target_roles, '{}'),
     coalesce(p_locations, '{}'), coalesce(p_remote_ok, true), coalesce(p_wants, 'both'),
     coalesce(p_seniority, array['intern', 'entry', 'junior']),
     coalesce(p_use_for_matching, false))
  on conflict (user_id) do update
    set source = excluded.source, skills = excluded.skills, education = excluded.education,
        experience_level = excluded.experience_level, past_roles = excluded.past_roles,
        target_roles = excluded.target_roles, locations = excluded.locations,
        remote_ok = excluded.remote_ok, wants = excluded.wants, seniority = excluded.seniority,
        use_for_matching = excluded.use_for_matching, version = p.version + 1,
        matched_version = null, matched_at = null, matched_with_vectors = false,
        updated_at = now()
  returning p.version into v_version;
  delete from app.job_matches m where m.user_id = v_user;
  delete from app.job_explanations x where x.user_id = v_user;
  return v_version;
end
$$;

-- Removes the caller's profile, its vector, matches, explanations and any
-- resume text still waiting. Needs no feature: a student whose access ended
-- can still delete their data.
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
  delete from app.career_extractions e where e.user_id = v_user;
  delete from app.career_profiles p where p.user_id = v_user;
end
$$;

-- Asks for a resume to be read: an uploaded file (p_upload) or pasted text.
-- An earlier request that is not finished is replaced.
--   WZ931 too many requests today   WZ932 the file cannot be used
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
  where e.user_id = v_user
    and (e.status in ('pending', 'running', 'text_ready')
         or e.created_at < now() - interval '7 days');
  insert into app.career_extractions (user_id, source, upload_id, resume_text, status)
  values (v_user, case when p_upload is null then 'text' else 'upload' end, p_upload, v_text,
          case when p_upload is null then 'text_ready' else 'pending' end)
  returning id into v_id;
  return v_id;
end
$$;

-- The worker takes files to read. A file left 'running' by a dead worker is
-- offered again after five minutes, three times at most. Resume text nobody
-- came back for within a day is cleared.
create or replace function app.claim_career_extractions(p_limit integer)
returns table (extraction_id uuid, storage_key text, content_type text)
language plpgsql security definer set search_path = ''
as $$
begin
  if not app.is_worker('jobs') then
    raise exception 'for the jobs worker' using errcode = '42501';
  end if;
  update app.career_extractions e
  set status = 'failed', error = 'expired', resume_text = null, updated_at = now()
  where e.status = 'text_ready' and e.updated_at < now() - interval '24 hours';
  update app.career_extractions e
  set status = 'failed', error = 'could_not_read', updated_at = now()
  where e.status = 'running' and e.claimed_at < now() - interval '5 minutes' and e.attempts >= 3;
  return query
  with due as (
    select e.id from app.career_extractions e
    where e.status = 'pending'
       or (e.status = 'running' and e.claimed_at < now() - interval '5 minutes')
    order by e.created_at
    limit least(greatest(coalesce(p_limit, 5), 1), 20)
    for update skip locked
  ), taken as (
    update app.career_extractions e
    set status = 'running', claimed_at = now(), attempts = e.attempts + 1, updated_at = now()
    from due where e.id = due.id
    returning e.id, e.upload_id
  )
  select t.id, u.storage_key, u.content_type
  from taken t left join app.uploads u on u.id = t.upload_id
    and u.status in ('completed', 'attached');
end
$$;

-- The worker's result: the text it read, or why it could not.
create or replace function app.finish_career_reading(p_id uuid, p_text text, p_error text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_text text := nullif(btrim(left(coalesce(p_text, ''), 30000)), '');
begin
  if not app.is_worker('jobs') then
    raise exception 'for the jobs worker' using errcode = '42501';
  end if;
  update app.career_extractions e
  set status = case when v_text is null then 'failed' else 'text_ready' end,
      resume_text = v_text,
      error = case when v_text is null
                   then case when coalesce(p_error, '') ~ '^[a-z0-9_]{1,60}$' then p_error
                             else 'could_not_read' end end,
      updated_at = now()
  where e.id = p_id and e.status = 'running';
end
$$;

-- The caller's own resume text that is ready to be turned into a draft.
create or replace function app.career_draft_context(p_id uuid) returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_text text;
begin
  if app.current_user_id() is null or not app.feature_allowed('opportunities') then
    raise exception 'not open to you' using errcode = '42501';
  end if;
  select e.resume_text into v_text from app.career_extractions e
  where e.id = p_id and e.user_id = app.current_user_id() and e.status = 'text_ready';
  if v_text is null then
    raise exception 'nothing to read' using errcode = 'P0002';
  end if;
  return v_text;
end
$$;

-- Keeps the checked draft and clears the resume text.
create or replace function app.store_career_draft(p_id uuid, p_result jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  update app.career_extractions e
  set status = 'done', result = p_result, resume_text = null, updated_at = now()
  where e.id = p_id and e.user_id = app.current_user_id() and e.status = 'text_ready';
  if not found then
    raise exception 'nothing to read' using errcode = 'P0002';
  end if;
end
$$;

-- The caller's profile and the latest reading of their resume, in one call.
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
      from app.career_extractions e where e.user_id = v_user
      order by e.created_at desc limit 1));
end
$$;

-- Works out the caller's matches again when they are out of date: the
-- profile changed, a sync finished, the profile's vector arrived, or ten
-- minutes passed (listings are indexed a little after a sync). Called by the
-- read below, never by the API role: it runs with its caller's rights, so the
-- check on the caller inside it is a real one.
create or replace function app.refresh_job_matches(p_user uuid) returns void
language plpgsql set search_path = ''
as $$
declare
  v_profile app.career_profiles%rowtype;
  v_vector extensions.vector(768);
  v_model text;
  v_version integer;
  v_terms text;
  v_tsq tsquery;
  v_low real := app.setting_int('jobs_match_low') / 100.0;
  v_medium real := app.setting_int('jobs_match_medium') / 100.0;
  v_high real := app.setting_int('jobs_match_high') / 100.0;
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  select p.* into v_profile from app.career_profiles p where p.user_id = p_user for update;
  if not found or not v_profile.use_for_matching then
    return;
  end if;
  select c.embedding, c.embedding_model, c.embedding_version
  into v_vector, v_model, v_version
  from app.ai_chunks c join app.ai_index_state s
    on s.active_model = c.embedding_model and s.active_version = c.embedding_version
  where c.source_type = 'career_profile' and c.source_id = v_profile.id and c.chunk_no = 0
    and c.owner_id = p_user;

  if v_profile.matched_version = v_profile.version
     and v_profile.matched_at > now() - interval '10 minutes'
     and v_profile.matched_at >= coalesce(
           (select max(s.last_finished_at) from app.job_sources s), '-infinity')
     and v_profile.matched_with_vectors = (v_vector is not null) then
    return;
  end if;

  select string_agg(w.lexeme, ' | ') into v_terms
  from (
    select t.lexeme
    from unnest(to_tsvector('english',
           array_to_string(v_profile.skills || v_profile.target_roles, ' '))) as t
    where t.lexeme ~ '^[a-z0-9+#.]{2,40}$'
    order by t.lexeme
    limit 60
  ) w;
  if v_terms is not null then
    begin
      v_tsq := to_tsquery('english', v_terms);
    exception when others then
      v_tsq := null;
    end;
  end if;

  delete from app.job_matches m where m.user_id = p_user;
  insert into app.job_matches
    (user_id, job_id, profile_version, similarity, text_rank, score, strength)
  with live as (
    select j.id, j.posted_at, j.source, j.skills, c.fts,
           case when c.embedding_model = v_model and c.embedding_version = v_version
                then c.embedding end as embedding
    from app.jobs j
    left join app.ai_chunks c
      on c.source_type = 'job' and c.source_id = j.id and c.chunk_no = 0
    where app.job_is_live(j)
  ), measured as (
    select l.*,
           case when v_vector is not null and l.embedding is not null
                then (1 - (l.embedding operator(extensions.<=>) v_vector))::real end as similarity,
           case when v_tsq is not null and l.fts @@ v_tsq
                then ts_rank_cd(l.fts, v_tsq)::real end as text_rank,
           (select count(*) from unnest(l.skills) s where s = any (v_profile.skills))::integer
             as shared
    from live l
  ), vec as (
    select m.id, row_number() over (order by m.similarity desc, m.id) as place
    from measured m where m.similarity >= v_low
  ), txt as (
    select m.id, row_number() over (order by m.text_rank desc, m.id) as place
    from measured m where m.text_rank is not null
  ), scored as (
    select m.id, m.similarity, m.text_rank, m.shared, m.skills,
           (coalesce(1.0 / (60 + v.place), 0) + coalesce(1.0 / (60 + t.place), 0)
            -- a little for newer listings and for the academy's own
            + 0.002 * greatest(0, 1 - extract(epoch from now() - m.posted_at) / 3888000.0)
            + case when m.source = 'academy' then 0.002 else 0 end)::real as score,
           -- The better of two kinds of evidence: how close the vectors are
           -- (bands from settings, set by the evaluation), and the skills the
           -- profile and the listing share (counted, no model). The second
           -- also covers a listing that has no vector yet, and embeddings
           -- being off.
           (array[null, 'low', 'medium', 'high'])[1 + greatest(
             case when m.similarity >= v_high then 3
                  when m.similarity >= v_medium then 2
                  when m.similarity >= v_low then 1 else 0 end,
             case when m.shared >= 4 and m.shared * 2 >= cardinality(m.skills) then 3
                  when m.shared >= 2 then 2
                  when m.shared >= 1 and m.text_rank is not null then 1 else 0 end)]
             as strength
    from measured m
    left join vec v on v.id = m.id
    left join txt t on t.id = m.id
    where v.id is not null or t.id is not null or m.shared >= 1
  )
  select p_user, s.id, v_profile.version, s.similarity, s.text_rank, s.score, s.strength
  from scored s
  where s.strength is not null
  order by s.score desc, s.id
  limit 1000;

  update app.career_profiles p
  set matched_version = p.version, matched_at = now(),
      matched_with_vectors = (v_vector is not null)
  where p.user_id = p_user;
end
$$;

-- One listing as a student sees it on a card.
create or replace function app.job_card(
  j app.jobs, p_strength text, p_skills text[], p_with_skills boolean
) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', j.id, 'title', j.title, 'company', j.company, 'kind', j.kind,
    'seniority', j.seniority, 'countries', j.countries, 'worldwide', j.worldwide,
    'is_remote', j.is_remote, 'location', j.location, 'salary_text', j.salary_text,
    'skills', j.skills, 'posted_at', j.posted_at, 'closes_at', j.closes_at,
    'source', j.source,
    'source_name', (select s.name from app.job_sources s where s.key = j.source),
    'listing_url', j.listing_url, 'apply_url', j.apply_url, 'apply_email', j.apply_email,
    'strength', p_strength,
    'matched_skills', case when p_with_skills
      then to_jsonb(array(select s from unnest(j.skills) s where s = any (p_skills)))
      else '[]'::jsonb end,
    'missing_skills', case when p_with_skills
      then to_jsonb((array(select s from unnest(j.skills) s where s <> all (p_skills)))[1:8])
      else '[]'::jsonb end)
$$;

-- The opportunities page in one call: where the caller's profile stands, and
-- a page of live listings. Matches come first, strongest first; the rest are
-- the newest listings that pass the filters, with no strength ("Recent").
--   p_tab       'internships' | 'jobs'
--   p_location  'india' (open to India or worldwide) | 'any'
--   42501 the section is not open to the caller   22023 a filter is not valid
create or replace function app.my_opportunities(
  p_tab text, p_location text, p_remote boolean, p_kind text, p_skill text,
  p_all_levels boolean, p_limit integer, p_offset integer
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_profile app.career_profiles%rowtype;
  v_state text := 'none';
  v_levels text[] := array['intern', 'entry', 'junior'];
  v_skills text[] := '{}';
  v_skill text := nullif(btrim(regexp_replace(lower(coalesce(p_skill, '')), '\s+', ' ', 'g')), '');
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 100);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_result jsonb;
begin
  if v_user is null or not app.feature_allowed('opportunities') then
    raise exception 'not open to you' using errcode = '42501';
  end if;
  if p_tab is null or p_tab not in ('internships', 'jobs')
     or p_location is null or p_location not in ('india', 'any')
     or (p_kind is not null and p_kind not in ('full_time', 'part_time', 'contract')) then
    raise exception 'filter is not valid' using errcode = '22023';
  end if;
  select p.* into v_profile from app.career_profiles p where p.user_id = v_user;
  if found then
    v_levels := v_profile.seniority;
    if v_profile.use_for_matching then
      v_state := 'ready';
      v_skills := v_profile.skills;
      perform app.refresh_job_matches(v_user);
    else
      v_state := 'off';
    end if;
  end if;

  with live as (
    select j, j.id, j.posted_at, m.strength, m.score
    from app.jobs j
    left join app.job_matches m
      on m.user_id = v_user and m.job_id = j.id and v_state = 'ready'
    where app.job_is_live(j)
      and case when p_tab = 'internships' then j.kind = 'internship'
               else j.kind <> 'internship' end
      and (p_kind is null or j.kind::text = p_kind)
      and (p_location = 'any' or j.worldwide or 'India' = any (j.countries))
      and (p_remote is null or j.is_remote = p_remote)
      and (v_skill is null or v_skill = any (j.skills))
      and (coalesce(p_all_levels, false) or p_tab = 'internships'
           or j.seniority = '{}' or j.seniority && v_levels)
  ), page as (
    select l.j, l.strength,
           row_number() over (
             order by (l.strength is not null) desc, l.score desc nulls last,
                      l.posted_at desc, l.id) as place
    from live l
  )
  select jsonb_build_object(
    'profile_state', v_state,
    -- for the "search on other sites" links: the caller's own first choices
    'search_role', v_profile.target_roles[1],
    'search_location', v_profile.locations[1],
    'total', (select count(*) from live),
    'matched', (select count(*) from live l where l.strength is not null),
    'items', coalesce((
      select jsonb_agg(app.job_card(p.j, p.strength, v_skills, v_state = 'ready')
                       order by p.place)
      from page p where p.place > v_offset and p.place <= v_offset + v_limit), '[]'::jsonb))
  into v_result;
  return v_result;
end
$$;

-- One live listing in full, with the caller's cached explanation if there is one.
--   P0002 not a live listing
create or replace function app.my_opportunity(p_job uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_job app.jobs;
  v_profile app.career_profiles%rowtype;
  v_ready boolean;
begin
  if v_user is null or not app.feature_allowed('opportunities') then
    raise exception 'not open to you' using errcode = '42501';
  end if;
  select j.* into v_job from app.jobs j where j.id = p_job and app.job_is_live(j);
  if v_job.id is null then
    raise exception 'listing not found' using errcode = 'P0002';
  end if;
  select p.* into v_profile from app.career_profiles p where p.user_id = v_user;
  v_ready := coalesce(v_profile.use_for_matching, false);
  return app.job_card(
           v_job,
           case when v_ready then (select m.strength from app.job_matches m
                                   where m.user_id = v_user and m.job_id = p_job) end,
           coalesce(v_profile.skills, '{}'), v_ready)
    || jsonb_build_object(
         'description', v_job.description,
         'categories', v_job.categories,
         'can_explain', v_ready,
         'explanation', (select x.explanation from app.job_explanations x
                         where x.user_id = v_user and x.job_id = p_job
                           and x.profile_version = v_profile.version));
end
$$;

-- What "why this fits" is written from: the caller's profile and this one
-- listing, nothing else. Returns the stored explanation when there is one.
--   P0002 not a live listing   WZ933 no profile in use
create or replace function app.job_explain_context(p_job uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_job app.jobs;
  v_profile app.career_profiles%rowtype;
  v_cached jsonb;
begin
  if v_user is null or not app.feature_allowed('opportunities') then
    raise exception 'not open to you' using errcode = '42501';
  end if;
  select j.* into v_job from app.jobs j where j.id = p_job and app.job_is_live(j);
  if v_job.id is null then
    raise exception 'listing not found' using errcode = 'P0002';
  end if;
  select p.* into v_profile from app.career_profiles p where p.user_id = v_user;
  if not found or not v_profile.use_for_matching then
    raise exception 'a career profile is needed' using errcode = 'WZ933';
  end if;
  select x.explanation into v_cached from app.job_explanations x
  where x.user_id = v_user and x.job_id = p_job and x.profile_version = v_profile.version;
  if v_cached is not null then
    return jsonb_build_object('cached', v_cached);
  end if;
  return jsonb_build_object(
    'profile_version', v_profile.version,
    'profile', app.career_summary(v_profile),
    'profile_skills', v_profile.skills,
    'job', jsonb_build_object(
      'title', v_job.title, 'company', v_job.company,
      'kind', replace(v_job.kind::text, '_', ' '), 'skills', v_job.skills,
      'description', left(v_job.description, 4000)));
end
$$;

-- Stores an explanation once per profile version and listing; a second call
-- returns what is stored.
create or replace function app.store_job_explanation(
  p_job uuid, p_profile_version integer, p_explanation jsonb, p_provider text, p_model text,
  p_prompt_version text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_stored jsonb;
begin
  if v_user is null or not app.feature_allowed('opportunities') then
    raise exception 'not open to you' using errcode = '42501';
  end if;
  if not exists (select 1 from app.career_profiles p
                 where p.user_id = v_user and p.version = p_profile_version
                   and p.use_for_matching)
     or not exists (select 1 from app.jobs j where j.id = p_job and app.job_is_live(j)) then
    raise exception 'listing not found' using errcode = 'P0002';
  end if;
  insert into app.job_explanations as x
    (user_id, job_id, profile_version, explanation, provider, model, prompt_version)
  values (v_user, p_job, p_profile_version, p_explanation, left(coalesce(p_provider, ''), 40),
          left(coalesce(p_model, ''), 100), left(coalesce(p_prompt_version, ''), 40))
  on conflict (user_id, job_id) do update
    set profile_version = excluded.profile_version, explanation = excluded.explanation,
        provider = excluded.provider, model = excluded.model,
        prompt_version = excluded.prompt_version, created_at = now()
    where x.profile_version <> excluded.profile_version
  returning x.explanation into v_stored;
  if v_stored is null then
    select x.explanation into v_stored from app.job_explanations x
    where x.user_id = v_user and x.job_id = p_job;
  end if;
  return v_stored;
end
$$;

-- For staff: how many students use the section. No names, no profile content.
create or replace function app.career_profile_counts() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'profiles', (select count(*) from app.career_profiles),
    'in_use', (select count(*) from app.career_profiles p where p.use_for_matching),
    'readings_waiting', (select count(*) from app.career_extractions e
                         where e.status in ('pending', 'running')));
end
$$;

-- As in 701, with one change: a chunk that belongs to its owner (a career
-- profile summary) is queued for its vector like any other when embeddings
-- are switched on or the model changes. 701 left owner chunks out because no
-- source could make one then.
create or replace function app.set_embedding_target(p_model text, p_version integer)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_state app.ai_index_state%rowtype;
begin
  perform app.assert_indexer();
  if p_model is null or p_model !~ '^[A-Za-z0-9._:/-]{1,100}$'
     or p_version is null or p_version not between 1 and 100000 then
    raise exception 'model or version is not valid' using errcode = '22023';
  end if;
  select s.* into v_state from app.ai_index_state s for update;
  if not found then
    insert into app.ai_index_state (active_model, active_version, target_model, target_version)
    values (p_model, p_version, p_model, p_version) returning * into v_state;
  elsif (v_state.target_model, v_state.target_version) = (p_model, p_version) then
    null;
  elsif (v_state.target_model, v_state.target_version) is distinct from (p_model, p_version) then
    update app.ai_index_state s
    set target_model = p_model, target_version = p_version, updated_at = now()
    returning s.* into v_state;
    update app.ai_chunks c
    set pending_embedding = null, pending_model = null, pending_version = null
    where c.pending_embedding is not null;
    insert into app.ai_index_jobs (source_type, source_id)
    select distinct c.source_type, c.source_id from app.ai_chunks c
    on conflict (source_type, source_id) where status = 'pending' do nothing;
    perform app.ai_try_switch_embeddings();
    select s.* into v_state from app.ai_index_state s;
  end if;
  -- Text stored while embeddings were off, or whose vector was never made,
  -- is queued once. A source with a failed job waits for an admin to retry.
  if (v_state.active_model, v_state.active_version)
     = (v_state.target_model, v_state.target_version) then
    insert into app.ai_index_jobs (source_type, source_id)
    select distinct c.source_type, c.source_id from app.ai_chunks c
    where (c.embedding_model, c.embedding_version)
          is distinct from (v_state.active_model, v_state.active_version)
      and not exists (
        select 1 from app.ai_index_jobs j
        where j.source_type = c.source_type and j.source_id = c.source_id
          and j.status in ('pending', 'running', 'failed'))
    on conflict (source_type, source_id) where status = 'pending' do nothing;
  end if;
  return jsonb_build_object(
    'active_model', v_state.active_model, 'active_version', v_state.active_version,
    'target_model', v_state.target_model, 'target_version', v_state.target_version);
end
$$;

-- Queues every source that should be in the search index, so the index can be
-- rebuilt from the source text alone: after a restore, or if the chunk table
-- is ever lost. Safe to run at any time; what is already indexed and unchanged
-- costs no embedding call (the worker compares content hashes).
create or replace function app.rebuild_search_index() returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_count integer;
begin
  perform app.assert_indexer();
  with wanted as (
    select 'gd_topic'::text as source_type, t.id as source_id from app.gd_topics t
    where t.is_published
    union all select 'word', w.id from app.words w where w.is_published
    union all select 'case_study', c.id from app.mba_case_studies c where c.is_published
    union all select 'writing_prompt', w.id from app.writing_prompts w where w.is_published
    union all select 'job', j.id from app.jobs j where app.job_is_live(j)
    union all select 'career_profile', p.id from app.career_profiles p
              where p.use_for_matching
    -- and whatever is indexed now, so that what should no longer be is removed
    union select c.source_type, c.source_id from app.ai_chunks c
  ), queued as (
    insert into app.ai_index_jobs (source_type, source_id)
    select w.source_type, w.source_id from wanted w
    on conflict (source_type, source_id) where status = 'pending' do nothing
    returning 1
  )
  select count(*) into v_count from queued;
  return v_count;
end
$$;

alter table app.career_profiles enable row level security;
alter table app.career_extractions enable row level security;
alter table app.job_matches enable row level security;
alter table app.job_explanations enable row level security;

-- Owner only. No staff policy: staff get counts from the function above.
create policy career_profiles_select on app.career_profiles for select to wingz_api
  using (user_id = (select app.current_user_id()));
create policy career_extractions_select on app.career_extractions for select to wingz_api
  using (user_id = (select app.current_user_id()));
create policy job_matches_select on app.job_matches for select to wingz_api
  using (user_id = (select app.current_user_id()));
create policy job_explanations_select on app.job_explanations for select to wingz_api
  using (user_id = (select app.current_user_id()));

revoke all on all tables in schema app from public;
revoke all on all functions in schema app from public;
grant select on app.career_profiles, app.job_matches, app.job_explanations to wingz_api;
-- every column but the resume text
grant select (id, user_id, source, upload_id, status, attempts, error, result, created_at,
              updated_at)
  on app.career_extractions to wingz_api;
grant execute on all functions in schema app to wingz_api;
