-- AI foundation: one searchable chunk store, an indexing queue worked like the
-- email outbox, hybrid retrieval, per-feature caps and an identity-free call log.
--
-- What is protected here, not in the API:
--   * A student can read only chunks they own. Staff content (published text
--     and staff-only notes alike) is reached through functions that decide
--     visibility; the search core itself cannot be called by the API role.
--   * The queue, the vectors and the counters are written only by functions.
--   * Caps are claimed under a lock before a provider is called and given
--     back when the provider fails, so they hold under concurrency.
--
-- Vectors are 768 numbers, unit length, compared by cosine distance. The
-- model, its version and the dimension are configuration in the API; the
-- column width is fixed here, so a different dimension needs a migration.

create schema if not exists extensions;
create extension if not exists vector with schema extensions;

insert into app.settings (key, value, min_value, max_value, unit, description) values
  ('ai_index_max_attempts', 5, 1, 20, 'tries',
   'How many times the search index tries one item before it is marked failed.'),
  ('ai_cap_embedding_student', 20, 0, 500, 'calls',
   'Search lookups one student''s AI reviews may make in a day (India time).'),
  ('ai_cap_embedding_academy', 1000, 0, 100000, 'calls',
   'Embedding calls the whole academy may make in a day, indexing included.'),
  ('ai_cap_writing_review_student', 2, 0, 50, 'reviews',
   'AI writing reviews one student may get in a day (India time).'),
  ('ai_cap_writing_review_academy', 30, 0, 5000, 'reviews',
   'AI writing reviews for the whole academy in a day. The free AI plan is small.'),
  ('ai_cap_gd_review_student', 6, 0, 50, 'replies',
   'GD bot replies one student may get in a day (India time).'),
  ('ai_cap_gd_review_academy', 30, 0, 5000, 'replies',
   'GD bot replies for the whole academy in a day. The free AI plan is small.')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Chunks
-- ---------------------------------------------------------------------------
create table app.ai_chunks (
  id uuid primary key default gen_random_uuid(),
  source_type text not null
    check (source_type in ('gd_topic', 'writing_prompt', 'word', 'case_study')),
  source_id uuid not null,
  chunk_no integer not null check (chunk_no between 0 and 999),
  -- 'students': published text. 'staff': notes only staff and the AI read.
  -- 'owner': a student's own text.
  visibility text not null check (visibility in ('staff', 'students', 'owner')),
  owner_id uuid references app.profiles (id) on delete cascade,
  title text not null default '' check (char_length(title) <= 300),
  body text not null check (char_length(body) between 1 and 6000),
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  fts tsvector generated always as (
    setweight(to_tsvector('english', title), 'A') || setweight(to_tsvector('english', body), 'B')
  ) stored,
  embedding extensions.vector(768),
  embedding_model text,
  embedding_version integer,
  -- Filled while the academy moves to another model or version; swapped in
  -- for every chunk at once when all are ready.
  pending_embedding extensions.vector(768),
  pending_model text,
  pending_version integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source_type, source_id, chunk_no),
  constraint ai_chunks_owner check ((visibility = 'owner') = (owner_id is not null)),
  constraint ai_chunks_embedding check (
    (embedding is null) = (embedding_model is null)
    and (embedding is null) = (embedding_version is null)),
  constraint ai_chunks_pending check (
    (pending_embedding is null) = (pending_model is null)
    and (pending_embedding is null) = (pending_version is null))
);
create index ai_chunks_embedding on app.ai_chunks
  using hnsw (embedding extensions.vector_cosine_ops);
create index ai_chunks_fts on app.ai_chunks using gin (fts);
create index ai_chunks_scope on app.ai_chunks (source_type, visibility);
create index ai_chunks_hash on app.ai_chunks (content_hash);
create index ai_chunks_owner on app.ai_chunks (owner_id) where owner_id is not null;

