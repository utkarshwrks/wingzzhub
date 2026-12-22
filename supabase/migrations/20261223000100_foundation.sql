-- WINGZHub foundation: schema, database roles, helper functions, profiles.
--
-- All application tables live in the "app" schema, which is NOT exposed through
-- the Supabase Data API. The browser can therefore never query tables directly,
-- even with a valid user token. Only the FastAPI service (role wingz_api) can.

create schema if not exists app;

-- ---------------------------------------------------------------------------
-- Database roles
-- ---------------------------------------------------------------------------
-- wingz_api is the least-privilege role the API connects as. It is created
-- without LOGIN; enable it once per environment, outside version control:
--   alter role wingz_api with login password '<generated>';
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'wingz_api') then
    create role wingz_api nologin noinherit nocreatedb nocreaterole;
  end if;
end
$$;

revoke all on schema app from public;
grant usage on schema app to wingz_api;

-- Execute rights on functions are revoked from PUBLIC and granted to wingz_api
-- in the row-level security migration, after all functions exist.

do $$
declare
  r text;
begin
  -- Supabase's browser-facing roles get nothing in this schema.
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on schema app from %I', r);
    end if;
  end loop;
end
$$;

-- ---------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------
create type app.user_role as enum ('user', 'student', 'trainer', 'admin');
create type app.account_status as enum ('active', 'blocked');
create type app.level as enum ('basic', 'intermediate', 'advanced');

-- ---------------------------------------------------------------------------
-- Request context
-- ---------------------------------------------------------------------------
-- The API sets these per transaction with set_config(..., true) after it has
-- verified the caller's token. Row-level security reads them.
create function app.current_user_id() returns uuid
language sql stable
as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

create function app.current_session_id() returns uuid
language sql stable
as $$
  select nullif(current_setting('app.session_id', true), '')::uuid
$$;

-- The academy works in Indian Standard Time; "today" must not flip at UTC midnight.
create function app.today() returns date
language sql stable
as $$
  select (now() at time zone 'Asia/Kolkata')::date
$$;

create function app.touch_updated_at() returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end
$$;

-- ---------------------------------------------------------------------------
-- Profiles: one row per auth user. The role lives here, never in the token or
-- in user-editable metadata.
-- ---------------------------------------------------------------------------
create table app.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  role app.user_role not null default 'user',
  status app.account_status not null default 'active',
  full_name text not null default '' check (char_length(full_name) <= 120),
  email text not null check (email = lower(email)),
  phone text check (phone is null or char_length(phone) between 7 and 20),
  must_change_password boolean not null default false,
  created_by uuid references app.profiles (id) on delete set null,
  blocked_at timestamptz,
  blocked_reason text check (blocked_reason is null or char_length(blocked_reason) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index profiles_email_key on app.profiles (email);
create index profiles_role_idx on app.profiles (role);
create index profiles_created_at_idx on app.profiles (created_at desc, id);

create trigger profiles_touch before update on app.profiles
  for each row execute function app.touch_updated_at();

-- Role helpers. SECURITY DEFINER so they can read profiles without recursing
-- into the profiles policies. A blocked account has no role at all.
create function app.current_user_role() returns app.user_role
language sql stable security definer set search_path = ''
as $$
  select p.role
  from app.profiles p
  where p.id = app.current_user_id() and p.status = 'active'
$$;

create function app.is_active() returns boolean
language sql stable security definer set search_path = ''
as $$
  select app.current_user_role() is not null
$$;

create function app.is_admin() returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(app.current_user_role() = 'admin', false)
$$;

create function app.is_staff() returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(app.current_user_role() in ('admin', 'trainer'), false)
$$;

-- Only admins may change the security-relevant columns of a profile. Changes
-- made inside SECURITY DEFINER functions (current_user is then the owner, not
-- wingz_api) are trusted.
create function app.profiles_guard() returns trigger
language plpgsql
as $$
begin
  if current_user <> 'wingz_api' or app.is_admin() then
    return new;
  end if;
  if new.id is distinct from old.id
     or new.role is distinct from old.role
     or new.status is distinct from old.status
     or new.email is distinct from old.email
     or new.must_change_password is distinct from old.must_change_password
     or new.created_by is distinct from old.created_by
     or new.blocked_at is distinct from old.blocked_at
     or new.blocked_reason is distinct from old.blocked_reason then
    raise exception 'only an admin can change this field'
      using errcode = '42501';
  end if;
  return new;
end
$$;

create trigger profiles_guard before update on app.profiles
  for each row execute function app.profiles_guard();

-- ---------------------------------------------------------------------------
-- Keep profiles in step with Supabase Auth
-- ---------------------------------------------------------------------------
-- Every new auth user starts as a general user. The display name is taken
-- from sign-up metadata; nothing else from metadata is trusted.
create function app.handle_new_user() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into app.profiles (id, email, full_name)
  values (
    new.id,
    lower(coalesce(new.email, '')),
    left(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', ''), 120)
  )
  on conflict (id) do nothing;
  return new;
end
$$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function app.handle_new_user();

create function app.handle_user_email_change() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update app.profiles set email = lower(coalesce(new.email, '')) where id = new.id;
  return new;
end
$$;

create trigger on_auth_user_email_changed after update of email on auth.users
  for each row when (old.email is distinct from new.email)
  execute function app.handle_user_email_change();

-- ---------------------------------------------------------------------------
-- Auth context: one call per API request.
-- ---------------------------------------------------------------------------
-- Returns the caller's profile and whether the session in the token still
-- exists. Supabase deletes the session row on logout, so a logged-out token is
-- rejected immediately even though its signature is still valid.
create function app.auth_context(p_user_id uuid, p_session_id uuid)
returns table (
  role app.user_role,
  status app.account_status,
  must_change_password boolean,
  full_name text,
  email text,
  phone text,
  session_active boolean
)
language sql stable security definer set search_path = ''
as $$
  select
    p.role,
    p.status,
    p.must_change_password,
    p.full_name,
    p.email,
    p.phone,
    exists (
      select 1
      from auth.sessions s
      where s.id = p_session_id
        and s.user_id = p_user_id
        and (s.not_after is null or s.not_after > now())
    )
  from app.profiles p
  where p.id = p_user_id
$$;

-- Called after the API has changed the caller's password through Supabase Auth.
create function app.mark_password_changed() returns void
language sql security definer set search_path = ''
as $$
  update app.profiles
  set must_change_password = false
  where id = app.current_user_id()
$$;
