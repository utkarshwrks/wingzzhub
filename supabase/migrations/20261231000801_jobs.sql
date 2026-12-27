-- Client features, phase 3: internships and jobs from real sources.
--
-- Listings come from source adapters in the API (an official jobs API, and
-- openings the academy's staff post by hand). What is protected here, not in
-- the API:
--   * A listing is stored once per (source, external id), so a sync can run
--     twice. Malformed records are counted and left out, never stored.
--   * Students have no policy on app.jobs. They read live listings only
--     through functions behind the `opportunities` feature (next migration).
--   * "Live" is decided on every read: open, not hidden, published, not a
--     duplicate, its closing date not passed and (for outside sources) not
--     older than 45 days. A job that stops being live disappears at once,
--     whether or not a sync has run since.
--   * Outside listings are written only by the sync functions, which accept
--     the `jobs` worker key or an admin. Staff write academy openings only.
--   * Closed listings are deleted, with their search chunks, 30 days later.
--   * The number of open listings is capped by a setting.

insert into app.settings (key, value, min_value, max_value, unit, description) values
  ('jobs_sync_page_budget', 10, 1, 100, 'pages',
   'Pages of listings one sync run may ask a job source for (20 listings a page).'),
  ('jobs_reconfirm_per_run', 40, 0, 500, 'listings',
   'Open listings each sync run checks again with their source, oldest check first.'),
  ('jobs_max_open', 5000, 100, 50000, 'listings',
   'Most open listings kept. More than this does not fit the free database and embedding plans.')
on conflict (key) do nothing;

create type app.job_kind as enum ('internship', 'full_time', 'part_time', 'contract');

create table app.job_sources (
  key text primary key check (key ~ '^[a-z_]{2,30}$'),
  name text not null check (char_length(name) between 1 and 60),
  is_enabled boolean not null default false,
  last_started_at timestamptz,
  last_finished_at timestamptz,
  last_ok_at timestamptz,
  last_error text check (last_error is null or last_error ~ '^[a-z0-9_]{1,60}$'),
  last_added integer not null default 0,
  last_updated integer not null default 0,
  last_closed integer not null default 0,
  last_rejected integer not null default 0
);

insert into app.job_sources (key, name, is_enabled) values
  ('himalayas', 'Himalayas', true),
  ('academy', 'Academy', true),
  ('adzuna', 'Adzuna', false)
on conflict (key) do nothing;

create table app.job_sync_runs (
  id uuid primary key default gen_random_uuid(),
  source text not null references app.job_sources (key) on delete cascade,
  finished_at timestamptz not null default now(),
  ok boolean not null,
  error text check (error is null or error ~ '^[a-z0-9_]{1,60}$'),
  added integer not null default 0,
  updated integer not null default 0,
  closed integer not null default 0,
  rejected integer not null default 0
);
create index job_sync_runs_recent on app.job_sync_runs (finished_at desc);

-- Lower case, single spaces, no repeats, in the order given. Skills on a job
-- and on a career profile are stored this way so they can be compared.
create or replace function app.normal_skills(p_items text[], p_max integer) returns text[]
language sql immutable set search_path = ''
as $$
  select coalesce(array_agg(s.item order by s.place), '{}')
  from (
    select x.item, min(x.place) as place
    from (
      select btrim(regexp_replace(lower(u.item), '[[:space:][:cntrl:]]+', ' ', 'g')) as item,
             u.place
      from unnest(coalesce(p_items, '{}')) with ordinality as u (item, place)
      where u.item is not null
    ) x
    where char_length(x.item) between 1 and 40
    group by x.item
    order by min(x.place)
    limit greatest(p_max, 0)
  ) s
$$;

-- The same job posted twice has the same title, company and place.
create or replace function app.job_dedupe_key(
  p_title text, p_company text, p_location text, p_remote boolean
) returns text
language sql immutable set search_path = ''
as $$
  select btrim(regexp_replace(lower(coalesce(p_title, '')), '[^a-z0-9]+', ' ', 'g')) || '|'
      || btrim(regexp_replace(lower(coalesce(p_company, '')), '[^a-z0-9]+', ' ', 'g')) || '|'
      || case when btrim(coalesce(p_location, '')) = '' and coalesce(p_remote, false) then 'remote'
              else btrim(regexp_replace(lower(coalesce(p_location, '')), '[^a-z0-9]+', ' ', 'g'))
         end
$$;

create table app.jobs (
  id uuid primary key default gen_random_uuid(),
  source text not null references app.job_sources (key),
  external_id text not null check (char_length(external_id) between 1 and 300),
  title text not null check (char_length(title) between 1 and 200 and title = btrim(title)),
  company text not null check (char_length(company) between 1 and 200 and company = btrim(company)),
  kind app.job_kind not null,
  seniority text[] not null default '{}'
    check (seniority <@ array['intern', 'entry', 'junior', 'mid', 'senior', 'lead']),
  -- English country names the job is open to; none with `worldwide` false means not stated
  countries text[] not null default '{}' check (app.text_list_ok(countries, 0, 60, 60)),
  worldwide boolean not null default false,
  is_remote boolean not null default false,
  location text not null default '' check (char_length(location) <= 200),
  skills text[] not null default '{}' check (app.text_list_ok(skills, 0, 40, 40)),
  categories text[] not null default '{}' check (app.text_list_ok(categories, 0, 20, 60)),
  salary_text text not null default '' check (char_length(salary_text) <= 200),
  -- plain text: source HTML is converted before it gets here
  description text not null check (char_length(description) between 1 and 12000),
  apply_url text check (apply_url is null or app.external_url_is_safe(apply_url)),
  apply_email text check (
    apply_email is null
    or (char_length(apply_email) <= 254
        and apply_email ~ '^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$')),
  -- the listing on the source's own site, for the visible "via" link
  listing_url text check (listing_url is null or app.external_url_is_safe(listing_url)),
  posted_at timestamptz not null default now(),
  closes_at timestamptz,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  last_confirmed_at timestamptz not null default now(),
  status text not null default 'open' check (status in ('open', 'closed')),
  closed_at timestamptz,
  closed_reason text
    check (closed_reason is null
           or closed_reason in ('gone', 'old', 'closing_date', 'staff', 'cap')),
  is_hidden boolean not null default false,
  is_published boolean not null default true,
  dedupe_key text not null default '',
  duplicate_of uuid references app.jobs (id) on delete set null,
  created_by uuid references app.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source, external_id),
  constraint jobs_apply check (apply_url is not null or apply_email is not null),
  constraint jobs_closed check ((status = 'closed') = (closed_at is not null)),
  constraint jobs_academy_closing check (source <> 'academy' or closes_at is not null),
  constraint jobs_outside_link check (source = 'academy' or apply_url is not null)
);
create index jobs_open on app.jobs (posted_at desc) where status = 'open';
create index jobs_confirm on app.jobs (source, last_confirmed_at) where status = 'open';
create index jobs_dedupe on app.jobs (dedupe_key) where status = 'open';
create index jobs_closed_at on app.jobs (closed_at) where status = 'closed';
create index jobs_duplicate_of on app.jobs (duplicate_of) where duplicate_of is not null;
create index jobs_created_by on app.jobs (created_by) where created_by is not null;