-- Which model the stored vectors are from (active), and which one the academy
-- is moving to (target). One row.
create table app.ai_index_state (
  one boolean primary key default true check (one),
  active_model text not null,
  active_version integer not null,
  target_model text not null,
  target_version integer not null,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- The indexing queue
-- ---------------------------------------------------------------------------
create table app.ai_index_jobs (
  id uuid primary key default gen_random_uuid(),
  source_type text not null,
  source_id uuid not null,
  status text not null default 'pending'
    check (status in ('pending', 'running', 'done', 'failed')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  claimed_at timestamptz,
  -- a short code, never text from a document or a provider
  last_error text check (last_error is null or last_error ~ '^[a-z0-9_]{1,60}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index ai_index_jobs_one_pending on app.ai_index_jobs (source_type, source_id)
  where status = 'pending';
create index ai_index_jobs_due on app.ai_index_jobs (next_attempt_at) where status = 'pending';
create index ai_index_jobs_status on app.ai_index_jobs (status, updated_at);

-- Internal. Queues one source; a source already waiting is not queued twice.
create or replace function app.queue_index(p_type text, p_id uuid) returns void
language plpgsql set search_path = ''
as $$
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  insert into app.ai_index_jobs (source_type, source_id) values (p_type, p_id)
  on conflict (source_type, source_id) where status = 'pending' do nothing;
end
$$;

-- Internal. The text of a source as it should be indexed now:
--   [{"visibility": "students"|"staff", "title": ..., "text": ...}]
-- or null when the source is gone or not published (its chunks are removed).
-- Replaced by later migrations as source types are added.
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
  end if;
  return v_doc;
end
$$;

-- A source row changed. Unpublishing or deleting removes its chunks at once,
-- so search never returns what students may no longer see; anything else is
-- queued and the worker works out what changed.
--   TG_ARGV[0] source type, TG_ARGV[1] the column holding the source id
create or replace function app.ai_source_changed() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_row jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
  v_id uuid := (v_row ->> tg_argv[1])::uuid;
begin
  if tg_op = 'DELETE' or coalesce((v_row ->> 'is_published')::boolean, true) is false then
    -- A deleted notes row leaves its topic: that is an edit, not a removal.
    if tg_op = 'DELETE' and tg_argv[1] <> 'id' then
      perform app.queue_index(tg_argv[0], v_id);
    else
      delete from app.ai_chunks c where c.source_type = tg_argv[0] and c.source_id = v_id;
      delete from app.ai_index_jobs j
      where j.source_type = tg_argv[0] and j.source_id = v_id and j.status = 'pending';
    end if;
  else
    perform app.queue_index(tg_argv[0], v_id);
  end if;
  return null;
end
$$;

create trigger gd_topics_index after insert or update or delete on app.gd_topics
  for each row execute function app.ai_source_changed('gd_topic', 'id');
create trigger gd_topic_notes_index after insert or update or delete on app.gd_topic_notes
  for each row execute function app.ai_source_changed('gd_topic', 'topic_id');
create trigger words_index after insert or update or delete on app.words
  for each row execute function app.ai_source_changed('word', 'id');
create trigger mba_case_studies_index after insert or update or delete on app.mba_case_studies
  for each row execute function app.ai_source_changed('case_study', 'id');

-- Who may work the queue: an admin, or the indexing worker with its key.
create or replace function app.assert_indexer() returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not (app.is_admin() or app.is_worker('indexer')) then
    raise exception 'the index is for the indexing worker' using errcode = '42501';
  end if;
end
$$;

-- Tells the database which model and version the API is configured for.
-- The worker calls it at the start of every run. The first call fixes it. A different one later becomes the target: every
-- source is queued again, the old vectors keep answering searches, and the
-- switch happens in one statement when every chunk has its new vector.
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
    where c.visibility <> 'owner'
      and (c.embedding_model, c.embedding_version)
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

-- Internal. When a move to another model is under way and every chunk has its
-- new vector, makes the new vectors the ones searches use.
create or replace function app.ai_try_switch_embeddings() returns boolean
language plpgsql set search_path = ''
as $$
declare
  v_state app.ai_index_state%rowtype;
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  select s.* into v_state from app.ai_index_state s for update;
  if not found
     or (v_state.active_model, v_state.active_version)
        = (v_state.target_model, v_state.target_version) then
    return false;
  end if;
  if exists (
       select 1 from app.ai_chunks c
       where (c.pending_model, c.pending_version)
             is distinct from (v_state.target_model, v_state.target_version))
     or exists (select 1 from app.ai_index_jobs j where j.status in ('pending', 'running')) then
    return false;
  end if;
  update app.ai_chunks c
  set embedding = c.pending_embedding, embedding_model = c.pending_model,
      embedding_version = c.pending_version,
      pending_embedding = null, pending_model = null, pending_version = null,
      updated_at = now();
  update app.ai_index_state s
  set active_model = s.target_model, active_version = s.target_version, updated_at = now();
  return true;
end
$$;

-- Takes up to p_limit jobs that are due and marks them 'running'. Two workers
-- never get the same job (skip locked). A job left 'running' for 10 minutes
-- (the worker died) is offered again; one that has used all its tries is
-- failed. Each job comes with its document, or null when the source is gone.
--   42501  not an admin and no valid worker key      22023  p_limit not 1..50
create or replace function app.claim_index_jobs(p_limit integer default 10)
returns table (id uuid, source_type text, source_id uuid, attempts integer, document jsonb)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_max integer := app.setting_int('ai_index_max_attempts');
begin
  perform app.assert_indexer();
  if p_limit is null or p_limit not between 1 and 50 then
    raise exception 'limit must be between 1 and 50' using errcode = '22023';
  end if;

  delete from app.ai_index_jobs j
  where j.status = 'done' and j.updated_at < now() - interval '7 days';
  update app.ai_index_jobs j
  set status = case when j.attempts >= v_max then 'failed' else 'pending' end,
      last_error = coalesce(j.last_error, 'worker_stopped'), claimed_at = null, updated_at = now()
  where j.status = 'running' and j.claimed_at < now() - interval '10 minutes'
    -- a newer pending job for the same source already covers it
    and not exists (
      select 1 from app.ai_index_jobs p
      where p.source_type = j.source_type and p.source_id = j.source_id
        and p.status = 'pending');
  update app.ai_index_jobs j
  set status = 'failed', last_error = coalesce(j.last_error, 'worker_stopped'), updated_at = now()
  where j.status = 'running' and j.claimed_at < now() - interval '10 minutes';

  return query
  with due as (
    select j.id from app.ai_index_jobs j
    where j.status = 'pending' and j.next_attempt_at <= now()
    order by j.next_attempt_at, j.created_at
    limit p_limit
    for update skip locked
  ), taken as (
    update app.ai_index_jobs j
    set status = 'running', attempts = j.attempts + 1, claimed_at = now(), updated_at = now()
    from due where j.id = due.id
    returning j.id, j.source_type, j.source_id, j.attempts
  )
  select t.id, t.source_type, t.source_id, t.attempts,
         app.ai_source_document(t.source_type, t.source_id)
  from taken t;
end
$$;

-- The worker has split a job's document into chunks. Stores the text (which
-- full-text search can use at once), drops chunks that no longer exist, and
-- returns the chunks that still need a vector. A chunk whose text, model and
-- version match a vector already held anywhere is given that vector here, so
-- the same text is never embedded twice.
--   p_chunks  [{"chunk_no", "visibility", "title", "body", "hash"}], at most 200
--   returns   slot 'active' (the vector searches use) or 'pending' (the model
--             being moved to), with the model and version to embed with
--   42501 as above   P0002 no such running job   22023 p_chunks is not valid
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
          or (e ->> 'visibility') not in ('staff', 'students')
          or coalesce(e ->> 'hash', '') !~ '^[0-9a-f]{64}$'
          or char_length(coalesce(e ->> 'body', '')) not between 1 and 6000
          or char_length(coalesce(e ->> 'title', '')) > 300)
     or (select count(distinct e ->> 'chunk_no') from jsonb_array_elements(p_chunks) e)
        <> jsonb_array_length(p_chunks) then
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
    (source_type, source_id, chunk_no, visibility, title, body, content_hash)
  select v_job.source_type, v_job.source_id, (e ->> 'chunk_no')::integer, e ->> 'visibility',
         coalesce(e ->> 'title', ''), e ->> 'body', e ->> 'hash'
  from jsonb_array_elements(p_chunks) e
  on conflict (source_type, source_id, chunk_no) do update
    set visibility = excluded.visibility, title = excluded.title, body = excluded.body,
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

-- Stores the vectors the worker got for a job's chunks.
--   p_items  [{"chunk_id", "embedding": [768 numbers of unit length]}]
--   42501 as above   P0002 no such running job
--   22023 an item is not a chunk of this job, or a vector is not 768 unit-length numbers
create or replace function app.store_chunk_vectors(
  p_job uuid, p_slot text, p_model text, p_version integer, p_items jsonb
) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_job app.ai_index_jobs%rowtype;
  v_state app.ai_index_state%rowtype;
  v_item jsonb;
  v_vector extensions.vector(768);
  v_count integer := 0;
begin
  perform app.assert_indexer();
  select j.* into v_job from app.ai_index_jobs j
  where j.id = p_job and j.status = 'running' for update;
  if not found then
    raise exception 'job not found' using errcode = 'P0002';
  end if;
  select s.* into v_state from app.ai_index_state s;
  if p_slot not in ('active', 'pending')
     or (p_slot = 'active' and (p_model, p_version)
         is distinct from (v_state.active_model, v_state.active_version))
     or (p_slot = 'pending' and (p_model, p_version)
         is distinct from (v_state.target_model, v_state.target_version))
     or p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) > 200 then
    raise exception 'vectors are not for the current model' using errcode = '22023';
  end if;
  for v_item in select e from jsonb_array_elements(p_items) as t (e) loop
    if jsonb_typeof(v_item -> 'embedding') is distinct from 'array'
       or jsonb_array_length(v_item -> 'embedding') <> 768 then
      raise exception 'a vector must have 768 numbers' using errcode = '22023';
    end if;
    begin
      v_vector := (v_item ->> 'embedding')::extensions.vector(768);
    exception when others then
      raise exception 'a vector must have 768 numbers' using errcode = '22023';
    end;
    if abs(extensions.vector_norm(v_vector) - 1) > 0.01 then
      raise exception 'a vector must have unit length' using errcode = '22023';
    end if;
    if p_slot = 'active' then
      update app.ai_chunks c
      set embedding = v_vector, embedding_model = p_model, embedding_version = p_version,
          updated_at = now()
      where c.id = (v_item ->> 'chunk_id')::uuid
        and c.source_type = v_job.source_type and c.source_id = v_job.source_id;
    else
      update app.ai_chunks c
      set pending_embedding = v_vector, pending_model = p_model, pending_version = p_version,
          updated_at = now()
      where c.id = (v_item ->> 'chunk_id')::uuid
        and c.source_type = v_job.source_type and c.source_id = v_job.source_id;
    end if;
    if not found then
      raise exception 'not a chunk of this job' using errcode = '22023';
    end if;
    v_count := v_count + 1;
  end loop;
  return v_count;
end
$$;

-- The job is finished. Returns true when this completed a move to a new model.
create or replace function app.finish_index_job(p_job uuid) returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.assert_indexer();
  update app.ai_index_jobs j
  set status = 'done', last_error = null, claimed_at = null, updated_at = now()
  where j.id = p_job and j.status = 'running';
  if not found then
    raise exception 'job not found' using errcode = 'P0002';
  end if;
  return app.ai_try_switch_embeddings();
end
$$;

-- The job could not be done. It goes back to 'pending' to be tried again
-- after 1, 2, 4 ... minutes (an hour at most), or to 'failed' when its tries
-- are used up. p_count_attempt false gives the try back: the provider was
-- only busy, or the day's allowance was used up. Returns the new status.
create or replace function app.fail_index_job(
  p_job uuid, p_error text, p_count_attempt boolean default true, p_retry_seconds integer default null
) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_max integer := app.setting_int('ai_index_max_attempts');
  v_job app.ai_index_jobs%rowtype;
  v_status text;
begin
  perform app.assert_indexer();
  select j.* into v_job from app.ai_index_jobs j
  where j.id = p_job and j.status = 'running' for update;
  if not found then
    raise exception 'job not found' using errcode = 'P0002';
  end if;
  if not coalesce(p_count_attempt, true) then
    v_job.attempts := greatest(v_job.attempts - 1, 0);
  end if;
  v_status := case when v_job.attempts >= v_max then 'failed' else 'pending' end;
  if v_status = 'pending' and exists (
       select 1 from app.ai_index_jobs p
       where p.source_type = v_job.source_type and p.source_id = v_job.source_id
         and p.status = 'pending') then
    -- a newer job for the same source is already waiting: this one is not needed
    delete from app.ai_index_jobs j where j.id = p_job;
    return 'pending';
  end if;
  update app.ai_index_jobs j
  set status = v_status, attempts = v_job.attempts, claimed_at = null, updated_at = now(),
      next_attempt_at = now() + make_interval(secs => least(greatest(
        coalesce(p_retry_seconds, 60 * (2 ^ least(v_job.attempts, 6))::integer), 30), 3600)),
      last_error = case when coalesce(p_error, '') ~ '^[a-z0-9_]{1,60}$' then p_error
                        else 'error' end
  where j.id = p_job;
  return v_status;
end
$$;

-- Admin: try a failed job again from the start.
create or replace function app.retry_index_job(p_job uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_job app.ai_index_jobs%rowtype;
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  select j.* into v_job from app.ai_index_jobs j
  where j.id = p_job and j.status = 'failed' for update;
  if not found then
    raise exception 'job not found' using errcode = 'P0002';
  end if;
  if exists (select 1 from app.ai_index_jobs p
             where p.source_type = v_job.source_type and p.source_id = v_job.source_id
               and p.status = 'pending') then
    delete from app.ai_index_jobs j where j.id = p_job;
  else
    update app.ai_index_jobs j
    set status = 'pending', attempts = 0, next_attempt_at = now(), last_error = null,
        updated_at = now()
    where j.id = p_job;
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- Retrieval
-- ---------------------------------------------------------------------------
-- Internal: the one hybrid search. Filters first (source type, visibility,
-- owner, and the vectors of the model in use), then ranks by vector similarity
-- and by full-text, and joins the two lists by reciprocal rank fusion.
--   p_embedding   the query as 768 unit-length numbers, or null: full-text only
--                 (the embedding provider is down, switched off or over its cap)
--   p_model, p_version  what p_embedding was made with. If that is not the
--                 model the stored vectors are from, full-text only.
--   p_min_similarity  vector matches below this cosine similarity are dropped
-- A filtered vector search can come back short when the nearest rows are
-- filtered out, so it asks the index for many more rows than it returns.
-- Callers are the wrappers that decide what a caller may search.
create or replace function app.search_chunks_core(
  p_query text, p_embedding real[], p_model text, p_version integer,
  p_types text[], p_visibility text[], p_owner uuid, p_exclude_source uuid,
  p_limit integer, p_min_similarity real
) returns table (
  chunk_id uuid, source_type text, source_id uuid, chunk_no integer, visibility text,
  title text, body text, similarity real, text_rank real, score real
)
language plpgsql set search_path = ''
as $$
#variable_conflict use_column
declare
  v_vector extensions.vector(768);
  v_tsq tsquery;
  v_terms text;
  v_fetch integer;
  v_limit integer := least(greatest(coalesce(p_limit, 5), 1), 50);
  v_min real := coalesce(p_min_similarity, 0);
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  v_fetch := least(greatest(v_limit * 8, 40), 400);

  if p_embedding is not null and array_length(p_embedding, 1) = 768 and exists (
       select 1 from app.ai_index_state s
       where s.active_model = p_model and s.active_version = p_version) then
    v_vector := p_embedding::extensions.vector(768);
    perform set_config('hnsw.ef_search', v_fetch::text, true);
    begin
      -- pgvector 0.8 and later: keep scanning until enough rows pass the filter
      perform set_config('hnsw.iterative_scan', 'relaxed_order', true);
    exception when others then
      null;
    end;
  end if;

  -- Any of the query's words may match: the 40 it uses most.
  select string_agg(w.lexeme, ' | ') into v_terms
  from (
    select t.lexeme
    from unnest(to_tsvector('english', left(coalesce(p_query, ''), 8000))) as t
    where t.lexeme ~ '^[a-z0-9]{3,40}$'
    order by array_length(t.positions, 1) desc, t.lexeme
    limit 40
  ) w;
  if v_terms is not null then
    v_tsq := to_tsquery('english', v_terms);
  end if;

  return query
  with vec as (
    select c.id, (1 - (c.embedding operator(extensions.<=>) v_vector))::real as similarity
    from app.ai_chunks c
    where v_vector is not null and c.embedding is not null
      and c.embedding_model = p_model and c.embedding_version = p_version
      and c.source_type = any (p_types) and c.visibility = any (p_visibility)
      and (c.visibility <> 'owner' or c.owner_id = p_owner)
      and (p_exclude_source is null or c.source_id <> p_exclude_source)
    order by c.embedding operator(extensions.<=>) v_vector
    limit v_fetch
  ), vec_ranked as (
    select v.id, v.similarity, row_number() over (order by v.similarity desc, v.id) as place
    from vec v where v.similarity >= v_min
  ), txt as (
    select c.id, ts_rank_cd(c.fts, v_tsq)::real as text_rank
    from app.ai_chunks c
    where v_tsq is not null and c.fts @@ v_tsq
      and c.source_type = any (p_types) and c.visibility = any (p_visibility)
      and (c.visibility <> 'owner' or c.owner_id = p_owner)
      and (p_exclude_source is null or c.source_id <> p_exclude_source)
    order by text_rank desc, c.id
    limit v_fetch
  ), txt_ranked as (
    select t.id, t.text_rank, row_number() over (order by t.text_rank desc, t.id) as place
    from txt t
  ), fused as (
    select coalesce(v.id, t.id) as id, v.similarity, t.text_rank,
           (coalesce(1.0 / (60 + v.place), 0) + coalesce(1.0 / (60 + t.place), 0))::real as score
    from vec_ranked v full join txt_ranked t on t.id = v.id
  )
  select c.id, c.source_type, c.source_id, c.chunk_no, c.visibility, c.title, c.body,
         f.similarity, f.text_rank, f.score
  from fused f join app.ai_chunks c on c.id = f.id
  order by f.score desc, c.id
  limit v_limit;
end
$$;

-- Staff: search everything that is not a student's own, to check the index
-- and to measure retrieval. Students search only through the functions of
-- the feature they are using.
create or replace function app.search_chunks(
  p_query text, p_embedding real[], p_model text, p_version integer,
  p_types text[], p_limit integer default 5, p_min_similarity real default 0
) returns table (
  chunk_id uuid, source_type text, source_id uuid, chunk_no integer, visibility text,
  title text, body text, similarity real, text_rank real, score real
)
language plpgsql security definer set search_path = ''
as $$
begin
  if not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  return query
  select * from app.search_chunks_core(
    p_query, p_embedding, p_model, p_version, p_types, array['staff', 'students'],
    null, null, p_limit, p_min_similarity);
end
$$;

-- The model and version stored vectors are from, for the API to embed a
-- query with. Null before the worker has run once.
create or replace function app.active_embedding() returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object('model', s.active_model, 'version', s.active_version)
  from app.ai_index_state s
  where app.is_active()
$$;

-- ---------------------------------------------------------------------------
-- Caps
-- ---------------------------------------------------------------------------
-- Calls a student has claimed per feature and India day, and the academy's
-- total (which also counts the indexing worker's embedding calls).
create table app.ai_feature_usage (
  user_id uuid not null references app.profiles (id) on delete cascade,
  day date not null,
  feature text not null check (feature ~ '^[a-z][a-z0-9_]{2,40}$'),
  calls integer not null default 0 check (calls >= 0),
  primary key (user_id, day, feature)
);
create table app.ai_daily_totals (
  day date not null,
  feature text not null check (feature ~ '^[a-z][a-z0-9_]{2,40}$'),
  calls integer not null default 0 check (calls >= 0),
  primary key (day, feature)
);

-- Counts one call of p_feature for the caller before a provider is asked.
-- The settings ai_cap_<feature>_student and ai_cap_<feature>_academy bound it.
--   42501 not signed in      22023 unknown feature
--   WZ901 the caller's allowance for today is used up
--   WZ902 the academy's allowance for today is used up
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
  if p_feature is null or p_feature not in ('embedding', 'writing_review', 'gd_review') then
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

-- Gives back one call claimed today: the provider failed before a result.
create or replace function app.release_ai_call(p_feature text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_day date := app.today();
begin
  if v_user is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ai_cap:' || coalesce(p_feature, ''), 0));
  update app.ai_feature_usage u set calls = u.calls - 1
  where u.user_id = v_user and u.day = v_day and u.feature = p_feature and u.calls > 0;
  if found then
    update app.ai_daily_totals t set calls = t.calls - 1
    where t.day = v_day and t.feature = p_feature and t.calls > 0;
  end if;
end
$$;

-- The indexing worker asks for p_calls embedding calls from the academy's
-- allowance. Returns false, and counts nothing, when they do not fit.
create or replace function app.claim_worker_embedding(p_calls integer) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_day date := app.today();
  v_all integer;
begin
  perform app.assert_indexer();
  if p_calls is null or p_calls not between 1 and 1000 then
    raise exception 'calls must be between 1 and 1000' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ai_cap:embedding', 0));
  select coalesce((select t.calls from app.ai_daily_totals t
                   where t.day = v_day and t.feature = 'embedding'), 0) into v_all;
  if v_all + p_calls > app.setting_int('ai_cap_embedding_academy') then
    return false;
  end if;
  insert into app.ai_daily_totals as t (day, feature, calls) values (v_day, 'embedding', p_calls)
  on conflict (day, feature) do update set calls = t.calls + p_calls;
  return true;
end
$$;

-- Gives back calls the worker claimed today: the provider failed before a result.
create or replace function app.release_worker_embedding(p_calls integer) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.assert_indexer();
  if p_calls is null or p_calls not between 1 and 1000 then
    raise exception 'calls must be between 1 and 1000' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ai_cap:embedding', 0));
  update app.ai_daily_totals t set calls = greatest(t.calls - p_calls, 0)
  where t.day = app.today() and t.feature = 'embedding';
end
$$;

-- Counts one request to a provider's model for the whole academy and returns
-- how many have been made today, or -1 without counting when p_limit is
-- already reached. The free plans are small and shared by every feature.
--   42501 not signed in      22023 names or limit not valid
create or replace function app.claim_provider_request(
  p_provider text, p_model text, p_limit integer
) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_count integer;
begin
  if app.current_user_id() is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if coalesce(p_provider, '') !~ '^[a-z][a-z0-9_-]{1,39}$'
     or coalesce(p_model, '') !~ '^[A-Za-z0-9._:/-]{1,80}$'
     or p_limit is null or p_limit < 1 then
    raise exception 'provider, model or limit is not valid' using errcode = '22023';
  end if;
  insert into app.ai_provider_usage as u (provider, model, day, requests)
  values (p_provider, p_model, app.today(), 1)
  on conflict (provider, model, day) do update set requests = u.requests + 1
    where u.requests < p_limit
  returning u.requests into v_count;
  return coalesce(v_count, -1);
end
$$;

-- ---------------------------------------------------------------------------
-- Call log: what was asked of which model and how it went. Never the text,
-- and never who.
-- ---------------------------------------------------------------------------
create table app.ai_call_log (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  feature text not null check (feature ~ '^[a-z][a-z0-9_]{2,40}$'),
  provider text not null default '' check (char_length(provider) <= 40),
  model text not null default '' check (char_length(model) <= 100),
  prompt_version text not null default '' check (char_length(prompt_version) <= 40),
  latency_ms integer not null default 0 check (latency_ms >= 0),
  input_tokens integer not null default 0 check (input_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0),
  chunk_ids uuid[] not null default '{}',
  chunk_scores real[] not null default '{}',
  outcome text not null check (outcome ~ '^[a-z0-9_]{1,40}$')
);
create index ai_call_log_at on app.ai_call_log (at desc);

create or replace function app.log_ai_call(
  p_feature text, p_provider text, p_model text, p_prompt_version text, p_latency_ms integer,
  p_input_tokens integer, p_output_tokens integer, p_chunk_ids uuid[], p_chunk_scores real[],
  p_outcome text
) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not ((app.current_user_id() is not null and app.is_active()) or app.is_worker('indexer')) then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  insert into app.ai_call_log
    (feature, provider, model, prompt_version, latency_ms, input_tokens, output_tokens,
     chunk_ids, chunk_scores, outcome)
  values
    (p_feature, left(coalesce(p_provider, ''), 40), left(coalesce(p_model, ''), 100),
     left(coalesce(p_prompt_version, ''), 40), greatest(coalesce(p_latency_ms, 0), 0),
     greatest(coalesce(p_input_tokens, 0), 0), greatest(coalesce(p_output_tokens, 0), 0),
     coalesce(p_chunk_ids[1:50], '{}'), coalesce(p_chunk_scores[1:50], '{}'), p_outcome);
  -- keep a month
  delete from app.ai_call_log l
  where l.id in (select o.id from app.ai_call_log o
                 where o.at < now() - interval '30 days' limit 200);
end
$$;

-- Admin: the state of the index and today's use of each allowance.
create or replace function app.ai_health() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_day date := app.today();
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'today', v_day,
    'embedding', (
      select jsonb_build_object(
        'active_model', s.active_model, 'active_version', s.active_version,
        'target_model', s.target_model, 'target_version', s.target_version,
        'moving', (s.active_model, s.active_version)
                  is distinct from (s.target_model, s.target_version))
      from app.ai_index_state s),
    'chunks', (
      select jsonb_build_object(
        'total', count(*), 'with_vector', count(*) filter (where c.embedding is not null),
        'sources', count(distinct (c.source_type, c.source_id)))
      from app.ai_chunks c),
    'queue', (
      select jsonb_build_object(
        'pending', count(*) filter (where j.status = 'pending'),
        'running', count(*) filter (where j.status = 'running'),
        'failed', count(*) filter (where j.status = 'failed'),
        'oldest_pending_at', min(j.created_at) filter (where j.status = 'pending'))
      from app.ai_index_jobs j),
    'failed_jobs', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', f.id, 'source_type', f.source_type, 'source_id', f.source_id,
               'attempts', f.attempts, 'last_error', f.last_error, 'updated_at', f.updated_at)
               order by f.updated_at desc), '[]'::jsonb)
      from (select j.* from app.ai_index_jobs j where j.status = 'failed'
            order by j.updated_at desc limit 50) f),
    'usage', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'feature', x.feature,
               'used', coalesce((select t.calls from app.ai_daily_totals t
                                 where t.day = v_day and t.feature = x.feature), 0),
               'cap', app.setting_int('ai_cap_' || x.feature || '_academy'),
               'per_student', app.setting_int('ai_cap_' || x.feature || '_student'))
               order by x.place), '[]'::jsonb)
      from (values (1, 'writing_review'), (2, 'gd_review'), (3, 'embedding')) as x (place, feature)),
    'providers', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'provider', u.provider, 'model', u.model, 'requests', u.requests)
               order by u.provider, u.model), '[]'::jsonb)
      from app.ai_provider_usage u where u.day = v_day),
    'calls_24h', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'feature', g.feature, 'outcome', g.outcome, 'calls', g.calls,
               'average_ms', g.average_ms) order by g.feature, g.outcome), '[]'::jsonb)
      from (select l.feature, l.outcome, count(*) as calls,
                   round(avg(l.latency_ms))::integer as average_ms
            from app.ai_call_log l where l.at > now() - interval '24 hours'
            group by l.feature, l.outcome) g));
