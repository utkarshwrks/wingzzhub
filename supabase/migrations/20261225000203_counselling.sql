-- Phase 3, one-to-one counselling.
--
-- A trainer says when they are free each week (in India time) and marks
-- exceptions. Slots are worked out from that, never stored. A student books
-- one; the booking stores the instants in UTC.
--
-- Double booking is impossible by constraint, not by a check-then-insert:
-- two exclusion constraints on app.bookings refuse a second live booking
-- that overlaps the first, one per trainer and one per student. Two requests
-- for the same slot that arrive together therefore end as exactly one
-- booking; the loser is told "that slot was just taken".
--
-- The constraints need "same person AND overlapping time". The usual way is
-- the btree_gist extension (which Supabase offers). It is not used here
-- because the throwaway Postgres the test suite starts on a laptop does not
-- ship it. Instead the pair (person, instant) is a small composite type and
-- the booking is a range over it: [(person, start), (person, end)). Ranges
-- of different people never overlap, and ranges of one person overlap exactly
-- when their times do. Range types work with GiST out of the box, so the
-- result is an ordinary exclusion constraint with no extension at all.
--
-- The meeting link belongs to the trainer and lives on their profile row,
-- which students cannot read. A student gets it only from app.my_bookings,
-- and only for a booking of theirs that is still 'booked'.
--
-- State errors:
--   WZ501 that time is not an open slot       WZ502 too close to the start to book
--   WZ503 the slot was just taken             WZ504 you already have a session then
--   WZ505 too many upcoming sessions          WZ506 too many sessions in 7 days
--   WZ507 too late to cancel or move          WZ508 moved too many times
--   WZ509 the booking is not in a state for this
--   WZ510 the session has not started yet

do $$
begin
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'app' and t.typname = 'booking_status') then
    create type app.booking_status as enum ('booked', 'cancelled', 'completed', 'no_show');
  end if;
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'app' and t.typname = 'availability_exception_kind') then
    create type app.availability_exception_kind as enum ('unavailable', 'extra');
  end if;
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'app' and t.typname = 'person_instant') then
    create type app.person_instant as (person uuid, at timestamptz);
    create type app.person_span as range (subtype = app.person_instant);
  end if;
end
$$;

-- One person's stretch of time, for the exclusion constraints.
create or replace function app.person_span_of(p_person uuid, p_from timestamptz, p_to timestamptz)
returns app.person_span
language sql immutable
as $$
  select app.person_span(
    row(p_person, p_from)::app.person_instant, row(p_person, p_to)::app.person_instant)
$$;

-- ---------------------------------------------------------------------------
-- Trainer profile: what a trainer adds for counselling
-- ---------------------------------------------------------------------------
create table if not exists app.trainer_profiles (
  user_id uuid primary key references app.profiles (id) on delete cascade,
  bio text not null default '' check (char_length(bio) <= 1000),
  meeting_url text,
  accepts_bookings boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint trainer_profiles_meeting_https
    check (meeting_url is null
           or (meeting_url ~* '^https://[^[:space:]]+$' and char_length(meeting_url) <= 500)),
  -- No bookings without somewhere to meet.
  constraint trainer_profiles_link_needed check (not accepts_bookings or meeting_url is not null)
);

drop trigger if exists trainer_profiles_touch on app.trainer_profiles;
create trigger trainer_profiles_touch before update on app.trainer_profiles
  for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Availability
-- ---------------------------------------------------------------------------
-- weekday: 1 = Monday ... 7 = Sunday (ISO). Times are India wall-clock times.
-- The window is cut into slots of slot_minutes from its start; a remainder
-- shorter than a slot is not offered.
create table if not exists app.trainer_availability (
  id uuid primary key default gen_random_uuid(),
  trainer_id uuid not null references app.profiles (id) on delete cascade,
  weekday smallint not null check (weekday between 1 and 7),
  start_time time not null,
  end_time time not null,
  slot_minutes integer not null default 30 check (slot_minutes between 10 and 240),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint trainer_availability_order check (end_time > start_time),
  constraint trainer_availability_fits_a_slot
    check (end_time - start_time >= make_interval(mins => slot_minutes)),
  unique (trainer_id, weekday, start_time)
);

