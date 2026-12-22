-- Quizzes, question bank, companies, submissions, library, bookings, AI sessions.
-- Tables for phases 2 and 3 are created now so the schema is designed once.

create type app.submission_kind as enum ('resume', 'linkedin', 'writing', 'speaking');
create type app.submission_status as enum ('pending', 'in_review', 'reviewed');
create type app.library_kind as enum ('newsletter', 'article', 'youtube', 'novel');
create type app.slot_status as enum ('open', 'cancelled');
create type app.booking_status as enum ('booked', 'cancelled', 'attended', 'no_show');
create type app.question_category as enum ('aptitude', 'verbal', 'technical', 'hr', 'managerial', 'group_discussion');
create type app.ai_session_kind as enum ('interview', 'speaking', 'writing', 'general');
create type app.ai_session_status as enum ('active', 'ended');
create type app.ai_message_role as enum ('user', 'assistant');

-- ---------------------------------------------------------------------------
-- Quizzes
-- ---------------------------------------------------------------------------
create table app.quizzes (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references app.courses (id) on delete cascade,
  level app.level not null default 'basic',
  title text not null check (char_length(title) between 1 and 200),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  duration_minutes integer not null check (duration_minutes between 1 and 180),
  is_published boolean not null default false,
  created_by uuid references app.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at)
);

create index quizzes_course_idx on app.quizzes (course_id, starts_at desc);

create trigger quizzes_touch before update on app.quizzes
  for each row execute function app.touch_updated_at();

create table app.quiz_questions (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references app.quizzes (id) on delete cascade,
  position integer not null check (position >= 1),
  prompt text not null check (char_length(prompt) between 1 and 2000),
  options jsonb not null check (jsonb_typeof(options) = 'array' and jsonb_array_length(options) between 2 and 6),
  created_at timestamptz not null default now(),
  unique (quiz_id, position)
);

-- Answer keys are a separate table that students have no policy on at all, so
-- a query for questions can never leak the correct option.
create table app.quiz_answer_keys (
  question_id uuid primary key references app.quiz_questions (id) on delete cascade,
  correct_index smallint not null check (correct_index between 0 and 5),
  explanation text check (explanation is null or char_length(explanation) <= 2000)
);

create table app.quiz_attempts (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references app.quizzes (id) on delete cascade,
  user_id uuid not null references app.profiles (id) on delete cascade,
  started_at timestamptz not null default now(),
  submitted_at timestamptz,
  score integer check (score is null or score >= 0),
  total integer check (total is null or total >= 0),
  time_seconds integer check (time_seconds is null or time_seconds >= 0),
  unique (quiz_id, user_id)
);

create index quiz_attempts_rank_idx on app.quiz_attempts (quiz_id, score desc, time_seconds)
  where submitted_at is not null;

create table app.quiz_attempt_answers (
  attempt_id uuid not null references app.quiz_attempts (id) on delete cascade,
  question_id uuid not null references app.quiz_questions (id) on delete cascade,
  selected_index smallint not null check (selected_index between 0 and 5),
  primary key (attempt_id, question_id)
);

create function app.quiz_course_id(p_quiz_id uuid) returns uuid
language sql stable security definer set search_path = ''
as $$
  select q.course_id from app.quizzes q where q.id = p_quiz_id
$$;