-- Whether a listing may be shown to students now.
create or replace function app.job_is_live(j app.jobs) returns boolean
language sql stable set search_path = ''
as $$
  select j.status = 'open' and not j.is_hidden and j.is_published and j.duplicate_of is null
     and (j.closes_at is null or j.closes_at > now())
     and (j.source = 'academy' or j.posted_at > now() - interval '45 days')
$$;

-- Keeps the derived columns right whoever writes the row.
create or replace function app.jobs_before_write() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.source = 'academy' then
    new.external_id := new.id::text;
  end if;
  new.skills := app.normal_skills(new.skills, 40);
  new.dedupe_key := app.job_dedupe_key(new.title, new.company, new.location, new.is_remote);
  new.updated_at := now();
  if new.status = 'closed' and new.closed_at is null then
    new.closed_at := now();
    new.closed_reason := coalesce(new.closed_reason, 'staff');
  elsif new.status = 'open' then
    new.closed_at := null;
    new.closed_reason := null;
  end if;
  return new;
end
$$;
create trigger jobs_before_write before insert or update on app.jobs
  for each row execute function app.jobs_before_write();

-- The search index follows a listing: queued when its text changes while it
-- can be shown, removed when it cannot.
alter table app.ai_chunks drop constraint ai_chunks_source_type_check;
alter table app.ai_chunks add constraint ai_chunks_source_type_check
  check (source_type in ('gd_topic', 'writing_prompt', 'word', 'case_study', 'job',
                         'career_profile'));

