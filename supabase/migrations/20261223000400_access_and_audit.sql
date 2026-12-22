-- Feature access, devices, audit log, access log, security flags, idempotency.

create type app.feature_mode as enum ('all_users', 'enrolled', 'courses', 'coming_soon');
create type app.access_resource as enum ('lesson', 'asset', 'submission_file');
create type app.flag_kind as enum ('rapid_lesson_access', 'device_limit', 'other');

-- ---------------------------------------------------------------------------
-- Feature access: the admin decides who can use each feature.
-- ---------------------------------------------------------------------------
create table app.feature_access (
  feature_key text primary key check (feature_key ~ '^[a-z][a-z0-9_]{1,40}$'),
  title text not null check (char_length(title) between 1 and 80),
  mode app.feature_mode not null default 'coming_soon',
  sort_order integer not null default 0,
  updated_by uuid references app.profiles (id) on delete set null,
  updated_at timestamptz not null default now()
);

create trigger feature_access_touch before update on app.feature_access
  for each row execute function app.touch_updated_at();

-- Used only when mode = 'courses'.
create table app.feature_access_courses (
  feature_key text not null references app.feature_access (feature_key) on delete cascade,
  course_id uuid not null references app.courses (id) on delete cascade,
  primary key (feature_key, course_id)
);

-- The single rule for "may the caller use this feature". The API calls it on
-- every feature route and policies call it as the second layer.
--   staff          -> always (so they can prepare a feature before launch)
--   all_users      -> any active account
--   enrolled       -> a currently valid enrollment in any course
--   courses        -> a currently valid enrollment in one of the listed courses
--   coming_soon    -> nobody but staff
--   unknown key    -> nobody but staff
create function app.feature_allowed(p_feature_key text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select app.is_staff() or (
    app.is_active() and coalesce((
      select case f.mode
        when 'all_users' then true
        when 'enrolled' then app.has_any_enrollment()
        when 'courses' then exists (
          select 1
          from app.feature_access_courses fc
          where fc.feature_key = f.feature_key
            and app.has_course_access(fc.course_id)
        )
        else false
      end
      from app.feature_access f
      where f.feature_key = p_feature_key
    ), false)
  )
$$;

-- Everything the app shell needs to draw the navigation, in one call.
create function app.my_features()
returns table (feature_key text, title text, mode app.feature_mode, allowed boolean, sort_order integer)
language sql stable security definer set search_path = ''
as $$
  select f.feature_key, f.title, f.mode, app.feature_allowed(f.feature_key), f.sort_order
  from app.feature_access f
  where app.is_active()
  order by f.sort_order, f.feature_key
$$;

-- ---------------------------------------------------------------------------
-- Devices: a student may register 2 devices and use one at a time.
-- ---------------------------------------------------------------------------
create table app.user_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app.profiles (id) on delete cascade,
  device_hash text not null check (char_length(device_hash) = 64),
  label text not null default '' check (char_length(label) <= 120),
  is_current boolean not null default false,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  unique (user_id, device_hash)
);

create unique index user_devices_one_current on app.user_devices (user_id) where is_current;

