-- Courses, modules, lessons, lesson assets, progress, enrollments, payments.

create type app.asset_kind as enum ('video', 'audio', 'pdf', 'file', 'link');
create type app.enrollment_status as enum ('active', 'paused', 'cancelled');
create type app.payment_mode as enum ('cash', 'upi', 'bank_transfer', 'card', 'other');
create type app.progress_status as enum ('started', 'completed');

-- ---------------------------------------------------------------------------
-- Catalog
-- ---------------------------------------------------------------------------
create table app.courses (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title text not null check (char_length(title) between 1 and 120),
  description text not null default '' check (char_length(description) <= 2000),
  icon text check (icon is null or char_length(icon) <= 16),
  sort_order integer not null default 0,
  is_published boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger courses_touch before update on app.courses
  for each row execute function app.touch_updated_at();

-- A module is what the old app called a "topic" (Tenses, GD Topics, ...).
create table app.course_modules (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references app.courses (id) on delete cascade,
  slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title text not null check (char_length(title) between 1 and 120),
  description text not null default '' check (char_length(description) <= 2000),
  icon text check (icon is null or char_length(icon) <= 16),
  sort_order integer not null default 0,
  is_published boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (course_id, slug)
);

create index course_modules_course_idx on app.course_modules (course_id, sort_order);

create trigger course_modules_touch before update on app.course_modules
  for each row execute function app.touch_updated_at();

-- Lesson text is stored as plain text with light markup and is never rendered
-- as raw HTML.
create table app.lessons (
  id uuid primary key default gen_random_uuid(),
  module_id uuid not null references app.course_modules (id) on delete cascade,
  level app.level not null default 'basic',
  title text not null check (char_length(title) between 1 and 200),
  summary text not null default '' check (char_length(summary) <= 1000),
  body text not null default '' check (char_length(body) <= 100000),
  duration_seconds integer check (duration_seconds is null or duration_seconds >= 0),
  sort_order integer not null default 0,
  is_published boolean not null default false,
  created_by uuid references app.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index lessons_module_idx on app.lessons (module_id, level, sort_order);

create trigger lessons_touch before update on app.lessons
  for each row execute function app.touch_updated_at();

-- Files live in Cloudflare R2. storage_key is a random object name; the
-- student never sees it, only short-lived signed URLs.
create table app.lesson_assets (
  id uuid primary key default gen_random_uuid(),
  lesson_id uuid not null references app.lessons (id) on delete cascade,
  kind app.asset_kind not null,
  title text not null check (char_length(title) between 1 and 200),
  storage_key text unique check (storage_key is null or char_length(storage_key) <= 300),
  original_name text check (original_name is null or char_length(original_name) <= 255),
  content_type text check (content_type is null or char_length(content_type) <= 100),
  size_bytes bigint check (size_bytes is null or size_bytes >= 0),
  duration_seconds integer check (duration_seconds is null or duration_seconds >= 0),
  external_url text check (external_url is null or external_url ~* '^https://'),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  check ((kind = 'link') = (external_url is not null)),
  check ((kind = 'link') = (storage_key is null))
);

create index lesson_assets_lesson_idx on app.lesson_assets (lesson_id, sort_order);

create table app.lesson_progress (
  user_id uuid not null references app.profiles (id) on delete cascade,
  lesson_id uuid not null references app.lessons (id) on delete cascade,
  status app.progress_status not null default 'started',
  last_position_seconds integer not null default 0 check (last_position_seconds >= 0),
  completed_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (user_id, lesson_id)
);

create trigger lesson_progress_touch before update on app.lesson_progress
  for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Enrollments and payments
-- ---------------------------------------------------------------------------
create table app.enrollments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app.profiles (id) on delete cascade,
  course_id uuid not null references app.courses (id) on delete restrict,
  status app.enrollment_status not null default 'active',
  fee_amount numeric(12, 2) not null default 0 check (fee_amount >= 0),
  starts_on date not null default app.today(),
  access_until date,
  next_due_on date,
  created_by uuid references app.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, course_id),
  unique (id, user_id),
  check (access_until is null or access_until >= starts_on)
);

create index enrollments_course_idx on app.enrollments (course_id);

create trigger enrollments_touch before update on app.enrollments
  for each row execute function app.touch_updated_at();

create table app.payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app.profiles (id) on delete restrict,
  enrollment_id uuid,
  amount numeric(12, 2) not null check (amount > 0),
  mode app.payment_mode not null,
  paid_on date not null default app.today(),
  reference text check (reference is null or char_length(reference) <= 120),
  note text check (note is null or char_length(note) <= 500),
  recorded_by uuid references app.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  -- A payment linked to an enrollment must belong to the same student.
  foreign key (enrollment_id, user_id) references app.enrollments (id, user_id) on delete restrict
);

create index payments_user_idx on app.payments (user_id, paid_on desc);
create index payments_enrollment_idx on app.payments (enrollment_id);

-- Fee totals are always derived, never stored (the old app kept a
-- students.total_fee column that went stale).
create view app.enrollment_fee_summary with (security_invoker = true) as
select
  e.id as enrollment_id,
  e.user_id,
  e.course_id,
  e.fee_amount,
  coalesce(sum(p.amount), 0)::numeric(12, 2) as paid_amount,
  greatest(e.fee_amount - coalesce(sum(p.amount), 0), 0)::numeric(12, 2) as due_amount
from app.enrollments e
left join app.payments p on p.enrollment_id = e.id
group by e.id;

create view app.student_fee_summary with (security_invoker = true) as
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
  select sum(p.amount) as total_paid from app.payments p where p.user_id = pr.id
) pay on true;

-- ---------------------------------------------------------------------------
-- Course access
-- ---------------------------------------------------------------------------
-- True for staff, and for an active student whose enrollment in the course is
-- active and inside its date range.
create function app.has_course_access(p_course_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select app.is_staff() or (
    app.is_active() and exists (
      select 1
      from app.enrollments e
      where e.user_id = app.current_user_id()
        and e.course_id = p_course_id
        and e.status = 'active'
        and e.starts_on <= app.today()
        and (e.access_until is null or e.access_until >= app.today())
    )
  )
$$;

create function app.has_any_enrollment() returns boolean
language sql stable security definer set search_path = ''
as $$
  select app.is_active() and exists (
    select 1
    from app.enrollments e
    where e.user_id = app.current_user_id()
      and e.status = 'active'
      and e.starts_on <= app.today()
      and (e.access_until is null or e.access_until >= app.today())
  )
$$;

create function app.lesson_course_id(p_lesson_id uuid) returns uuid
language sql stable security definer set search_path = ''
as $$
  select m.course_id
  from app.lessons l
  join app.course_modules m on m.id = l.module_id
  where l.id = p_lesson_id
$$;
