-- Referral codes.
--
-- An admin creates a code that gives a discount: a percentage of a course fee
-- or a fixed number of rupees. A person may type one code when they sign up.
--
--   * The code is CLAIMED the first time the person signs in, which is after
--     their email is confirmed, so sign-ups that are never confirmed cannot
--     use up a code that has a limit. One code per account, for ever, and only
--     while the account is still a general user (not enrolled, not staff).
--   * The claim stores the code's discount as it was at that moment. Editing
--     or switching off a code later changes nothing for people who already
--     claimed it.
--   * The discount is APPLIED once, when the academy gives the person a course
--     with a fee: it comes off the largest fee, and the claim records the fee
--     before the discount, the amount taken off, who enrolled them and when.
--     Fee totals stay derived from enrollments.fee_amount, as everywhere else.
--
-- Codes are admin only. A claim is read by admins and by its own account, and
-- is written only by the functions below.

do $$
begin
  create type app.discount_type as enum ('percent', 'amount');
exception
  when duplicate_object then null;
end
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists app.referral_codes (
  id uuid primary key default gen_random_uuid(),
  -- Stored in capitals with no spaces; what a person types is normalised first.
  code text not null check (code ~ '^[A-Z0-9]{4,20}$'),
  note text check (note is null or char_length(note) <= 300),
  discount_type app.discount_type not null,
  discount_value numeric(12, 2) not null check (discount_value > 0),
  -- Empty means any number of people may use it.
  max_redemptions integer check (max_redemptions is null or max_redemptions >= 1),
  -- Both dates are inclusive, in Indian time. Empty means no limit on that side.
  starts_on date,
  expires_on date,
  is_active boolean not null default true,
  created_by uuid references app.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (discount_type <> 'percent' or discount_value <= 100),
  check (starts_on is null or expires_on is null or expires_on >= starts_on)
);

create unique index if not exists referral_codes_code_key on app.referral_codes (code);
create index if not exists referral_codes_created_idx on app.referral_codes (created_at desc, id);

drop trigger if exists referral_codes_touch on app.referral_codes;
create trigger referral_codes_touch before update on app.referral_codes
  for each row execute function app.touch_updated_at();

create table if not exists app.referral_redemptions (
  id uuid primary key default gen_random_uuid(),
  code_id uuid not null references app.referral_codes (id) on delete restrict,
  user_id uuid not null references app.profiles (id) on delete cascade,
  -- The code and its discount as they were when it was claimed.
  code text not null,
  discount_type app.discount_type not null,
  discount_value numeric(12, 2) not null check (discount_value > 0),
  redeemed_at timestamptz not null default now(),
  -- Filled in when the discount is taken off a course fee.
  enrollment_id uuid references app.enrollments (id) on delete set null,
  list_fee numeric(12, 2) check (list_fee is null or list_fee >= 0),
  discount_amount numeric(12, 2) check (discount_amount is null or discount_amount >= 0),
  applied_at timestamptz,
  applied_by uuid references app.profiles (id) on delete set null,
  -- One code per account.
  unique (user_id),
  check ((applied_at is null) = (discount_amount is null)),
  check ((applied_at is null) = (list_fee is null))
);

create index if not exists referral_redemptions_code_idx
  on app.referral_redemptions (code_id, redeemed_at desc, id);
create index if not exists referral_redemptions_enrollment_idx
  on app.referral_redemptions (enrollment_id) where enrollment_id is not null;

-- ---------------------------------------------------------------------------
-- Reading a code
-- ---------------------------------------------------------------------------
-- What a person typed, as it is stored: capitals, no spaces or hyphens.
create or replace function app.normalize_referral_code(p_code text) returns text
language sql immutable set search_path = ''
as $$
  select upper(regexp_replace(coalesce(p_code, ''), '[\s-]', '', 'g'))
$$;

-- Whether a code can be claimed today, in one word. The one place this is
-- decided: the admin list, the sign-up check and the claim all ask here.
--   inactive   switched off by an admin
--   scheduled  its first day has not come yet
--   expired    its last day has passed
--   used_up    it has been claimed as many times as it allows
--   active     it can be claimed
create or replace function app.referral_code_status(p_code_id uuid) returns text
language sql stable set search_path = ''
as $$
  select case
    when not c.is_active then 'inactive'
    when c.starts_on is not null and c.starts_on > app.today() then 'scheduled'
    when c.expires_on is not null and c.expires_on < app.today() then 'expired'
    when c.max_redemptions is not null and (
      select count(*) from app.referral_redemptions r where r.code_id = c.id
    ) >= c.max_redemptions then 'used_up'
    else 'active'
  end
  from app.referral_codes c
  where c.id = p_code_id
$$;

-- For the sign-up form, before there is an account: is this code usable, and
-- what does it give? Always one row. It says nothing about why a code is not
-- usable, and nothing about who created it or how often it was used.
create or replace function app.check_referral_code(p_code text)
returns table (valid boolean, discount_type app.discount_type, discount_value numeric)
language sql stable security definer set search_path = ''
as $$
  select found.id is not null, found.discount_type, found.discount_value
  from (select 1) one
  left join lateral (
    select c.id, c.discount_type, c.discount_value
    from app.referral_codes c
    where c.code = app.normalize_referral_code(p_code)
      and app.referral_code_status(c.id) = 'active'
  ) found on true
