-- Moving a session when the limits have been lowered.
--
-- A move releases one session and takes another, so it never adds a session.
-- It was still refused with WZ505 for a student who had more upcoming
-- sessions than a limit an admin had since lowered, and with WZ506 when the
-- week the session was already in was over a lowered weekly limit. Now:
--
--   * the upcoming-sessions limit (WZ505) is not asked about a move;
--   * the weekly limit (WZ506) refuses a move only when the busiest 7 days
--     around the new time would be over the limit and busier than the busiest
--     7 days around the old time were. For a student within the limit that
--     is the rule as before; a student over a lowered limit can move a
--     session within the same days, and still cannot move it into another
--     week that is full.
--
-- Everything else about app.place_booking is as in 20261226000303: the same
-- arguments, the same checks in the same order, the same messages. A new
-- booking (p_previous is null) is treated exactly as before.
-- app.reschedule_booking itself is unchanged: it cancels the old booking and
-- hands it to app.place_booking as p_previous, under the same locks.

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
  v_after bigint;
  v_before bigint;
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

  -- A move gives one upcoming session back and takes one: it is not counted.
  v_max := app.setting_int('counselling_max_upcoming');
  if p_previous.id is null
     and (select count(*) from app.bookings b
          where b.student_id = p_student and b.status = 'booked' and b.ends_at > now()) >= v_max then
    raise exception 'you already have % upcoming sessions', v_max using errcode = 'WZ505';
  end if;

  -- No 7 days may hold more than the limit, wherever the 7 days start.
  v_max := app.setting_int('counselling_max_per_week');
  if p_previous.id is not null then
    -- A move: the busiest 7 days around the new time may be over the limit
    -- only if they are no busier than the busiest 7 days around the old time
    -- were. While a student is within the limit this is the rule a new
    -- booking has; it differs only after the limit was lowered. (The old
    -- booking is already cancelled, so it is added back by hand to count how
    -- things were. A span that starts at a session is enough to find the
    -- busiest one: any other can be slid forward to its first session.)
    with mine as (
      select b.starts_at as t from app.bookings b
      where b.student_id = p_student and b.status <> 'cancelled'
        and b.starts_at > p_starts_at - interval '7 days'
        and b.starts_at < p_starts_at + interval '7 days'
      union all
      select p_starts_at
    )
    select coalesce(max((select count(*) from mine a
                         where a.t >= w.t and a.t < w.t + interval '7 days')), 0)
    into v_after
    from mine w
    where w.t <= p_starts_at;

    with mine as (
      select b.starts_at as t from app.bookings b
      where b.student_id = p_student and b.status <> 'cancelled'
        and b.starts_at > p_previous.starts_at - interval '7 days'
        and b.starts_at < p_previous.starts_at + interval '7 days'
      union all
      select p_previous.starts_at
    )
    select coalesce(max((select count(*) from mine a
                         where a.t >= w.t and a.t < w.t + interval '7 days')), 0)
    into v_before
    from mine w
    where w.t <= p_previous.starts_at;

    if v_after > v_max and v_after > v_before then
      raise exception 'no more than % sessions in 7 days', v_max using errcode = 'WZ506';
    end if;
  elsif exists (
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

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to wingz_api;
