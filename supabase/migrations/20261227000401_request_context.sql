-- Fewer round trips per request.
--
-- The database is in another country from the API, so every statement costs
-- a round trip. Before this file a feature route cost three before its own
-- work began: who is calling (app.auth_context), may they use the feature
-- (app.feature_allowed), is this their current device (app.device_is_current).
-- app.request_context answers all three in the first one.
--
-- Nothing about the rules changes:
--   * it answers only for the caller the transaction is bound to, exactly as
--     app.auth_context does;
--   * the feature answer comes from app.feature_allowed and the device answer
--     from app.device_is_current, the same functions the routes and the
--     policies call, in the same transaction;
--   * it is still asked on every request, so a blocked account, a signed-out
--     session, a feature switched off or a device replaced takes effect on
--     the next request.
-- app.auth_context stays, for an API version that has not been redeployed yet.

-- role and status are returned as text: an enum would make every new
-- connection look its type up first (six more round trips).
create or replace function app.request_context(
  p_user_id uuid, p_session_id uuid, p_device_hash text default null
)
returns table (
  role text,
  status text,
  must_change_password boolean,
  full_name text,
  email text,
  phone text,
  session_active boolean,
  -- keys of app.feature_access the caller may use right now; empty for a
  -- blocked account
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
      select f.feature_key
      from app.feature_access f
      where p.status = 'active' and app.feature_allowed(f.feature_key)
      order by f.feature_key
    ),
    p_device_hash is not null and coalesce(app.device_is_current(p_device_hash), false)
  from app.profiles p
  where p.id = p_user_id
    and p_user_id = app.current_user_id()
$$;

-- What the app shell needs, in one statement instead of two: the features
-- (app.my_features) and the caller's own enrolments.
create or replace function app.my_account()
returns table (features jsonb, enrollments jsonb)
language sql stable security definer set search_path = ''
as $$
  select
    coalesce((
      select jsonb_agg(
               jsonb_build_object(
                 'feature_key', f.feature_key, 'title', f.title, 'mode', f.mode,
                 'allowed', f.allowed)
               order by f.sort_order, f.feature_key)
      from app.my_features() f
    ), '[]'::jsonb),
    coalesce((
      select jsonb_agg(
               jsonb_build_object(
                 'course_id', e.course_id, 'course_slug', c.slug, 'course_title', c.title,
                 'course_icon', c.icon, 'access_until', e.access_until,
                 'has_access', app.has_course_access(e.course_id))
               order by c.sort_order, c.title, c.id)
      from app.enrollments e
      join app.courses c on c.id = e.course_id
      where e.user_id = app.current_user_id()
        and e.status <> 'cancelled'
        and app.is_active()
    ), '[]'::jsonb)
$$;

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to wingz_api;
