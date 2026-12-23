-- Counselling fixes after the security review, and outbox retention.
--
--   * A student could book and cancel the same slot without end, and every
--     round queued four mails. Bookings a student creates in 24 hours are now
--     counted whatever became of them (WZ511).
--   * The two "no double booking" constraints are per role, so a trainer who
--     was booked as a trainer could also be a student of somebody else at the
--     same instant. The booking function now refuses that in both directions,
--     and takes both people's booking locks so two requests cannot pass
--     together.
--   * The meeting link is given only while the caller may still use
--     counselling, and blocking an account cancels the sessions it had booked
--     as a student and tells the trainer.
--   * A meeting link must be a plain https address with a plain host name:
--     no "user@" part, no backslash, nothing outside printable ASCII.
--   * app.purge_old_outbox removes old sent and failed mails.
--
-- State errors added:
--   WZ511 too many bookings made in the last 24 hours

-- ---------------------------------------------------------------------------
-- Setting
-- ---------------------------------------------------------------------------
insert into app.settings (key, value, min_value, max_value, unit, description) values
  ('counselling_max_bookings_per_day', 6, 1, 50, 'bookings',
   'Counselling bookings a student may make in 24 hours, counting ones since cancelled or moved.')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Meeting link
-- ---------------------------------------------------------------------------
-- True for https://host[:port][/path...] where the host is dot-separated
-- letters, digits and hyphens. That leaves no room for "user@host", and the
-- rest of the address may not hold a space, a control character, a quote, an
-- angle bracket or a backslash (which browsers read as "/"). Only ASCII: a
-- name in another script must be given in its "xn--" form, so what is shown
-- is what is opened. app/core/ics.py applies the same rule.
create or replace function app.meeting_url_is_safe(p_url text) returns boolean
language sql immutable
as $$
  select p_url is not null
    and char_length(p_url) <= 500
    and octet_length(p_url) = char_length(p_url)
    and p_url !~ '[[:space:][:cntrl:]"<>\\]'
    and p_url ~* ('^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+'
                  || '(:[0-9]{1,5})?([/?#].*)?$')
$$;

-- A link stored under the old, looser rule that the new one refuses is
-- removed and that trainer stops taking bookings until they enter a good
-- one. Nothing is deleted and the migration does not stop.
update app.trainer_profiles
set meeting_url = null, accepts_bookings = false
where meeting_url is not null and not app.meeting_url_is_safe(meeting_url);

alter table app.trainer_profiles drop constraint if exists trainer_profiles_meeting_https;
alter table app.trainer_profiles add constraint trainer_profiles_meeting_https
  check (meeting_url is null or app.meeting_url_is_safe(meeting_url));

-- ---------------------------------------------------------------------------
-- Mail
-- ---------------------------------------------------------------------------
-- Internal: queues the mail about a booking for one side, 'student' or
-- 'trainer'. See app.queue_booking_emails for what the payload holds.
create or replace function app.queue_booking_email_to(
  p_booking app.bookings, p_kind text, p_audience text,
  p_previous_starts_at timestamptz default null
) returns void
language plpgsql set search_path = ''
as $$
declare
  v_fmt constant text := 'YYYY-MM-DD"T"HH24:MI:SS"Z"';
  v_link text;
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  if p_audience is null or p_audience not in ('student', 'trainer') then
    raise exception 'the audience is student or trainer' using errcode = '22023';
  end if;
  if p_booking.status = 'booked' then
    select tp.meeting_url into v_link
    from app.trainer_profiles tp where tp.user_id = p_booking.trainer_id;
  end if;
  perform app.queue_email(
    case p_audience when 'student' then p_booking.student_id else p_booking.trainer_id end,
    p_kind,
    jsonb_build_object(
      'booking_id', p_booking.id,
      'ics_uid', 'booking-' || p_booking.series_id::text || '@wingzhub',
      'sequence',
        p_booking.reschedule_count + case when p_booking.status = 'cancelled' then 1 else 0 end,
      'trainer_name', (select p.full_name from app.profiles p where p.id = p_booking.trainer_id),
      'student_name', (select p.full_name from app.profiles p where p.id = p_booking.student_id),
      'starts_at', to_char(p_booking.starts_at at time zone 'UTC', v_fmt),
      'ends_at', to_char(p_booking.ends_at at time zone 'UTC', v_fmt),
      'previous_starts_at', to_char(p_previous_starts_at at time zone 'UTC', v_fmt),
      'topic', p_booking.topic,
      'meeting_url', v_link,
      'cancel_reason', p_booking.cancel_reason,
      'cancelled_by', p_booking.cancelled_by_kind,
      'audience', p_audience
    ));
