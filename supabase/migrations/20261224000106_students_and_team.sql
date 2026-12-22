-- Phase 2, students and the admin team.
--
-- Blocking, device removal, enrolment edits and the "upgrade a user to a
-- student" action already work through the Phase 1 policies (admin only).
-- This adds the indexes the student list needs and moves the role rules of
-- the admin team into the database:
--   * nobody can remove their own admin role (or block themselves as admin);
--   * the last active admin cannot be removed, demoted or blocked;
--   * a person whose staff role is removed becomes a plain user, or a student
--     only if they really have an enrolment. (In the old app a removed admin
--     turned into a student with no courses and showed up in the student list.)
--
-- State errors:  WZ201 you cannot change your own admin role
--                WZ202 this is the last active admin
--                WZ203 that account is not staff

-- ---------------------------------------------------------------------------
-- Indexes for search, filter and server-side pagination
-- ---------------------------------------------------------------------------
create index if not exists profiles_role_status_created_idx
  on app.profiles (role, status, created_at desc, id);
create index if not exists profiles_role_name_idx on app.profiles (role, lower(full_name), id);
create index if not exists profiles_phone_idx on app.profiles (phone) where phone is not null;
create index if not exists enrollments_course_status_idx on app.enrollments (course_id, status);
create index if not exists enrollments_expiring_idx on app.enrollments (access_until)
  where status = 'active' and access_until is not null;
create index if not exists enrollments_due_idx on app.enrollments (next_due_on)
  where status = 'active' and next_due_on is not null;

-- ---------------------------------------------------------------------------
-- Role rules, as a trigger so they hold for every way a profile is changed
-- ---------------------------------------------------------------------------
create or replace function app.profiles_role_rules() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_caller uuid := app.current_user_id();
begin
  if tg_op = 'UPDATE' then
    -- Staff role removed: what they become is decided here, not by the caller.
    if old.role in ('admin', 'trainer') and new.role in ('user', 'student') then
      new.role := case when exists (
        select 1 from app.enrollments e where e.user_id = old.id and e.status <> 'cancelled'
      ) then 'student' else 'user' end::app.user_role;
    end if;
    if not (old.role = 'admin' and old.status = 'active'
            and (new.role <> 'admin' or new.status <> 'active')) then
      return new;
    end if;
    if v_caller is not null and v_caller = old.id then
      raise exception 'you cannot remove or block your own admin account' using errcode = 'WZ201';
    end if;
  elsif not (old.role = 'admin' and old.status = 'active') then
    return old;
  end if;

  -- One at a time, so two admins removing each other cannot both succeed.
  perform pg_advisory_xact_lock(hashtext('app.admin_roster'));
  if not exists (
    select 1 from app.profiles p
    where p.role = 'admin' and p.status = 'active' and p.id <> old.id
  ) then
    raise exception 'the last active admin cannot be removed' using errcode = 'WZ202';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end
$$;

drop trigger if exists profiles_role_rules on app.profiles;
create trigger profiles_role_rules before update of role, status or delete on app.profiles
  for each row execute function app.profiles_role_rules();

-- ---------------------------------------------------------------------------
-- Admin team
-- ---------------------------------------------------------------------------
-- Makes an account a trainer or an admin. Admin only. Returns the new role.
--   22023  p_role is not 'trainer' or 'admin'
--   P0002  no such account
--   WZ201  the target is the caller
create or replace function app.set_staff_role(p_user_id uuid, p_role app.user_role)
returns app.user_role
language plpgsql security definer set search_path = ''
as $$
declare
  v_role app.user_role;
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  if p_role is null or p_role not in ('trainer', 'admin') then
    raise exception 'role must be trainer or admin' using errcode = '22023';
  end if;
  if p_user_id = app.current_user_id() then
    raise exception 'you cannot change your own role' using errcode = 'WZ201';
  end if;
  update app.profiles p set role = p_role where p.id = p_user_id returning p.role into v_role;
  if not found then
    raise exception 'account not found' using errcode = 'P0002';
  end if;
  return v_role;
end
$$;

-- Removes a staff role. Admin only. Returns what the person is now: 'student'
-- if they have an enrolment that is not cancelled, otherwise 'user'.
--   P0002  no such account        WZ203  the account is not staff
--   WZ201  the target is the caller
create or replace function app.revoke_staff_role(p_user_id uuid) returns app.user_role
language plpgsql security definer set search_path = ''
as $$
declare
  v_role app.user_role;
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  if p_user_id = app.current_user_id() then
    raise exception 'you cannot change your own role' using errcode = 'WZ201';
  end if;
  select p.role into v_role from app.profiles p where p.id = p_user_id for update;
  if not found then
    raise exception 'account not found' using errcode = 'P0002';
  end if;
  if v_role not in ('admin', 'trainer') then
    raise exception 'that account is not staff' using errcode = 'WZ203';
  end if;
  -- The trigger above turns 'user' into 'student' when there are enrolments.
  update app.profiles p set role = 'user' where p.id = p_user_id returning p.role into v_role;
  return v_role;
end
$$;

-- ---------------------------------------------------------------------------
-- Enrolling a general user makes them a student
-- ---------------------------------------------------------------------------
-- Staff accounts keep their role.
create or replace function app.enrollments_promote_user() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update app.profiles p set role = 'student' where p.id = new.user_id and p.role = 'user';
  return new;
end
$$;

drop trigger if exists enrollments_promote_user on app.enrollments;
create trigger enrollments_promote_user after insert on app.enrollments
  for each row execute function app.enrollments_promote_user();

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to wingz_api;