end
$$;

-- ---------------------------------------------------------------------------
-- Row-level security and grants
-- ---------------------------------------------------------------------------
alter table app.ai_chunks enable row level security;
alter table app.ai_index_state enable row level security;
alter table app.ai_index_jobs enable row level security;
alter table app.ai_feature_usage enable row level security;
alter table app.ai_daily_totals enable row level security;
alter table app.ai_call_log enable row level security;

-- A student's own chunks are theirs alone. Staff content is for staff here;
-- students reach it only through the functions that decide what they may see.
create policy ai_chunks_select on app.ai_chunks for select to wingz_api
  using ((select app.is_staff()) and visibility <> 'owner'
         or (visibility = 'owner' and owner_id = (select app.current_user_id())));
create policy ai_index_state_select on app.ai_index_state for select to wingz_api
  using ((select app.is_staff()));
create policy ai_index_jobs_select on app.ai_index_jobs for select to wingz_api
  using ((select app.is_admin()));
create policy ai_feature_usage_select on app.ai_feature_usage for select to wingz_api
  using (user_id = (select app.current_user_id()) or (select app.is_admin()));
create policy ai_daily_totals_select on app.ai_daily_totals for select to wingz_api
  using ((select app.is_admin()));
create policy ai_call_log_select on app.ai_call_log for select to wingz_api
  using ((select app.is_admin()));

revoke all on all tables in schema app from public;
revoke all on all functions in schema app from public;
grant select on app.ai_chunks, app.ai_index_state, app.ai_index_jobs, app.ai_feature_usage,
  app.ai_daily_totals, app.ai_call_log to wingz_api;
grant execute on all functions in schema app to wingz_api;

-- What is already published is indexed too.
insert into app.ai_index_jobs (source_type, source_id)
select 'gd_topic', t.id from app.gd_topics t where t.is_published
union all select 'word', w.id from app.words w where w.is_published
union all select 'case_study', c.id from app.mba_case_studies c where c.is_published
on conflict (source_type, source_id) where status = 'pending' do nothing;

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