end
$$;

-- Internal: one mail to the student and one to the trainer, as before.
create or replace function app.queue_booking_emails(
  p_booking app.bookings, p_kind text, p_previous_starts_at timestamptz default null
) returns void
language plpgsql set search_path = ''
as $$
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  perform app.queue_booking_email_to(p_booking, p_kind, 'student', p_previous_starts_at);
  perform app.queue_booking_email_to(p_booking, p_kind, 'trainer', p_previous_starts_at);
end
$$;

-- ---------------------------------------------------------------------------
-- Booking
-- ---------------------------------------------------------------------------
-- Internal: takes the booking locks of both people of a booking, always in
-- the same order, so two requests that involve the same person run one after
-- the other and cannot wait on each other. Same lock as
-- app.lock_student_bookings.
create or replace function app.lock_booking_parties(p_student uuid, p_trainer uuid) returns void
language plpgsql set search_path = ''
as $$
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('app.bookings:' || least(p_student, p_trainer)::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('app.bookings:' || greatest(p_student, p_trainer)::text, 0));
end
$$;

-- Internal: checks the slot and the student's limits and inserts the booking.
-- The caller holds both people's booking locks (app.lock_booking_parties), so
-- the counts and the cross-role checks are exact.
create or replace function app.place_booking(
  p_student uuid, p_trainer uuid, p_starts_at timestamptz, p_topic text,
  p_previous app.bookings default null
) returns app.bookings
language plpgsql set search_path = ''
as $$
declare
  v_ends_at timestamptz;
  v_day date := (p_starts_at at time zone 'Asia/Kolkata')::date;
  v_max integer;
  v_row app.bookings%rowtype;
  v_constraint text;
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;

  if p_starts_at
     < now() + make_interval(mins => app.setting_int('counselling_min_notice_minutes')) then
    raise exception 'that slot starts too soon to be booked' using errcode = 'WZ502';
  end if;
  if p_starts_at > now() + make_interval(days => app.setting_int('counselling_horizon_days')) then
    raise exception 'that time is not an open slot' using errcode = 'WZ501';
  end if;
  select c.ends_at into v_ends_at
  from app.slot_candidates(v_day, v_day, p_trainer) c
  where c.starts_at = p_starts_at;
  if not found then
    raise exception 'that time is not an open slot' using errcode = 'WZ501';
  end if;

  -- The constraint would refuse the first half of this too; asking first
  -- gives the student the right message when both they and the trainer are
  -- busy at that time. The second half is a member of staff who is the
  -- trainer of a session then: no constraint covers that.
  if exists (
    select 1 from app.bookings b
    where (b.student_id = p_student or b.trainer_id = p_student) and b.status <> 'cancelled'
      and b.starts_at < v_ends_at and b.ends_at > p_starts_at
  ) then
    raise exception 'you already have a session at that time' using errcode = 'WZ504';
  end if;
  -- And the other way round: the trainer is somebody's student at that time.
  if exists (
    select 1 from app.bookings b
    where b.student_id = p_trainer and b.status <> 'cancelled'
      and b.starts_at < v_ends_at and b.ends_at > p_starts_at
  ) then
    raise exception 'that time is not an open slot' using errcode = 'WZ501';
  end if;

  -- Every booking the student made in the last 24 hours counts, cancelled
  -- and moved ones too: each one sent mail to a trainer.
  v_max := app.setting_int('counselling_max_bookings_per_day');
  if (select count(*) from app.bookings b
      where b.student_id = p_student and b.created_at > now() - interval '24 hours') >= v_max then
    raise exception 'no more than % bookings in 24 hours', v_max using errcode = 'WZ511';
  end if;

  v_max := app.setting_int('counselling_max_upcoming');
  if (select count(*) from app.bookings b
      where b.student_id = p_student and b.status = 'booked' and b.ends_at > now()) >= v_max then
    raise exception 'you already have % upcoming sessions', v_max using errcode = 'WZ505';
  end if;

  -- No 7 days may hold more than the limit, wherever the 7 days start.
  v_max := app.setting_int('counselling_max_per_week');
  if exists (
    with mine as (
      select b.starts_at as t from app.bookings b
      where b.student_id = p_student and b.status <> 'cancelled'
        and b.starts_at > p_starts_at - interval '7 days'
        and b.starts_at < p_starts_at + interval '7 days'
      union all
      select p_starts_at
    )
    select 1 from mine w
    where (select count(*) from mine a where a.t >= w.t and a.t < w.t + interval '7 days') > v_max
  ) then
    raise exception 'no more than % sessions in 7 days', v_max using errcode = 'WZ506';
  end if;

  begin
    insert into app.bookings
      (id, series_id, trainer_id, student_id, starts_at, ends_at, topic,
       rescheduled_from, reschedule_count)
    select n.id, coalesce(p_previous.series_id, n.id), p_trainer, p_student, p_starts_at, v_ends_at,
           coalesce(p_topic, ''), p_previous.id, coalesce(p_previous.reschedule_count + 1, 0)
    from (select gen_random_uuid() as id) n
    returning * into v_row;
  exception when exclusion_violation or deadlock_detected then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'bookings_student_no_overlap' then
      raise exception 'you already have a session at that time' using errcode = 'WZ504';
    end if;
    raise exception 'that slot was just taken' using errcode = 'WZ503';
  end;
  return v_row;