create or replace function app.jobs_index_changed() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    delete from app.ai_chunks c where c.source_type = 'job' and c.source_id = old.id;
    delete from app.ai_index_jobs j
    where j.source_type = 'job' and j.source_id = old.id and j.status = 'pending';
    return null;
  end if;
  if tg_op = 'UPDATE' and
     (new.title, new.company, new.kind, new.skills, new.description, new.status, new.is_hidden,
      new.is_published, new.duplicate_of)
     is not distinct from
     (old.title, old.company, old.kind, old.skills, old.description, old.status, old.is_hidden,
      old.is_published, old.duplicate_of) then
    return null;
  end if;
  if new.status = 'open' and not new.is_hidden and new.is_published and new.duplicate_of is null then
    perform app.queue_index('job', new.id);
  else
    delete from app.ai_chunks c where c.source_type = 'job' and c.source_id = new.id;
    delete from app.ai_index_jobs j
    where j.source_type = 'job' and j.source_id = new.id and j.status = 'pending';
  end if;
  return null;
end
$$;
create trigger jobs_index after insert or update or delete on app.jobs
  for each row execute function app.jobs_index_changed();

-- Among open listings with the same title, company and place one is kept:
-- the academy's own first, then the one seen first, then the one posted first.
create or replace function app.mark_job_duplicates() returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_changed integer;
begin
  if not (app.is_staff() or app.is_worker('jobs')) then
    raise exception 'staff only' using errcode = '42501';
  end if;
  with ranked as (
    select j.id,
           first_value(j.id) over (
             partition by j.dedupe_key
             order by (j.source = 'academy') desc, j.first_seen_at, j.posted_at, j.id) as keeper
    from app.jobs j
    where j.status = 'open' and not j.is_hidden and j.is_published
      and (j.closes_at is null or j.closes_at > now())
  )
  update app.jobs j set duplicate_of = nullif(r.keeper, j.id)
  from ranked r
  where r.id = j.id and j.duplicate_of is distinct from nullif(r.keeper, j.id);
  get diagnostics v_changed = row_count;
  return v_changed;
end
$$;

create or replace function app.assert_jobs_worker() returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not (app.is_admin() or app.is_worker('jobs')) then
    raise exception 'job sync is for the jobs worker' using errcode = '42501';
  end if;
end
$$;