$$;

-- ---------------------------------------------------------------------------
-- Claiming a code
-- ---------------------------------------------------------------------------
-- The signed-in caller claims a code for their own account. Returns:
--   claimed       the code is now theirs
--   already       this account has claimed a code before (this one or another)
--   not_eligible  the account is not a general user: enrolled, staff or blocked
--   invalid       no such code, or it cannot be claimed today
-- Two people claiming the last use of a code at the same moment are served one
-- at a time (the code row is locked), so a limit is never exceeded.
create or replace function app.claim_referral_code(p_code text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_role app.user_role;
  v_code app.referral_codes;
begin
  if v_user is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  select p.role into v_role
  from app.profiles p
  where p.id = v_user and p.status = 'active'
  for update;
  if v_role is distinct from 'user' then
    return 'not_eligible';
  end if;
  if exists (select 1 from app.referral_redemptions r where r.user_id = v_user) then
    return 'already';
  end if;
  select c.* into v_code
  from app.referral_codes c
  where c.code = app.normalize_referral_code(p_code)
  for update;
  if not found or app.referral_code_status(v_code.id) <> 'active' then
    return 'invalid';
  end if;
  insert into app.referral_redemptions (code_id, user_id, code, discount_type, discount_value)
  values (v_code.id, v_user, v_code.code, v_code.discount_type, v_code.discount_value);
  return 'claimed';
end
$$;

-- ---------------------------------------------------------------------------
-- Taking the discount off a fee
-- ---------------------------------------------------------------------------
-- Admin only. Called after a person's courses were added or their fees were
-- changed. If the person has a claimed code whose discount was not used yet
-- and now has a course with a fee, the discount comes off the largest fee and
-- the claim is marked as used. Returns the rupees taken off, or null when
-- there was nothing to do. A fixed discount never takes a fee below zero.
create or replace function app.apply_referral_discount(p_user_id uuid) returns numeric
language plpgsql security definer set search_path = ''
as $$
declare
  v_claim app.referral_redemptions;
  v_enrollment uuid;
  v_fee numeric(12, 2);
  v_discount numeric(12, 2);
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  select r.* into v_claim
  from app.referral_redemptions r
  where r.user_id = p_user_id and r.applied_at is null
  for update;
  if not found then
    return null;
  end if;
  select e.id, e.fee_amount into v_enrollment, v_fee
  from app.enrollments e
  where e.user_id = p_user_id and e.status <> 'cancelled' and e.fee_amount > 0
  order by e.fee_amount desc, e.created_at, e.id
  limit 1
  for update;
  if not found then
    return null;
  end if;
  v_discount := case v_claim.discount_type
    when 'percent' then round(v_fee * v_claim.discount_value / 100, 2)
    else least(v_claim.discount_value, v_fee)
  end;
  update app.enrollments e set fee_amount = v_fee - v_discount where e.id = v_enrollment;
  update app.referral_redemptions r
  set enrollment_id = v_enrollment,
      list_fee = v_fee,
      discount_amount = v_discount,
      applied_at = now(),
      applied_by = app.current_user_id()
  where r.id = v_claim.id;
  return v_discount;
end
$$;

-- One account's claim as JSON, or null when it has none. Runs as the caller,
-- so it answers only for rows the caller may read: their own, or any for an
-- admin. Amounts are text so they are never rounded on the way out.
create or replace function app.referral_of(p_user_id uuid) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'code', r.code,
    'discount_type', r.discount_type,
    'discount_value', r.discount_value::text,
    'redeemed_at', r.redeemed_at,
    'applied', r.applied_at is not null,
    'list_fee', r.list_fee::text,
    'discount_amount', r.discount_amount::text,
    'course_title', (
      select c.title
      from app.enrollments e
      join app.courses c on c.id = e.course_id
      where e.id = r.enrollment_id
    )
  )
  from app.referral_redemptions r
  where r.user_id = p_user_id
$$;

-- ---------------------------------------------------------------------------
-- Row-level security and privileges
-- ---------------------------------------------------------------------------
alter table app.referral_codes enable row level security;
alter table app.referral_redemptions enable row level security;

drop policy if exists referral_codes_admin on app.referral_codes;
create policy referral_codes_admin on app.referral_codes for all to wingz_api
  using ((select app.is_admin())) with check ((select app.is_admin()));

-- Read only: every claim is written by the functions above.
drop policy if exists referral_redemptions_select on app.referral_redemptions;
create policy referral_redemptions_select on app.referral_redemptions for select to wingz_api
  using (
    (select app.is_admin())
    or (user_id = app.current_user_id() and (select app.is_active()))
  );

revoke all on all tables in schema app from public;
revoke all on all functions in schema app from public;

revoke all on app.referral_codes, app.referral_redemptions from wingz_api;
grant select, insert, update, delete on app.referral_codes to wingz_api;
grant select on app.referral_redemptions to wingz_api;

grant execute on all functions in schema app to wingz_api;

-- Supabase's browser-facing roles get nothing in this schema.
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