-- True when the caller may see the questions of a quiz right now.
create function app.quiz_open_for_caller(p_quiz_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select app.is_staff() or exists (
    select 1
    from app.quizzes q
    where q.id = p_quiz_id
      and q.is_published
      and now() >= q.starts_at
      and app.has_course_access(q.course_id)
  )
$$;

-- ---------------------------------------------------------------------------
-- Placement: companies and question bank (phase 3)
-- ---------------------------------------------------------------------------
create table app.companies (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name text not null check (char_length(name) between 1 and 120),
  description text not null default '' check (char_length(description) <= 5000),
  hiring_process text not null default '' check (char_length(hiring_process) <= 10000),
  website text check (website is null or website ~* '^https://'),
  logo_key text check (logo_key is null or char_length(logo_key) <= 300),
  is_published boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger companies_touch before update on app.companies
  for each row execute function app.touch_updated_at();

create table app.question_bank_items (
  id uuid primary key default gen_random_uuid(),
  category app.question_category not null,
  level app.level not null default 'basic',
  course_id uuid references app.courses (id) on delete set null,
  company_id uuid references app.companies (id) on delete set null,
  prompt text not null check (char_length(prompt) between 1 and 4000),
  options jsonb check (options is null or jsonb_typeof(options) = 'array'),
  tags text[] not null default '{}',
  is_published boolean not null default false,
  created_by uuid references app.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index question_bank_category_idx on app.question_bank_items (category, level);
create index question_bank_company_idx on app.question_bank_items (company_id);
create index question_bank_tags_idx on app.question_bank_items using gin (tags);

create trigger question_bank_items_touch before update on app.question_bank_items
  for each row execute function app.touch_updated_at();

create table app.question_bank_answers (
  item_id uuid primary key references app.question_bank_items (id) on delete cascade,
  correct_index smallint check (correct_index is null or correct_index between 0 and 9),
  model_answer text check (model_answer is null or char_length(model_answer) <= 10000),
  explanation text check (explanation is null or char_length(explanation) <= 5000)
);

-- ---------------------------------------------------------------------------
-- Submissions (resume, LinkedIn, later writing and speaking tasks)
-- ---------------------------------------------------------------------------
create table app.submissions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app.profiles (id) on delete cascade,
  kind app.submission_kind not null,
  course_id uuid references app.courses (id) on delete set null,
  storage_key text unique check (storage_key is null or char_length(storage_key) <= 300),
  original_name text check (original_name is null or char_length(original_name) <= 255),
  content_type text check (content_type is null or char_length(content_type) <= 100),
  size_bytes bigint check (size_bytes is null or size_bytes >= 0),
  url text check (url is null or url ~* '^https://'),
  status app.submission_status not null default 'pending',
  feedback text check (feedback is null or char_length(feedback) <= 10000),
  reviewed_by uuid references app.profiles (id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (storage_key is not null or url is not null)
);

create index submissions_user_idx on app.submissions (user_id, created_at desc);
create index submissions_queue_idx on app.submissions (status, created_at);

create trigger submissions_touch before update on app.submissions
  for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Library
-- ---------------------------------------------------------------------------
create table app.library_items (
  id uuid primary key default gen_random_uuid(),
  kind app.library_kind not null,
  title text not null check (char_length(title) between 1 and 200),
  url text not null check (url ~* '^https://'),
  author text check (author is null or char_length(author) <= 120),
  description text check (description is null or char_length(description) <= 1000),
  sort_order integer not null default 0,
  is_published boolean not null default true,
  created_by uuid references app.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index library_items_kind_idx on app.library_items (kind, sort_order, created_at desc);

create trigger library_items_touch before update on app.library_items
  for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Counselling slots and bookings (phase 2)
-- ---------------------------------------------------------------------------
create table app.counselling_slots (
  id uuid primary key default gen_random_uuid(),
  trainer_id uuid not null references app.profiles (id) on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  capacity integer not null default 1 check (capacity between 1 and 50),
  meeting_url text check (meeting_url is null or meeting_url ~* '^https://'),
  location text check (location is null or char_length(location) <= 200),
  status app.slot_status not null default 'open',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at)
);

create index counselling_slots_time_idx on app.counselling_slots (starts_at);
create index counselling_slots_trainer_idx on app.counselling_slots (trainer_id, starts_at);

create trigger counselling_slots_touch before update on app.counselling_slots
  for each row execute function app.touch_updated_at();

create table app.bookings (
  id uuid primary key default gen_random_uuid(),
  slot_id uuid not null references app.counselling_slots (id) on delete cascade,
  user_id uuid not null references app.profiles (id) on delete cascade,
  status app.booking_status not null default 'booked',
  note text check (note is null or char_length(note) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (slot_id, user_id)
);

create index bookings_user_idx on app.bookings (user_id, created_at desc);

create trigger bookings_touch before update on app.bookings
  for each row execute function app.touch_updated_at();

create function app.slot_trainer_id(p_slot_id uuid) returns uuid
language sql stable security definer set search_path = ''
as $$
  select s.trainer_id from app.counselling_slots s where s.id = p_slot_id
$$;

-- ---------------------------------------------------------------------------
-- AI practice sessions (phase 3)
-- ---------------------------------------------------------------------------
create table app.ai_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app.profiles (id) on delete cascade,
  kind app.ai_session_kind not null,
  title text not null default '' check (char_length(title) <= 200),
  status app.ai_session_status not null default 'active',
  input_tokens integer not null default 0 check (input_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0),
  started_at timestamptz not null default now(),
  ended_at timestamptz
);

create index ai_sessions_user_idx on app.ai_sessions (user_id, started_at desc);

create table app.ai_messages (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references app.ai_sessions (id) on delete cascade,
  role app.ai_message_role not null,
  content text not null check (char_length(content) <= 20000),
  created_at timestamptz not null default now()
);

create index ai_messages_session_idx on app.ai_messages (session_id, created_at);

create function app.ai_session_owner(p_session_id uuid) returns uuid
language sql stable security definer set search_path = ''
as $$
  select s.user_id from app.ai_sessions s where s.id = p_session_id
$$;
