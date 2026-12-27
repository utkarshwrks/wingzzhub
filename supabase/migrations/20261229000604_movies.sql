-- Client features, phase 1: movie recommendations.
--
-- A list of films picked by the academy for English practice, managed by
-- admins. No files, no players, no posters: text and one optional https link
-- to where the film can be watched. Students read published rows only.

insert into app.feature_access (feature_key, title, mode, sort_order) values
  ('movies', 'Movies', 'all_users', 150)
on conflict (feature_key) do nothing;

create type app.movie_difficulty as enum ('easy', 'medium', 'hard');

-- True when p_items holds p_min to p_max texts, each trimmed, not empty, at
-- most p_max_length characters and with no line break. Used by check
-- constraints on short lists (genres, phrases, points, tips, questions).
create or replace function app.text_list_ok(
  p_items text[], p_min integer, p_max integer, p_max_length integer
) returns boolean
language sql immutable set search_path = ''
as $$
  select p_items is not null
    and cardinality(p_items) between p_min and p_max
    and not exists (
      select 1 from unnest(p_items) as t (item)
      where item is null or item <> btrim(item)
         or char_length(item) not between 1 and p_max_length
         or item ~ '[[:cntrl:]]')
$$;

-- An external link shown to students: the rule meeting links already follow
-- (plain https, a dotted ASCII host, no user part, no spaces or quotes).
create or replace function app.external_url_is_safe(p_url text) returns boolean
language sql immutable set search_path = ''
as $$
  select app.meeting_url_is_safe(p_url)
$$;

create table app.movies (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 200),
  year integer not null check (year between 1900 and 2100),
  genres text[] not null check (app.text_list_ok(genres, 1, 5, 30)),
  difficulty app.movie_difficulty not null,
  why_watch text not null check (char_length(why_watch) between 1 and 500),
  -- words or phrases to notice while watching
  phrases text[] not null check (app.text_list_ok(phrases, 5, 10, 120)),
  task text check (task is null or char_length(task) between 1 and 500),
  watch_url text check (watch_url is null or app.external_url_is_safe(watch_url)),
  is_featured boolean not null default false,
  is_published boolean not null default false,
  sort_order integer not null default 0,
  created_by uuid references app.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index movies_list_idx on app.movies (is_featured desc, sort_order, created_at desc, id)
  where is_published;
create index movies_genres_idx on app.movies using gin (genres);

create trigger movies_touch before update on app.movies
  for each row execute function app.touch_updated_at();

-- Sets the order of the admin's list. Every id must be a movie.
create or replace function app.reorder_movies(p_ids uuid[]) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_found integer;
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  perform app.assert_reorder_ids(p_ids);
  select count(*) into v_found
  from (select 1 from app.movies m where m.id = any (p_ids) for update) s;
  if v_found <> cardinality(p_ids) then
    raise exception 'every id must be a movie' using errcode = '22023';
  end if;
  update app.movies m set sort_order = o.ord::integer * 10
  from unnest(p_ids) with ordinality as o (id, ord)
  where m.id = o.id;
  return v_found;
end
$$;

alter table app.movies enable row level security;

create policy movies_select on app.movies for select to wingz_api
  using ((select app.is_staff())
         or (is_published and (select app.feature_allowed('movies'))));
create policy movies_insert on app.movies for insert to wingz_api
  with check ((select app.is_admin()));
create policy movies_update on app.movies for update to wingz_api
  using ((select app.is_admin())) with check ((select app.is_admin()));
create policy movies_delete on app.movies for delete to wingz_api
  using ((select app.is_admin()));

revoke all on all tables in schema app from public;
revoke all on all functions in schema app from public;
grant select, insert, update, delete on app.movies to wingz_api;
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