drop trigger if exists trainer_availability_touch on app.trainer_availability;
create trigger trainer_availability_touch before update on app.trainer_availability
  for each row execute function app.touch_updated_at();

-- Exceptions on one India calendar date.
--   unavailable, no times   the whole day is off
--   unavailable, with times that part of the day is off
--   extra                   extra hours that day, cut into slots like a window
create table if not exists app.trainer_availability_exceptions (
  id uuid primary key default gen_random_uuid(),
  trainer_id uuid not null references app.profiles (id) on delete cascade,
  on_date date not null,
  kind app.availability_exception_kind not null,
  start_time time,
  end_time time,
  slot_minutes integer check (slot_minutes is null or slot_minutes between 10 and 240),
  note text check (note is null or char_length(note) <= 200),
  created_at timestamptz not null default now(),
  constraint availability_exceptions_times_together
    check ((start_time is null) = (end_time is null)),
  constraint availability_exceptions_order check (end_time > start_time),
  constraint availability_exceptions_extra_shape
    check (case kind
             when 'extra' then start_time is not null and slot_minutes is not null
                               and end_time - start_time >= make_interval(mins => slot_minutes)
             else slot_minutes is null
           end)
);

create index if not exists availability_exceptions_trainer_idx
  on app.trainer_availability_exceptions (trainer_id, on_date);

-- ---------------------------------------------------------------------------
-- Bookings
-- ---------------------------------------------------------------------------
-- Written only by the functions below. series_id is the first booking of a
-- chain of reschedules: it is the stable id of the calendar event, and
-- reschedule_count is its revision number.
create table if not exists app.bookings (
  id uuid primary key default gen_random_uuid(),
  series_id uuid not null,
  trainer_id uuid not null references app.profiles (id) on delete cascade,
  student_id uuid not null references app.profiles (id) on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status app.booking_status not null default 'booked',
  topic text not null default '' check (char_length(topic) <= 500),
  cancel_reason text check (cancel_reason is null or char_length(cancel_reason) <= 500),
  cancelled_by uuid references app.profiles (id) on delete set null,
  cancelled_by_kind text check (cancelled_by_kind in ('student', 'trainer', 'admin')),
  cancelled_at timestamptz,
  rescheduled_from uuid references app.bookings (id) on delete set null,
  reschedule_count integer not null default 0 check (reschedule_count >= 0),
  outcome_by uuid references app.profiles (id) on delete set null,
  outcome_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint bookings_time_order
    check (ends_at > starts_at and ends_at - starts_at <= interval '4 hours'),
  constraint bookings_not_with_yourself check (trainer_id <> student_id),
  constraint bookings_cancel_stamped check ((status = 'cancelled') = (cancelled_at is not null)),
  constraint bookings_trainer_no_overlap exclude using gist
    (app.person_span_of(trainer_id, starts_at, ends_at) with &&) where (status <> 'cancelled'),
  constraint bookings_student_no_overlap exclude using gist
    (app.person_span_of(student_id, starts_at, ends_at) with &&) where (status <> 'cancelled')
);

-- A booking is moved at most once (its successor is moved next).
create unique index if not exists bookings_rescheduled_from_key
  on app.bookings (rescheduled_from) where rescheduled_from is not null;
-- "My sessions", a trainer's day, the admin list with its filters.
create index if not exists bookings_student_idx on app.bookings (student_id, starts_at desc);
create index if not exists bookings_trainer_idx on app.bookings (trainer_id, starts_at desc);
create index if not exists bookings_page_idx on app.bookings (starts_at desc, id desc);
create index if not exists bookings_status_idx on app.bookings (status, starts_at desc);

drop trigger if exists bookings_touch on app.bookings;
create trigger bookings_touch before update on app.bookings
  for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Slots