-- Starts a sync of one source. Returns {"enabled": false} for a source that
-- is switched off, {"busy": true} while another run started in the last ten
-- minutes has not finished, otherwise the run's budget.
create or replace function app.begin_job_sync(p_source text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_source app.job_sources%rowtype;
  v_open integer;
begin
  perform app.assert_jobs_worker();
  select s.* into v_source from app.job_sources s where s.key = p_source for update;
  if not found or not v_source.is_enabled then
    return jsonb_build_object('enabled', false);
  end if;
  if v_source.last_started_at > now() - interval '10 minutes'
     and (v_source.last_finished_at is null
          or v_source.last_finished_at < v_source.last_started_at) then
    return jsonb_build_object('enabled', true, 'busy', true);
  end if;
  update app.job_sources s set last_started_at = now() where s.key = p_source;
  select count(*) into v_open from app.jobs j where j.status = 'open';
  return jsonb_build_object(
    'enabled', true, 'busy', false,
    'page_budget', app.setting_int('jobs_sync_page_budget'),
    'reconfirm', app.setting_int('jobs_reconfirm_per_run'),
    'room', greatest(app.setting_int('jobs_max_open') - v_open, 0));
end
$$;

-- Stores normalised listings from an outside source.
--   p_jobs  [{"external_id", "title", "company", "kind", "seniority": [], "countries": [],
--             "worldwide", "is_remote", "location", "skills": [], "categories": [],
--             "salary_text", "description", "apply_url", "listing_url",
--             "posted_at", "closes_at"}]  (at most 200)
-- A record that is not well formed is counted in "rejected" and left out.
-- A new listing that does not fit under the cap is counted in "capped".
create or replace function app.upsert_jobs(p_source text, p_jobs jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  e jsonb;
  v_added integer := 0;
  v_updated integer := 0;
  v_rejected integer := 0;
  v_capped integer := 0;
  v_open integer;
  v_max integer := app.setting_int('jobs_max_open');
  v_id uuid;
  v_posted timestamptz;
  v_closes timestamptz;
  v_stamp constant text :=
    '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$';
begin
  perform app.assert_jobs_worker();
  if p_source = 'academy' or not exists (
       select 1 from app.job_sources s where s.key = p_source and s.is_enabled) then
    raise exception 'not a source that can be synced' using errcode = '22023';
  end if;
  if p_jobs is null or jsonb_typeof(p_jobs) <> 'array' or jsonb_array_length(p_jobs) > 200 then
    raise exception 'jobs are not valid' using errcode = '22023';
  end if;
  select count(*) into v_open from app.jobs j where j.status = 'open';

  for e in select * from jsonb_array_elements(p_jobs) loop
    begin
      if jsonb_typeof(e) <> 'object'
         or jsonb_typeof(e -> 'external_id') is distinct from 'string'
         or jsonb_typeof(e -> 'title') is distinct from 'string'
         or jsonb_typeof(e -> 'company') is distinct from 'string'
         or jsonb_typeof(e -> 'description') is distinct from 'string'
         or jsonb_typeof(e -> 'apply_url') is distinct from 'string'
         or coalesce(e ->> 'kind', '') not in ('internship', 'full_time', 'part_time', 'contract')
         or coalesce(e ->> 'posted_at', '') !~ v_stamp
         or (e ? 'closes_at' and jsonb_typeof(e -> 'closes_at') <> 'null'
             and coalesce(e ->> 'closes_at', '') !~ v_stamp)
         or exists (
              select 1 from unnest(array['seniority', 'countries', 'skills', 'categories']) k
              where e ? k and jsonb_typeof(e -> k) <> 'array')
         or exists (
              select 1
              from unnest(array['seniority', 'countries', 'skills', 'categories']) k,
                   jsonb_array_elements(coalesce(e -> k, '[]'::jsonb)) x
              where jsonb_typeof(x) <> 'string') then
        v_rejected := v_rejected + 1;
        continue;
      end if;
      v_posted := (e ->> 'posted_at')::timestamptz;
      v_closes := nullif(e ->> 'closes_at', '')::timestamptz;
      if v_posted > now() + interval '1 day' then
        v_rejected := v_rejected + 1;
        continue;
      end if;

      select j.id into v_id from app.jobs j
      where j.source = p_source and j.external_id = e ->> 'external_id';
      if not found then
        if v_open >= v_max then
          v_capped := v_capped + 1;
          continue;
        end if;
        insert into app.jobs
          (source, external_id, title, company, kind, seniority, countries, worldwide, is_remote,
           location, skills, categories, salary_text, description, apply_url, listing_url,
           posted_at, closes_at)
        values
          (p_source, e ->> 'external_id', btrim(e ->> 'title'), btrim(e ->> 'company'),
           (e ->> 'kind')::app.job_kind,
           array(select jsonb_array_elements_text(coalesce(e -> 'seniority', '[]'::jsonb))),
           array(select jsonb_array_elements_text(coalesce(e -> 'countries', '[]'::jsonb))),
           coalesce((e ->> 'worldwide')::boolean, false),
           coalesce((e ->> 'is_remote')::boolean, false),
           coalesce(e ->> 'location', ''),
           array(select jsonb_array_elements_text(coalesce(e -> 'skills', '[]'::jsonb))),
           array(select jsonb_array_elements_text(coalesce(e -> 'categories', '[]'::jsonb))),
           coalesce(e ->> 'salary_text', ''), e ->> 'description', e ->> 'apply_url',
           e ->> 'listing_url', v_posted, v_closes);
        v_added := v_added + 1;
        v_open := v_open + 1;
      else
        update app.jobs j
        set title = btrim(e ->> 'title'), company = btrim(e ->> 'company'),
            kind = (e ->> 'kind')::app.job_kind,
            seniority = array(select jsonb_array_elements_text(coalesce(e -> 'seniority', '[]'::jsonb))),
            countries = array(select jsonb_array_elements_text(coalesce(e -> 'countries', '[]'::jsonb))),
            worldwide = coalesce((e ->> 'worldwide')::boolean, false),
            is_remote = coalesce((e ->> 'is_remote')::boolean, false),
            location = coalesce(e ->> 'location', ''),
            skills = array(select jsonb_array_elements_text(coalesce(e -> 'skills', '[]'::jsonb))),
            categories = array(select jsonb_array_elements_text(coalesce(e -> 'categories', '[]'::jsonb))),
            salary_text = coalesce(e ->> 'salary_text', ''), description = e ->> 'description',
            apply_url = e ->> 'apply_url', listing_url = e ->> 'listing_url',
            posted_at = v_posted, closes_at = v_closes,
            last_seen_at = now(), last_confirmed_at = now(),
            -- a listing the source shows again is open again, unless staff closed it
            status = case when j.status = 'closed' and j.closed_reason in ('gone', 'cap')
                          then 'open' else j.status end
        where j.id = v_id;
        v_updated := v_updated + 1;
      end if;
    exception
      when data_exception or integrity_constraint_violation then
        v_rejected := v_rejected + 1;
    end;
  end loop;
  perform app.mark_job_duplicates();
  return jsonb_build_object('added', v_added, 'updated', v_updated, 'rejected', v_rejected,
                            'capped', v_capped);
end
$$;

-- The open listings of a source whose last check is the oldest.
create or replace function app.jobs_to_confirm(p_source text, p_limit integer)
returns table (job_id uuid, external_id text)
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.assert_jobs_worker();
  return query
  select j.id, j.external_id from app.jobs j
  where j.source = p_source and j.status = 'open'
  order by j.last_confirmed_at, j.id
  limit least(greatest(coalesce(p_limit, 0), 0), 500);
end
$$;

-- What the source said about them: still open, or gone.
create or replace function app.confirm_jobs(p_source text, p_open text[], p_gone text[])
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_closed integer;
begin
  perform app.assert_jobs_worker();
  if p_source = 'academy' then
    raise exception 'not a source that can be synced' using errcode = '22023';
  end if;
  update app.jobs j set last_confirmed_at = now()
  where j.source = p_source and j.status = 'open' and j.external_id = any (coalesce(p_open, '{}'));
  update app.jobs j set status = 'closed', closed_at = now(), closed_reason = 'gone'
  where j.source = p_source and j.status = 'open' and j.external_id = any (coalesce(p_gone, '{}'));
  get diagnostics v_closed = row_count;
  return v_closed;
end
$$;

-- Closes what has aged out, keeps the cap, deletes what closed 30 days ago.
-- Safe to call at any time; every sync run ends with it.
create or replace function app.tidy_jobs() returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_closed integer := 0;
  v_n integer;
begin
  if not (app.is_staff() or app.is_worker('jobs')) then
    raise exception 'staff only' using errcode = '42501';
  end if;
  update app.jobs j set status = 'closed', closed_at = now(), closed_reason = 'closing_date'
  where j.status = 'open' and j.closes_at is not null and j.closes_at <= now();
  get diagnostics v_n = row_count;
  v_closed := v_closed + v_n;
  update app.jobs j set status = 'closed', closed_at = now(), closed_reason = 'old'
  where j.status = 'open' and j.source <> 'academy' and j.posted_at <= now() - interval '45 days';
  get diagnostics v_n = row_count;
  v_closed := v_closed + v_n;
  -- over the cap: the oldest outside listings go first
  update app.jobs j set status = 'closed', closed_at = now(), closed_reason = 'cap'
  where j.id in (
    select x.id from app.jobs x
    where x.status = 'open' and x.source <> 'academy'
    order by x.posted_at desc, x.id
    offset app.setting_int('jobs_max_open'));
  get diagnostics v_n = row_count;
  v_closed := v_closed + v_n;
  delete from app.jobs j where j.status = 'closed' and j.closed_at < now() - interval '30 days';
  perform app.mark_job_duplicates();
  return v_closed;
end
$$;

-- Ends a run. p_error is null when the source answered. On an error nothing
-- stored is touched except the tidy-up above: the last good data stays.
create or replace function app.finish_job_sync(
  p_source text, p_error text, p_added integer, p_updated integer, p_gone integer,
  p_rejected integer
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_closed integer;
  v_error text := nullif(left(coalesce(p_error, ''), 60), '');
begin
  perform app.assert_jobs_worker();
  if v_error is not null and v_error !~ '^[a-z0-9_]{1,60}$' then
    v_error := 'error';
  end if;
  v_closed := app.tidy_jobs() + coalesce(p_gone, 0);
  update app.job_sources s
  set last_finished_at = now(),
      last_ok_at = case when v_error is null then now() else s.last_ok_at end,
      last_error = v_error,
      last_added = coalesce(p_added, 0), last_updated = coalesce(p_updated, 0),
      last_closed = v_closed, last_rejected = coalesce(p_rejected, 0)
  where s.key = p_source;
  if not found then
    raise exception 'no such source' using errcode = 'P0002';
  end if;
  insert into app.job_sync_runs (source, ok, error, added, updated, closed, rejected)
  values (p_source, v_error is null, v_error, coalesce(p_added, 0), coalesce(p_updated, 0),
          v_closed, coalesce(p_rejected, 0));
  delete from app.job_sync_runs r where r.finished_at < now() - interval '90 days';
  return jsonb_build_object('closed', v_closed);
end
$$;

-- An admin hides or shows any listing.
create or replace function app.set_job_hidden(p_job uuid, p_hidden boolean) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not app.is_admin() then
    raise exception 'admins only' using errcode = '42501';
  end if;
  update app.jobs j set is_hidden = coalesce(p_hidden, false) where j.id = p_job;
  if not found then
    raise exception 'listing not found' using errcode = 'P0002';
  end if;
  perform app.mark_job_duplicates();
end
$$;

-- An admin switches a source on or off.
create or replace function app.set_job_source_enabled(p_source text, p_enabled boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not app.is_admin() then
    raise exception 'admins only' using errcode = '42501';
  end if;
  if p_source = 'adzuna' and coalesce(p_enabled, false) then
    -- an empty slot: there is no adapter behind it yet
    raise exception 'this source is not connected' using errcode = '22023';
  end if;
  update app.job_sources s set is_enabled = coalesce(p_enabled, false) where s.key = p_source;
  if not found then
    raise exception 'no such source' using errcode = 'P0002';
  end if;
end
$$;

-- What the admin page shows: each source with its last run and counts.
create or replace function app.jobs_admin_overview() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'max_open', app.setting_int('jobs_max_open'),
    'open', (select count(*) from app.jobs j where j.status = 'open'),
    'live', (select count(*) from app.jobs j where app.job_is_live(j)),
    'waiting_for_index', (select count(*) from app.ai_index_jobs i
                          where i.source_type = 'job' and i.status in ('pending', 'running')),
    'sources', coalesce((
      select jsonb_agg(jsonb_build_object(
               'key', s.key, 'name', s.name, 'is_enabled', s.is_enabled,
               'last_started_at', s.last_started_at, 'last_finished_at', s.last_finished_at,
               'last_ok_at', s.last_ok_at, 'last_error', s.last_error,
               'last_added', s.last_added, 'last_updated', s.last_updated,
               'last_closed', s.last_closed, 'last_rejected', s.last_rejected,
               'open', (select count(*) from app.jobs j
                        where j.source = s.key and j.status = 'open'),
               'hidden', (select count(*) from app.jobs j
                          where j.source = s.key and j.status = 'open' and j.is_hidden))
             order by s.key)
      from app.job_sources s), '[]'::jsonb),
    'runs', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.finished_at desc)
      from (select x.source, x.finished_at, x.ok, x.error, x.added, x.updated, x.closed,
                   x.rejected
            from app.job_sync_runs x order by x.finished_at desc limit 10) r), '[]'::jsonb));