-- Returns 'ok' or 'limit'. Staff and general users are not limited.
create function app.register_device(p_device_hash text, p_label text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_role app.user_role := app.current_user_role();
  v_known boolean;
  v_count integer;
  v_max constant integer := 2;
begin
  if v_user is null or v_role is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_device_hash is null or char_length(p_device_hash) <> 64 then
    raise exception 'invalid device' using errcode = '22023';
  end if;

  -- Serialise registrations of one user so two tabs cannot both pass the limit.
  perform 1 from app.profiles where id = v_user for update;

  select exists (
    select 1 from app.user_devices d where d.user_id = v_user and d.device_hash = p_device_hash
  ) into v_known;

  if not v_known and v_role = 'student' then
    select count(*) into v_count from app.user_devices d where d.user_id = v_user;
    if v_count >= v_max then
      insert into app.security_flags (user_id, kind, details)
      select v_user, 'device_limit', jsonb_build_object('label', left(coalesce(p_label, ''), 120))
      where not exists (
        select 1 from app.security_flags f
        where f.user_id = v_user and f.kind = 'device_limit'
          and f.resolved_at is null and f.created_at > now() - interval '1 day'
      );
      return 'limit';
    end if;
  end if;

  update app.user_devices set is_current = false
  where user_id = v_user and is_current and device_hash <> p_device_hash;

  insert into app.user_devices (user_id, device_hash, label, is_current)
  values (v_user, p_device_hash, left(coalesce(p_label, ''), 120), true)
  on conflict (user_id, device_hash)
  do update set is_current = true, last_seen_at = now(), label = excluded.label;

  return 'ok';
end
$$;

-- True when this device is the caller's current one. Only students are bound
-- to a device.
create function app.device_is_current(p_device_hash text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(app.current_user_role() <> 'student', false) or exists (
    select 1
    from app.user_devices d
    where d.user_id = app.current_user_id()
      and d.device_hash = p_device_hash
      and d.is_current
  )
$$;

-- ---------------------------------------------------------------------------
-- Audit log: sign-ins and every admin write. Append-only.
-- ---------------------------------------------------------------------------
create table app.audit_log (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  actor_id uuid references app.profiles (id) on delete set null,
  actor_role app.user_role,
  action text not null check (action ~ '^[a-z][a-z0-9_.]{2,60}$'),
  entity_type text check (entity_type is null or char_length(entity_type) <= 60),
  entity_id uuid,
  request_id text check (request_id is null or char_length(request_id) <= 64),
  ip inet,
  details jsonb not null default '{}'::jsonb
);

create index audit_log_at_idx on app.audit_log (at desc);
create index audit_log_actor_idx on app.audit_log (actor_id, at desc);
create index audit_log_entity_idx on app.audit_log (entity_type, entity_id);

-- ---------------------------------------------------------------------------
-- Access log: every lesson and file a user opens.
-- ---------------------------------------------------------------------------
create table app.access_log (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  user_id uuid not null references app.profiles (id) on delete cascade,
  session_id uuid,
  resource_type app.access_resource not null,
  resource_id uuid not null,
  ip inet
);

create index access_log_user_idx on app.access_log (user_id, at desc);
create index access_log_resource_idx on app.access_log (resource_type, resource_id, at desc);

create table app.security_flags (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app.profiles (id) on delete cascade,
  kind app.flag_kind not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  resolved_by uuid references app.profiles (id) on delete set null,
  resolved_at timestamptz,
  resolution_note text check (resolution_note is null or char_length(resolution_note) <= 1000)
);

create index security_flags_open_idx on app.security_flags (created_at desc) where resolved_at is null;
create index security_flags_user_idx on app.security_flags (user_id, created_at desc);

-- Records one access and raises a flag for admin review when a student opens
-- an unusual number of different lessons in a short time.
create function app.log_access(p_resource_type app.access_resource, p_resource_id uuid, p_ip inet)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_recent integer;
  v_window constant interval := interval '10 minutes';
  v_threshold constant integer := 25;
begin
  if v_user is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  insert into app.access_log (user_id, session_id, resource_type, resource_id, ip)
  values (v_user, app.current_session_id(), p_resource_type, p_resource_id, p_ip);

  if p_resource_type <> 'lesson' or app.is_staff() then
    return;
  end if;

  select count(distinct a.resource_id) into v_recent
  from app.access_log a
  where a.user_id = v_user
    and a.resource_type = 'lesson'
    and a.at > now() - v_window;

  if v_recent > v_threshold then
    insert into app.security_flags (user_id, kind, details)
    select v_user, 'rapid_lesson_access',
           jsonb_build_object('lessons', v_recent, 'window_minutes', 10)
    where not exists (
      select 1 from app.security_flags f
      where f.user_id = v_user and f.kind = 'rapid_lesson_access'
        and f.resolved_at is null and f.created_at > now() - interval '1 hour'
    );
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- Idempotency: a repeated write with the same key returns the first result.
-- ---------------------------------------------------------------------------
create table app.idempotency_keys (
  user_id uuid not null references app.profiles (id) on delete cascade,
  key text not null check (char_length(key) between 8 and 128),
  route text not null check (char_length(route) <= 200),
  request_hash text not null check (char_length(request_hash) = 64),
  response_status integer not null,
  response_body jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id, key)
);

create index idempotency_keys_created_idx on app.idempotency_keys (created_at);