-- ---------------------------------------------------------------------------
-- Internal: every slot the availability describes between two India dates,
-- booked or not, past or not. Only trainers who accept bookings, have a
-- meeting link and are active staff. Where a weekly window and extra hours
-- give the same start, the shorter slot is kept.
create or replace function app.slot_candidates(p_from date, p_to date, p_trainer uuid default null)
returns table (trainer_id uuid, starts_at timestamptz, ends_at timestamptz)
language plpgsql stable set search_path = ''
as $$
#variable_conflict use_column
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  return query
  with trainers as (
    select tp.user_id
    from app.trainer_profiles tp
    join app.profiles p on p.id = tp.user_id
    where tp.accepts_bookings and tp.meeting_url is not null
      and p.status = 'active' and p.role in ('trainer', 'admin')
      and (p_trainer is null or tp.user_id = p_trainer)
  ),
  days as (
    select g::date as day
    from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') g
  ),
  windows as (
    select a.trainer_id, d.day, a.start_time, a.end_time, a.slot_minutes
    from days d
    join app.trainer_availability a on a.weekday = extract(isodow from d.day)::integer
    join trainers t on t.user_id = a.trainer_id
    union all
    select e.trainer_id, e.on_date, e.start_time, e.end_time, e.slot_minutes
    from app.trainer_availability_exceptions e
    join trainers t on t.user_id = e.trainer_id
    where e.kind = 'extra' and e.on_date between p_from and p_to
  ),
  slots as (
    select w.trainer_id, w.day, w.slot_minutes,
           w.day + w.start_time + make_interval(mins => n * w.slot_minutes) as local_start
    from windows w
    cross join lateral generate_series(
      0, (extract(epoch from (w.end_time - w.start_time))::integer / 60) / w.slot_minutes - 1
    ) as n
  )
  select distinct on (s.trainer_id, s.local_start)
         s.trainer_id,
         s.local_start at time zone 'Asia/Kolkata',
         (s.local_start + make_interval(mins => s.slot_minutes)) at time zone 'Asia/Kolkata'
  from slots s
  where not exists (
    select 1
    from app.trainer_availability_exceptions x
    where x.trainer_id = s.trainer_id and x.on_date = s.day and x.kind = 'unavailable'
      and (x.start_time is null
           or (s.local_start < s.day + x.end_time
               and s.local_start + make_interval(mins => s.slot_minutes) > s.day + x.start_time))
  )
  order by s.trainer_id, s.local_start, s.slot_minutes;
end
$$;

-- The slots a student can book between two India dates (inclusive, at most
-- 31 days): described by availability, not taken, not clashing with a session
-- the caller already has, far enough ahead (minimum notice) and not beyond
-- the booking horizon. Times are UTC instants. The meeting link is not here.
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
        and (b.trainer_id = c.trainer_id or b.student_id = v_user)
        and b.starts_at < c.ends_at and b.ends_at > c.starts_at
    )
  order by c.starts_at, p.full_name, c.trainer_id;
end
$$;

