-- app.request_context: answer only for the features the route asks about.
--
-- The first version (…401) worked out every feature on every request. That is
-- eleven calls of app.feature_allowed, about one millisecond of database work
-- on a request that used to need a twentieth of that, and most routes ask
-- about one feature or none. The API now names the features the route
-- declares, and gets back those of them the caller may use.
--
-- The rule is unchanged: each answer is app.feature_allowed(key), in the same
-- transaction, on every request. A key that is not named is not answered here
-- at all; the API then asks app.feature_allowed itself, as it always did.

drop function if exists app.request_context(uuid, uuid, text);

-- role and status are returned as text: an enum would make every new
-- connection look its type up first (six more round trips).
create or replace function app.request_context(
  p_user_id uuid,
  p_session_id uuid,
  p_device_hash text default null,
  p_features text[] default '{}'
)
returns table (
  role text,
  status text,
  must_change_password boolean,
  full_name text,
  email text,
  phone text,
  session_active boolean,
  -- those of p_features the caller may use right now (app.feature_allowed)
  features text[],
  -- app.device_is_current(p_device_hash); false when no device was given
  device_current boolean
)
language sql stable security definer set search_path = ''
as $$
  select
    p.role::text,
    p.status::text,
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
    ),
    array(
      select k.key
      from unnest(coalesce(p_features, '{}'::text[])) as k (key)
      where coalesce(app.feature_allowed(k.key), false)
    ),
    p_device_hash is not null and coalesce(app.device_is_current(p_device_hash), false)
  from app.profiles p
  where p.id = p_user_id
    and p_user_id = app.current_user_id()
$$;

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to wingz_api;
