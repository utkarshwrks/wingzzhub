-- Phase 2, fees and payments.
--
-- A payment is a financial record. Once written it is never edited and never
-- deleted: a mistake is corrected by voiding it, which keeps the row together
-- with who voided it, when and why. Voided payments drop out of every total.
-- Totals are still derived on read, never stored.
--
-- State error:  WZ301 the payment is already voided

alter table app.payments add column if not exists voided_at timestamptz;
alter table app.payments add column if not exists voided_by uuid
  references app.profiles (id) on delete set null;
alter table app.payments add column if not exists void_reason text
  check (void_reason is null or char_length(void_reason) between 1 and 500);

create index if not exists payments_paid_on_idx on app.payments (paid_on desc, id);

-- Admins record payments in their own name. There is no update or delete
-- policy any more, so those statements match no rows for anybody; voiding
-- goes through app.void_payment.
drop policy if exists payments_write on app.payments;
drop policy if exists payments_insert on app.payments;
create policy payments_insert on app.payments for insert to wingz_api
  with check (
    app.is_admin()
    and recorded_by = app.current_user_id()
    and voided_at is null and voided_by is null and void_reason is null
  );

-- Students see their own payments, without the voided ones.
drop policy if exists payments_select on app.payments;
create policy payments_select on app.payments for select to wingz_api
  using (
    app.is_admin()
    or (user_id = app.current_user_id() and app.is_active() and voided_at is null)
  );

-- Same columns as before; voided payments no longer count.
create or replace view app.enrollment_fee_summary with (security_invoker = true) as
select
  e.id as enrollment_id,
  e.user_id,
  e.course_id,
  e.fee_amount,
  coalesce(sum(p.amount), 0)::numeric(12, 2) as paid_amount,
  greatest(e.fee_amount - coalesce(sum(p.amount), 0), 0)::numeric(12, 2) as due_amount
from app.enrollments e
left join app.payments p on p.enrollment_id = e.id and p.voided_at is null
group by e.id;

create or replace view app.student_fee_summary with (security_invoker = true) as
select
  pr.id as user_id,
  coalesce(f.total_fee, 0)::numeric(12, 2) as total_fee,
  coalesce(pay.total_paid, 0)::numeric(12, 2) as total_paid,
  greatest(coalesce(f.total_fee, 0) - coalesce(pay.total_paid, 0), 0)::numeric(12, 2) as total_due
from app.profiles pr
left join lateral (
  select sum(e.fee_amount) as total_fee
  from app.enrollments e
  where e.user_id = pr.id and e.status <> 'cancelled'
) f on true
left join lateral (
  select sum(p.amount) as total_paid
  from app.payments p
  where p.user_id = pr.id and p.voided_at is null
) pay on true;

-- Voids a payment. Admin only; a reason is required.
--   22023  no reason        P0002  no such payment        WZ301  already voided
create or replace function app.void_payment(p_payment_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_reason text := left(btrim(coalesce(p_reason, '')), 500);
  v_voided timestamptz;
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  if v_reason = '' then
    raise exception 'a reason is required' using errcode = '22023';
  end if;
  select p.voided_at into v_voided from app.payments p where p.id = p_payment_id for update;
  if not found then
    raise exception 'payment not found' using errcode = 'P0002';
  end if;
  if v_voided is not null then
    raise exception 'the payment is already voided' using errcode = 'WZ301';
  end if;
  update app.payments p
  set voided_at = now(), voided_by = app.current_user_id(), void_reason = v_reason
  where p.id = p_payment_id;
end
$$;

-- ---------------------------------------------------------------------------
-- Reports (admin only)
-- ---------------------------------------------------------------------------
-- Per course: enrolments that are not cancelled, their fees, what has been
-- paid against enrolments of the course, and what is still due. Payments
-- recorded without an enrolment belong to no course and are not in this
-- report; app.student_fee_summary has the overall totals.
create or replace function app.course_fee_report()
returns table (
  course_id uuid, course_title text, enrollments integer,
  fee_total numeric(12, 2), paid_total numeric(12, 2), due_total numeric(12, 2)
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  return query
  select c.id, c.title,
         (count(*) filter (where s.status <> 'cancelled'))::integer,
         coalesce(sum(s.fee_amount) filter (where s.status <> 'cancelled'), 0)::numeric(12, 2),
         coalesce(sum(s.paid), 0)::numeric(12, 2),
         coalesce(sum(greatest(s.fee_amount - s.paid, 0)) filter (where s.status <> 'cancelled'), 0)::numeric(12, 2)
  from app.courses c
  left join lateral (
    select e.status, e.fee_amount,
           coalesce((select sum(p.amount) from app.payments p
                     where p.enrollment_id = e.id and p.voided_at is null), 0) as paid
    from app.enrollments e
    where e.course_id = c.id
  ) s on true
  group by c.id, c.title, c.sort_order
  order by c.sort_order, c.title;
end
$$;

-- Active students whose access to a course ends within p_days days (0 to 365,
-- counting today), soonest first.
create or replace function app.access_expiring(p_days integer default 7)
returns table (
  enrollment_id uuid, user_id uuid, full_name text, email text, phone text,
  course_id uuid, course_title text, access_until date, days_left integer
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_days integer := least(greatest(coalesce(p_days, 7), 0), 365);
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  return query
  select e.id, p.id, p.full_name, p.email, p.phone, c.id, c.title, e.access_until,
         (e.access_until - app.today())::integer
  from app.enrollments e
  join app.profiles p on p.id = e.user_id
  join app.courses c on c.id = e.course_id
  where e.status = 'active'
    and p.status = 'active'
    and e.access_until between app.today() and app.today() + v_days
  order by e.access_until, p.full_name, e.id;
end
$$;

-- The students who owe the most (p_limit 1 to 100), largest first.
-- next_due_on is the earliest due date among their active enrolments.
create or replace function app.top_pending_dues(p_limit integer default 5)
returns table (
  user_id uuid, full_name text, email text, phone text,
  total_fee numeric(12, 2), total_paid numeric(12, 2), total_due numeric(12, 2),
  next_due_on date
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_limit integer := least(greatest(coalesce(p_limit, 5), 1), 100);
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  return query
  select p.id, p.full_name, p.email, p.phone, f.total_fee, f.total_paid, f.total_due,
         (select min(e.next_due_on) from app.enrollments e
          where e.user_id = p.id and e.status = 'active')
  from app.student_fee_summary f
  join app.profiles p on p.id = f.user_id
  where f.total_due > 0
  order by f.total_due desc, p.full_name, p.id
  limit v_limit;
end
$$;

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to wingz_api;