-- The trainers a student can book with. No link, no contact details.
--   42501  counselling is not open to the caller
create or replace function app.booking_trainers()
returns table (trainer_id uuid, trainer_name text, bio text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if app.current_user_id() is null or not app.is_active()
     or not app.feature_allowed('counselling') then
    raise exception 'counselling is not available to this account' using errcode = '42501';
  end if;
  return query
  select tp.user_id, p.full_name, tp.bio
  from app.trainer_profiles tp
  join app.profiles p on p.id = tp.user_id
  where tp.accepts_bookings and tp.meeting_url is not null
    and p.status = 'active' and p.role in ('trainer', 'admin')
  order by p.full_name, tp.user_id;
end
$$;

-- ---------------------------------------------------------------------------
-- Mail
-- ---------------------------------------------------------------------------
-- Internal: queues one mail to the student and one to the trainer about a
-- booking. Instants are written as UTC text (2026-12-28T04:30:00Z). ics_uid
-- and sequence let the calendar file update or cancel the same event after a
-- reschedule. The meeting link is included only while the session stands.
create or replace function app.queue_booking_emails(
  p_booking app.bookings, p_kind text, p_previous_starts_at timestamptz default null
) returns void
language plpgsql set search_path = ''
as $$
declare
  v_fmt constant text := 'YYYY-MM-DD"T"HH24:MI:SS"Z"';
  v_payload jsonb;
  v_link text;
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  if p_booking.status = 'booked' then
    select tp.meeting_url into v_link
    from app.trainer_profiles tp where tp.user_id = p_booking.trainer_id;
  end if;
  v_payload := jsonb_build_object(
    'booking_id', p_booking.id,
    'ics_uid', 'booking-' || p_booking.series_id::text || '@wingzhub',
    'sequence', p_booking.reschedule_count + case when p_booking.status = 'cancelled' then 1 else 0 end,
    'trainer_name', (select p.full_name from app.profiles p where p.id = p_booking.trainer_id),
    'student_name', (select p.full_name from app.profiles p where p.id = p_booking.student_id),
    'starts_at', to_char(p_booking.starts_at at time zone 'UTC', v_fmt),
    'ends_at', to_char(p_booking.ends_at at time zone 'UTC', v_fmt),
    'previous_starts_at', to_char(p_previous_starts_at at time zone 'UTC', v_fmt),
    'topic', p_booking.topic,
    'meeting_url', v_link,
    'cancel_reason', p_booking.cancel_reason,
    'cancelled_by', p_booking.cancelled_by_kind
  );
  perform app.queue_email(p_booking.student_id, p_kind,
                          v_payload || jsonb_build_object('audience', 'student'));
  perform app.queue_email(p_booking.trainer_id, p_kind,
                          v_payload || jsonb_build_object('audience', 'trainer'));
end
$$;

-- ---------------------------------------------------------------------------
-- Booking
-- ---------------------------------------------------------------------------
-- Internal: checks the slot and the student's limits and inserts the booking.
-- The caller holds the student's booking lock, so the counts are exact.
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

  -- The constraint would refuse this too; asking first gives the student the
  -- right message when both they and the trainer are busy at that time.
  if exists (
    select 1 from app.bookings b
    where b.student_id = p_student and b.status <> 'cancelled'
      and b.starts_at < v_ends_at and b.ends_at > p_starts_at
  ) then
    raise exception 'you already have a session at that time' using errcode = 'WZ504';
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
  -- A deadlock can only come from two students moving into each other's
  -- slots at the same moment; for the one who loses it is the same news.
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

-- One student's bookings change one at a time, so two requests cannot both
-- pass a limit.
create or replace function app.lock_student_bookings(p_student uuid) returns void
language plpgsql set search_path = ''
as $$
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('app.bookings:' || p_student::text, 0));
end
$$;

-- Books a slot for the caller. p_starts_at must be the exact start of a slot
-- from app.open_slots. Queues the confirmation mails. Returns the booking id.
--   42501  counselling is not open to the caller (blocked, not enrolled, coming soon)
--   22023  missing argument, topic over 500 characters, or booking yourself
--   WZ501  not an open slot (no such slot, trainer not taking bookings, beyond the horizon)
--   WZ502  inside the minimum notice      WZ503  the slot was just taken
--   WZ504  the caller has a session that overlaps
--   WZ505  too many upcoming sessions     WZ506  too many sessions in 7 days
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

  perform app.lock_student_bookings(v_user);
  v_row := app.place_booking(v_user, p_trainer, p_starts_at, btrim(coalesce(p_topic, '')));
  perform app.queue_booking_emails(v_row, 'booking_confirmed');
  return v_row.id;
end
$$;