end
$$;

-- Books a slot for the caller. p_starts_at must be the exact start of a slot
-- from app.open_slots. Queues the confirmation mails. Returns the booking id.
--   42501  counselling is not open to the caller (blocked, not enrolled, coming soon)
--   22023  missing argument, topic over 500 characters, or booking yourself
--   WZ501  not an open slot (no such slot, trainer not taking bookings, beyond
--          the horizon, or the trainer is in a session of their own then)
--   WZ502  inside the minimum notice      WZ503  the slot was just taken
--   WZ504  the caller has a session that overlaps, as student or as trainer
--   WZ505  too many upcoming sessions     WZ506  too many sessions in 7 days
--   WZ511  too many bookings made in the last 24 hours
create or replace function app.book_slot(
  p_trainer uuid, p_starts_at timestamptz, p_topic text default ''
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_row app.bookings%rowtype;
begin
  if v_user is null or not app.is_active() or not app.feature_allowed('counselling') then
    raise exception 'counselling is not available to this account' using errcode = '42501';
  end if;
  if p_trainer is null or p_starts_at is null then
    raise exception 'trainer and start time are required' using errcode = '22023';
  end if;
  if char_length(coalesce(p_topic, '')) > 500 then
    raise exception 'the topic must be 500 characters or fewer' using errcode = '22023';
  end if;
  if p_trainer = v_user then
    raise exception 'you cannot book a session with yourself' using errcode = '22023';
  end if;

  perform app.lock_booking_parties(v_user, p_trainer);
  -- Asked again now that the lock is held: an account blocked while this
  -- request waited must not get a booking after its sessions were cancelled.
  if not app.is_active() then
    raise exception 'counselling is not available to this account' using errcode = '42501';
  end if;
  v_row := app.place_booking(v_user, p_trainer, p_starts_at, btrim(coalesce(p_topic, '')));
  perform app.queue_booking_emails(v_row, 'booking_confirmed');
  return v_row.id;
end
$$;

-- Moves the caller's booking to another open slot of the same trainer. The
-- old booking is released and the new one taken in one step: if the new slot
-- cannot be had, nothing changes. Returns the id of the new booking, which
-- points back at the old one. Queues the mails.
--   42501  counselling is not open to the caller
--   22023  missing argument, or the same time as now
--   P0002  not the caller's booking       WZ509  it is not 'booked' any more
--   WZ507  inside the cutoff              WZ508  moved the maximum number of times
--   WZ501, WZ502, WZ503, WZ504, WZ506, WZ511   as for app.book_slot, about the new slot
create or replace function app.reschedule_booking(p_booking_id uuid, p_new_starts_at timestamptz)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_trainer uuid;
  v_old app.bookings%rowtype;
  v_new app.bookings%rowtype;
begin
  if v_user is null or not app.is_active() or not app.feature_allowed('counselling') then
    raise exception 'counselling is not available to this account' using errcode = '42501';
  end if;
  if p_new_starts_at is null then
    raise exception 'the new start time is required' using errcode = '22023';
  end if;

  -- The trainer of a booking never changes, so it can be read before the locks.
  select b.trainer_id into v_trainer
  from app.bookings b where b.id = p_booking_id and b.student_id = v_user;
  if not found then
    raise exception 'booking not found' using errcode = 'P0002';
  end if;
  perform app.lock_booking_parties(v_user, v_trainer);
  if not app.is_active() then
    raise exception 'counselling is not available to this account' using errcode = '42501';
  end if;
  select b.* into v_old from app.bookings b where b.id = p_booking_id for update;
  if not found or v_old.student_id <> v_user then
    raise exception 'booking not found' using errcode = 'P0002';
  end if;
  if v_old.status <> 'booked' then
    raise exception 'the booking is %', v_old.status using errcode = 'WZ509';
  end if;
  if p_new_starts_at = v_old.starts_at then
    raise exception 'that is the time the session already has' using errcode = '22023';
  end if;
  if now() > v_old.starts_at
             - make_interval(mins => app.setting_int('counselling_cancel_cutoff_minutes')) then
    raise exception 'it is too late to move this session' using errcode = 'WZ507';
  end if;
  if v_old.reschedule_count >= app.setting_int('counselling_max_reschedules') then
    raise exception 'this session cannot be moved again' using errcode = 'WZ508';
  end if;

  update app.bookings b
  set status = 'cancelled', cancel_reason = 'Moved to another time', cancelled_by = v_user,
      cancelled_by_kind = 'student', cancelled_at = now()
  where b.id = p_booking_id;
  v_new := app.place_booking(v_user, v_old.trainer_id, p_new_starts_at, v_old.topic, v_old);
  perform app.queue_booking_emails(v_new, 'booking_rescheduled', v_old.starts_at);
  return v_new.id;
end
$$;

-- The slots a student can book between two India dates (inclusive, at most
-- 31 days). As before, and a slot is also left out when the trainer is
-- somebody's student then, or the caller is somebody's trainer then.
--   42501  counselling is not open to the caller
--   22023  dates missing, in the wrong order, or more than 31 days apart
create or replace function app.open_slots(p_from date, p_to date, p_trainer uuid default null)
returns table (trainer_id uuid, trainer_name text, starts_at timestamptz, ends_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_user uuid := app.current_user_id();
  v_earliest timestamptz;
  v_latest timestamptz;
begin
  if v_user is null or not app.is_active() or not app.feature_allowed('counselling') then
    raise exception 'counselling is not available to this account' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 31 then
    raise exception 'choose a range of at most 31 days' using errcode = '22023';
  end if;
  v_earliest := now() + make_interval(mins => app.setting_int('counselling_min_notice_minutes'));
  v_latest := now() + make_interval(days => app.setting_int('counselling_horizon_days'));

  return query
  select c.trainer_id, p.full_name, c.starts_at, c.ends_at
  from app.slot_candidates(p_from, p_to, p_trainer) c
  join app.profiles p on p.id = c.trainer_id
  where c.starts_at >= v_earliest and c.starts_at <= v_latest
    and c.trainer_id <> v_user
    and not exists (
      select 1 from app.bookings b
      where b.status <> 'cancelled'
        and (b.trainer_id in (c.trainer_id, v_user) or b.student_id in (c.trainer_id, v_user))
        and b.starts_at < c.ends_at and b.ends_at > c.starts_at
    )
  order by c.starts_at, p.full_name, c.trainer_id;
end
$$;

-- The caller's own bookings, latest start first; one booking when p_booking_id
-- is given. meeting_url is filled only while the booking is 'booked', the
-- session ended less than an hour ago, and the caller may still use
-- counselling: a student whose enrolment has ended or been cancelled still
-- sees the session (and may cancel it) but is not given the link. can_change
-- says whether the student may still cancel or move it.
--   42501  not signed in or blocked       22023  bad page
create or replace function app.my_bookings(
  p_limit integer default 50, p_offset integer default 0, p_booking_id uuid default null
)
returns table (
  id uuid, trainer_id uuid, trainer_name text, starts_at timestamptz, ends_at timestamptz,
  status app.booking_status, topic text, meeting_url text, cancel_reason text,
  cancelled_by text, rescheduled_from uuid, reschedule_count integer, can_change boolean,
  created_at timestamptz
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_user uuid := app.current_user_id();
  v_cutoff interval;
  v_link_allowed boolean;
begin
  if v_user is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  perform app.assert_page(p_limit, p_offset);
  v_cutoff := make_interval(mins => app.setting_int('counselling_cancel_cutoff_minutes'));
  v_link_allowed := coalesce(app.feature_allowed('counselling'), false);

  return query
  select b.id, b.trainer_id, p.full_name, b.starts_at, b.ends_at, b.status, b.topic,
         case when v_link_allowed and b.status = 'booked' and b.ends_at > now() - interval '1 hour'
              then tp.meeting_url end,
         b.cancel_reason, b.cancelled_by_kind, b.rescheduled_from, b.reschedule_count,
         b.status = 'booked' and now() <= b.starts_at - v_cutoff,
         b.created_at
  from app.bookings b
  join app.profiles p on p.id = b.trainer_id
  left join app.trainer_profiles tp on tp.user_id = b.trainer_id
  where b.student_id = v_user
    and (p_booking_id is null or b.id = p_booking_id)
  order by b.starts_at desc, b.id desc
  limit p_limit offset p_offset;
end
$$;

-- ---------------------------------------------------------------------------
-- A blocked account gives its sessions back
-- ---------------------------------------------------------------------------
-- When an account stops being active, the sessions it had booked as a student
-- and that have not started are cancelled, so the slots are open again, and
-- each trainer is told through the outbox. The blocked person is not mailed
-- (the sender would refuse a mail to an account that is not active). A
-- trigger, so it holds for every way an account is blocked. Unblocking does
-- not bring the sessions back.
create or replace function app.release_bookings_of_blocked() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_row app.bookings%rowtype;
begin
  -- After any booking this person has in flight; one that starts later sees
  -- the account as blocked (app.book_slot asks again once it has the lock).
  perform app.lock_student_bookings(new.id);
  for v_row in
    update app.bookings b
    set status = 'cancelled', cancel_reason = 'Account on hold',
        cancelled_by = app.current_user_id(), cancelled_by_kind = 'admin', cancelled_at = now()
    where b.student_id = new.id and b.status = 'booked' and b.starts_at > now()
    returning b.*
  loop
    perform app.queue_booking_email_to(v_row, 'booking_cancelled', 'trainer');
  end loop;
  return null;
end
$$;

drop trigger if exists profiles_release_bookings on app.profiles;
create trigger profiles_release_bookings after update of status on app.profiles
  for each row when (old.status = 'active' and new.status <> 'active')
  execute function app.release_bookings_of_blocked();

-- ---------------------------------------------------------------------------
-- Outbox retention
-- ---------------------------------------------------------------------------
-- Deletes mails that were sent, or given up on, and were queued more than
-- p_days ago. Pending and in-flight mails are never touched. For the mail
-- sender (an admin, or the outbox worker key). Returns how many were removed.
--   42501  not an admin and no valid worker key      22023  p_days not 7..3650
create or replace function app.purge_old_outbox(p_days integer default 90) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_count integer;
begin
  perform app.assert_outbox_sender();
  if p_days is null or p_days not between 7 and 3650 then
    raise exception 'days must be between 7 and 3650' using errcode = '22023';
  end if;
  delete from app.email_outbox o
  where o.status in ('sent', 'failed')
    and o.created_at < now() - make_interval(days => p_days);
  get diagnostics v_count = row_count;
  return v_count;
end
$$;

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to wingz_api;

-- Supabase's browser-facing roles get nothing in this schema.
do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on all functions in schema app from %I', r);
    end if;
  end loop;
end
$$;