end
$$;

alter table app.job_sources enable row level security;
alter table app.job_sync_runs enable row level security;
alter table app.jobs enable row level security;

create policy job_sources_select on app.job_sources for select to wingz_api
  using ((select app.is_staff()));
create policy job_sync_runs_select on app.job_sync_runs for select to wingz_api
  using ((select app.is_admin()));
-- Staff read every listing and write the academy's own. Students have no policy.
create policy jobs_select on app.jobs for select to wingz_api
  using ((select app.is_staff()));
create policy jobs_insert on app.jobs for insert to wingz_api
  with check ((select app.is_staff()) and source = 'academy');
create policy jobs_update on app.jobs for update to wingz_api
  using ((select app.is_staff()) and source = 'academy')
  with check ((select app.is_staff()) and source = 'academy');
create policy jobs_delete on app.jobs for delete to wingz_api
  using ((select app.is_admin()) and source = 'academy');

revoke all on all tables in schema app from public;
revoke all on all functions in schema app from public;
grant select on app.job_sources, app.job_sync_runs, app.jobs to wingz_api;
grant insert (id, source, title, company, kind, seniority, countries, worldwide, is_remote,
              location, skills, categories, salary_text, description, apply_url, apply_email,
              posted_at, closes_at, is_published, created_by)
  on app.jobs to wingz_api;
grant update (title, company, kind, seniority, countries, worldwide, is_remote, location, skills,
              categories, salary_text, description, apply_url, apply_email, closes_at,
              is_published, status)
  on app.jobs to wingz_api;
grant delete on app.jobs to wingz_api;
grant execute on all functions in schema app to wingz_api;