-- The caller cancels their own booking. Queues the mails.
--   42501  not signed in or blocked       22023  reason over 500 characters
--   P0002  not the caller's booking       WZ509  it is not 'booked' any more
--   WZ507  inside the cancellation cutoff
create or replace function app.cancel_booking(p_booking_id uuid, p_reason text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_row app.bookings%rowtype;
begin
  if v_user is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if char_length(coalesce(p_reason, '')) > 500 then
    raise exception 'the reason must be 500 characters or fewer' using errcode = '22023';
  end if;
  select b.* into v_row from app.bookings b where b.id = p_booking_id for update;
  if not found or v_row.student_id <> v_user then
    raise exception 'booking not found' using errcode = 'P0002';
  end if;
  if v_row.status <> 'booked' then
    raise exception 'the booking is %', v_row.status using errcode = 'WZ509';
  end if;
  if now() > v_row.starts_at
             - make_interval(mins => app.setting_int('counselling_cancel_cutoff_minutes')) then
    raise exception 'it is too late to cancel this session' using errcode = 'WZ507';
  end if;

  update app.bookings b
  set status = 'cancelled', cancel_reason = nullif(btrim(coalesce(p_reason, '')), ''),
      cancelled_by = v_user, cancelled_by_kind = 'student', cancelled_at = now()
  where b.id = p_booking_id
  returning * into v_row;
  perform app.queue_booking_emails(v_row, 'booking_cancelled');
end
$$;

-- The trainer of a booking, or an admin, cancels it. No cutoff; a reason is
-- required because the student is told. Queues the mails.
--   42501  not staff                      22023  reason missing or over 500 characters
--   P0002  no such booking, or a trainer asking about somebody else's
--   WZ509  it is not 'booked' any more
create or replace function app.staff_cancel_booking(p_booking_id uuid, p_reason text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_row app.bookings%rowtype;
begin
  if not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) not between 1 and 500 then
    raise exception 'a reason of 1 to 500 characters is required' using errcode = '22023';
  end if;
  select b.* into v_row from app.bookings b where b.id = p_booking_id for update;
  if not found or not (app.is_admin() or v_row.trainer_id = v_user) then
    raise exception 'booking not found' using errcode = 'P0002';
  end if;
  if v_row.status <> 'booked' then
    raise exception 'the booking is %', v_row.status using errcode = 'WZ509';
  end if;

  update app.bookings b
  set status = 'cancelled', cancel_reason = btrim(p_reason), cancelled_by = v_user,
      cancelled_by_kind = case when v_row.trainer_id = v_user then 'trainer' else 'admin' end,
      cancelled_at = now()
  where b.id = p_booking_id
  returning * into v_row;
  perform app.queue_booking_emails(v_row, 'booking_cancelled');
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
--   WZ501, WZ502, WZ503, WZ504, WZ506     as for app.book_slot, about the new slot
create or replace function app.reschedule_booking(p_booking_id uuid, p_new_starts_at timestamptz)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_old app.bookings%rowtype;
  v_new app.bookings%rowtype;
begin
  if v_user is null or not app.is_active() or not app.feature_allowed('counselling') then
    raise exception 'counselling is not available to this account' using errcode = '42501';
  end if;
  if p_new_starts_at is null then
    raise exception 'the new start time is required' using errcode = '22023';
  end if;

  perform app.lock_student_bookings(v_user);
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

-- The trainer of a booking, or an admin, records how it went. May be
-- corrected between 'completed' and 'no_show'.
--   42501  not staff                      22023  status not 'completed' or 'no_show'
--   P0002  no such booking, or a trainer asking about somebody else's
--   WZ509  the booking is cancelled       WZ510  the session has not started yet
create or replace function app.set_booking_outcome(p_booking_id uuid, p_status app.booking_status)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_row app.bookings%rowtype;
begin
  if not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('completed', 'no_show') then
    raise exception 'the outcome is completed or no_show' using errcode = '22023';
  end if;
  select b.* into v_row from app.bookings b where b.id = p_booking_id for update;
  if not found or not (app.is_admin() or v_row.trainer_id = v_user) then
    raise exception 'booking not found' using errcode = 'P0002';
  end if;
  if v_row.status = 'cancelled' then
    raise exception 'the booking is cancelled' using errcode = 'WZ509';
  end if;
  if now() < v_row.starts_at then
    raise exception 'the session has not started yet' using errcode = 'WZ510';
  end if;
  update app.bookings b
  set status = p_status, outcome_by = v_user, outcome_at = now()
  where b.id = p_booking_id;
end
$$;

-- ---------------------------------------------------------------------------
-- Reading bookings
-- ---------------------------------------------------------------------------
create or replace function app.assert_page(p_limit integer, p_offset integer) returns void
language plpgsql set search_path = ''
as $$
begin
  if p_limit is null or p_limit not between 1 and 100
     or p_offset is null or p_offset not between 0 and 100000 then
    raise exception 'limit must be 1 to 100 and offset 0 to 100000' using errcode = '22023';
  end if;
end
$$;

-- The caller's own bookings, latest start first; one booking when p_booking_id
-- is given. meeting_url is filled only while the booking is 'booked' and the
-- session ended less than an hour ago. can_change says whether the student
-- may still cancel or move it.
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
begin
  if v_user is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  perform app.assert_page(p_limit, p_offset);
  v_cutoff := make_interval(mins => app.setting_int('counselling_cancel_cutoff_minutes'));

  return query
  select b.id, b.trainer_id, p.full_name, b.starts_at, b.ends_at, b.status, b.topic,
         case when b.status = 'booked' and b.ends_at > now() - interval '1 hour'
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

-- What the booking screen needs to explain the rules, in one row.
--   42501  not signed in or blocked
create or replace function app.my_booking_limits()
returns table (
  upcoming integer, max_upcoming integer, max_per_week integer, min_notice_minutes integer,
  cancel_cutoff_minutes integer, max_reschedules integer, horizon_days integer
)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
begin
  if v_user is null or not app.is_active() then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  return query
  select (select count(*)::integer from app.bookings b
          where b.student_id = v_user and b.status = 'booked' and b.ends_at > now()),
         app.setting_int('counselling_max_upcoming'),
         app.setting_int('counselling_max_per_week'),
         app.setting_int('counselling_min_notice_minutes'),
         app.setting_int('counselling_cancel_cutoff_minutes'),
         app.setting_int('counselling_max_reschedules'),
         app.setting_int('counselling_horizon_days');
end
$$;

-- Bookings made with the calling trainer, latest start first, with the
-- student's name. No email and no phone: as elsewhere, trainers do not get
-- contact details. total_count is the number of rows the filters match.
--   42501  not staff                      22023  bad page
create or replace function app.trainer_bookings(
  p_from timestamptz default null, p_to timestamptz default null,
  p_status app.booking_status default null,
  p_limit integer default 50, p_offset integer default 0
)
returns table (
  id uuid, student_id uuid, student_name text, starts_at timestamptz, ends_at timestamptz,
  status app.booking_status, topic text, cancel_reason text, cancelled_by text,
  reschedule_count integer, created_at timestamptz, total_count bigint
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_user uuid := app.current_user_id();
begin
  if not app.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  perform app.assert_page(p_limit, p_offset);
  return query
  select b.id, b.student_id, s.full_name, b.starts_at, b.ends_at, b.status, b.topic,
         b.cancel_reason, b.cancelled_by_kind, b.reschedule_count, b.created_at,
         count(*) over ()
  from app.bookings b
  join app.profiles s on s.id = b.student_id
  where b.trainer_id = v_user
    and (p_from is null or b.starts_at >= p_from)
    and (p_to is null or b.starts_at < p_to)
    and (p_status is null or b.status = p_status)
  order by b.starts_at desc, b.id desc
  limit p_limit offset p_offset;
end
$$;

-- Every booking, for admins, latest start first, with filters. p_from is
-- inclusive and p_to exclusive, on the start time.
--   42501  not an admin                   22023  bad page
create or replace function app.admin_bookings(
  p_trainer uuid default null, p_student uuid default null,
  p_status app.booking_status default null,
  p_from timestamptz default null, p_to timestamptz default null,
  p_limit integer default 50, p_offset integer default 0
)
returns table (
  id uuid, trainer_id uuid, trainer_name text, student_id uuid, student_name text,
  student_email text, student_phone text, starts_at timestamptz, ends_at timestamptz,
  status app.booking_status, topic text, cancel_reason text, cancelled_by text,
  cancelled_at timestamptz, rescheduled_from uuid, reschedule_count integer,
  created_at timestamptz, total_count bigint
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  perform app.assert_page(p_limit, p_offset);
  return query
  select b.id, b.trainer_id, t.full_name, b.student_id, s.full_name, s.email, s.phone,
         b.starts_at, b.ends_at, b.status, b.topic, b.cancel_reason, b.cancelled_by_kind,
         b.cancelled_at, b.rescheduled_from, b.reschedule_count, b.created_at,
         count(*) over ()
  from app.bookings b
  join app.profiles t on t.id = b.trainer_id
  join app.profiles s on s.id = b.student_id
  where (p_trainer is null or b.trainer_id = p_trainer)
    and (p_student is null or b.student_id = p_student)
    and (p_status is null or b.status = p_status)
    and (p_from is null or b.starts_at >= p_from)
    and (p_to is null or b.starts_at < p_to)
  order by b.starts_at desc, b.id desc
  limit p_limit offset p_offset;
end
$$;

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to wingz_api;
