-- Phase 3, groundwork: replace the Phase 1 placeholders, settings, worker key.
--
-- Phase 1 created empty tables for counselling, the question bank and AI
-- sessions "so the schema is designed once". Nothing ever read or wrote them,
-- and the Phase 3 brief needs different shapes (availability instead of
-- hand-made slots, a review status instead of a published flag, turns with
-- speech metrics). They are replaced here, and only while they are still in
-- their Phase 1 shape and empty, so running this file twice never drops a
-- Phase 3 table.

do $$
declare
  v_old constant text[][] := array[
    -- table, a column only the Phase 1 shape has
    ['bookings', 'slot_id'],
    ['counselling_slots', 'capacity'],
    ['question_bank_answers', 'item_id'],
    ['question_bank_items', 'category'],
    ['companies', 'is_published'],
    ['ai_messages', 'role'],
    ['ai_sessions', 'input_tokens']
  ];
  v_rows bigint;
  i integer;
begin
  for i in 1 .. array_length(v_old, 1) loop
    if exists (
      select 1 from information_schema.columns
      where table_schema = 'app' and table_name = v_old[i][1] and column_name = v_old[i][2]
    ) then
      execute format('select count(*) from app.%I', v_old[i][1]) into v_rows;
      if v_rows > 0 then
        raise exception 'app.% holds % rows; Phase 3 replaces this placeholder and expects it empty',
          v_old[i][1], v_rows;
      end if;
      execute format('drop table app.%I cascade', v_old[i][1]);
    end if;
  end loop;
end
$$;

drop function if exists app.slot_trainer_id(uuid);
drop function if exists app.ai_session_owner(uuid);
drop type if exists app.slot_status;
drop type if exists app.question_category;
drop type if exists app.ai_session_kind;
drop type if exists app.ai_session_status;
drop type if exists app.ai_message_role;
-- booking_status is recreated with the Phase 3 values in the counselling file.
do $$
begin
  if exists (
    select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid
    join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'app' and t.typname = 'booking_status' and e.enumlabel = 'attended'
  ) then
    drop type app.booking_status;
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- Settings: the numbers an admin may tune, each with its allowed range
-- ---------------------------------------------------------------------------
-- Every value is a whole number. The range is part of the row, so a value
-- outside it cannot be stored by any path.
create table if not exists app.settings (
  key text primary key check (key ~ '^[a-z][a-z0-9_]{2,60}$'),
  value integer not null,
  min_value integer not null,
  max_value integer not null,
  unit text not null default '' check (char_length(unit) <= 20),
  description text not null check (char_length(description) between 1 and 300),
  updated_by uuid references app.profiles (id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint settings_range check (min_value <= max_value),
  constraint settings_value_in_range check (value between min_value and max_value)
);

insert into app.settings (key, value, min_value, max_value, unit, description) values
  ('counselling_max_upcoming', 2, 1, 20, 'bookings',
   'Counselling sessions a student may have booked and still to come.'),
  ('counselling_max_per_week', 2, 1, 50, 'bookings',
   'Counselling sessions a student may have in any 7 days.'),
  ('counselling_min_notice_minutes', 120, 0, 10080, 'minutes',
   'How long before it starts a slot can still be booked.'),
  ('counselling_cancel_cutoff_minutes', 240, 0, 10080, 'minutes',
   'How long before it starts a student can still cancel or move a session.'),
  ('counselling_max_reschedules', 2, 0, 10, 'times',
   'How many times a student may move one session.'),
  ('counselling_horizon_days', 14, 1, 60, 'days',
   'How far ahead slots are offered.'),
  ('ai_daily_mock_interview', 3, 0, 50, 'sessions',
   'AI mock interviews a student may start per day (India time).'),
  ('ai_daily_extempore', 5, 0, 50, 'sessions',
   'AI extempore sessions a student may start per day (India time).'),
  ('ai_max_turns', 12, 1, 60, 'answers',
   'Answers a student may give in one AI session.')
on conflict (key) do nothing;

-- The value of a setting. An unknown key is an error rather than null, so a
-- typo can never switch a limit off.
create or replace function app.setting_int(p_key text) returns integer
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_value integer;
begin
  select s.value into v_value from app.settings s where s.key = p_key;
  if not found then
    raise exception 'unknown setting %', p_key using errcode = 'P0002';
  end if;
  return v_value;
end
$$;

-- Changes a setting. Admin only. Returns the stored value.
--   P0002  no such setting        22023  outside the setting's range
create or replace function app.set_setting(p_key text, p_value integer) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_row app.settings%rowtype;
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  select s.* into v_row from app.settings s where s.key = p_key for update;
  if not found then
    raise exception 'setting not found' using errcode = 'P0002';
  end if;
  if p_value is null or p_value not between v_row.min_value and v_row.max_value then
    raise exception 'the value must be between % and %', v_row.min_value, v_row.max_value
      using errcode = '22023';
  end if;
  update app.settings s
  set value = p_value, updated_by = app.current_user_id(), updated_at = now()
  where s.key = p_key;
  return p_value;
end
$$;

-- ---------------------------------------------------------------------------
-- Worker key: lets a background job act without a signed-in person
-- ---------------------------------------------------------------------------
-- The email sender runs outside any request, so there is no caller to bind
-- the transaction to. It proves itself with a long random key instead: the
-- API sets it for the transaction (set_config('app.worker_key', ..., true))
-- and the database compares its SHA-256 with the hash stored here. The hash is
-- written once per environment by the migration user, never by the API role,
-- which cannot read or write this table:
--   insert into app.service_keys (name, key_hash)
--   values ('outbox', encode(sha256(convert_to('<the key>', 'UTF8')), 'hex'))
--   on conflict (name) do update set key_hash = excluded.key_hash;
-- With no row the worker path is simply off and only admins can send.
create table if not exists app.service_keys (
  name text primary key check (name ~ '^[a-z][a-z0-9_]{2,40}$'),
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);

create or replace function app.is_worker(p_name text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from app.service_keys k
    where k.name = p_name
      and char_length(coalesce(current_setting('app.worker_key', true), '')) >= 32
      and k.key_hash
          = encode(sha256(convert_to(current_setting('app.worker_key', true), 'UTF8')), 'hex')
  )
$$;

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to wingz_api;
