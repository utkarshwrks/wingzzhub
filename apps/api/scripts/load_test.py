"""A short load test of the API's read paths at "a few thousand students".

    uv run python -m scripts.load_test                 # about two minutes
    uv run python -m scripts.load_test --seconds 75 --concurrency 20 --explain 12
    uv run python -m scripts.load_test --without load_indexes   # the "before" run

What it does:

1. Starts a throwaway Postgres on this machine (the `pgserver` package, the
   same one the tests use), creates a database and applies every migration.
2. Fills it with data of a realistic size (see SIZES) using set-based SQL.
3. Starts the API inside this process and calls its busiest read routes with
   real signed tokens, as students, a trainer and admins, at a fixed
   concurrency for a fixed time.
4. Prints, for each route, how many calls were made, the 50th, 95th and 99th
   percentile time and how many failed; then the SQL statements that took the
   most time, measured around every statement the API sent.
5. With --explain N, runs EXPLAIN (ANALYZE, BUFFERS) on the N statements that
   took the most time, as the API's database role and the caller that sent
   the slowest one.

It never talks to a hosted database. The only server it will use is the one
it starts itself, or one given with --admin-url whose host is this machine;
any other host is refused. It does not read .env.
"""

# ruff: noqa: E501 - the seed is SQL text; wrapping it at 100 columns makes it harder to read

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import platform
import random
import shutil
import statistics
import sys
import tempfile
import time
import uuid
from collections import defaultdict
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import date, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlsplit, urlunsplit

import asyncpg
import httpx
import jwt

from app.core.config import Settings
from app.core.db import _init_connection
from app.main import create_app
from scripts.import_question_bank import find_files, read_files, run_import

REPO_ROOT = Path(__file__).resolve().parents[3]
MIGRATIONS = REPO_ROOT / "supabase" / "migrations"
STUB = Path(__file__).resolve().parents[1] / "tests" / "sql" / "supabase_stub.sql"

JWT_SECRET = "load-test-jwt-secret-that-is-long-enough-123456"  # noqa: S105 - local only
SUPABASE_URL = "http://supabase.test"
API_ROLE_PASSWORD = "load-test-only-password"  # noqa: S105 - local only
LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
JOB_TITLES = [
    "Data Analyst", "Marketing Associate", "Sales Associate", "Content Writer",
    "Frontend Developer", "Backend Developer", "HR Associate", "Finance Associate",
    "Support Associate", "QA Engineer", "Business Analyst", "Operations Associate",
]  # fmt: skip
JOB_SKILLS = [
    "sql", "excel", "python", "seo", "communication", "javascript", "recruitment", "accounting",
    "customer service", "testing", "powerpoint", "logistics",
]  # fmt: skip

# How much data. "A few thousand students" after a year or two of use.
SIZES = {
    "students": 3000,
    "signed_up_only": 300,
    "admins": 3,
    "trainers": 6,
    "lessons_per_module": 6,  # 30 modules are seeded, so about 30 lessons a course
    "quizzes_per_course": 8,
    "questions_per_quiz": 10,
    "booking_days_back": 120,
    "audit_rows": 200_000,
    "outbox_rows": 10_000,
    "ai_sessions": 3000,
    "submissions": 2000,
    "library_items": 60,
    "jobs": 5000,  # the cap on open listings
}

FIRST_NAMES = [
    "Aarav",
    "Aditi",
    "Aisha",
    "Akash",
    "Ananya",
    "Anjali",
    "Arjun",
    "Bhavna",
    "Chirag",
    "Deepak",
    "Divya",
    "Farhan",
    "Gaurav",
    "Harsh",
    "Isha",
    "Jatin",
    "Kavya",
    "Kiran",
    "Lakshmi",
    "Manish",
    "Meera",
    "Mohit",
    "Neha",
    "Nikhil",
    "Pooja",
    "Priya",
    "Rahul",
    "Rhea",
    "Rohan",
    "Sana",
    "Sandeep",
    "Shreya",
    "Simran",
    "Sneha",
    "Tanvi",
    "Uday",
    "Varun",
    "Vikram",
    "Yash",
    "Zoya",
]
LAST_NAMES = [
    "Agarwal",
    "Ahmed",
    "Bansal",
    "Bhatt",
    "Chauhan",
    "Chopra",
    "Das",
    "Desai",
    "Dubey",
    "Fernandes",
    "Gill",
    "Gupta",
    "Iyer",
    "Jain",
    "Joshi",
    "Kapoor",
    "Khan",
    "Kulkarni",
    "Kumar",
    "Malhotra",
    "Mehta",
    "Mishra",
    "Nair",
    "Pandey",
    "Patel",
    "Pillai",
    "Rao",
    "Reddy",
    "Saxena",
    "Shah",
    "Sharma",
    "Singh",
    "Sinha",
    "Srivastava",
    "Thakur",
    "Tiwari",
    "Trivedi",
    "Varma",
    "Verma",
    "Yadav",
]


def require_local(url: str) -> None:
    """Refuse any database that is not on this machine."""
    parts = urlsplit(url)
    host = parts.hostname or dict(parse_qsl(parts.query)).get("host", "")
    if host in LOCAL_HOSTS or host.startswith("/"):  # a name, or a Unix socket folder
        return
    raise SystemExit(
        f"Refusing to run: the load test only uses a Postgres on this machine, not {host!r}. "
        "It creates a database and fills it with made-up people."
    )


def derive_dsn(admin_url: str, *, user: str, password: str, database: str) -> str:
    parts = urlsplit(admin_url)
    port = f":{parts.port}" if parts.port else ""
    netloc = f"{user}:{password}@{parts.hostname or ''}{port}"
    return urlunsplit((parts.scheme, netloc, f"/{database}", parts.query, ""))


# --- Data ---------------------------------------------------------------------


def _sql_array(words: list[str]) -> str:
    return "array[" + ",".join(f"'{w}'" for w in words) + "]"


def seed_statements(z: dict[str, int]) -> list[tuple[str, str]]:
    """Set-based inserts, run in order as the database owner. `z` is SIZES, or smaller."""
    first, last = _sql_array(FIRST_NAMES), _sql_array(LAST_NAMES)
    people = z["students"] + z["signed_up_only"]
    students = "(select id, row_number() over (order by email) as n from app.profiles where role = 'student')"
    return [
        (
            "people",
            f"""
            insert into auth.users (email, raw_user_meta_data, created_at)
            select lower(format('%s.%s.%s@%s.load.test', f, l, n,
                                case when n <= {z["students"]} then 'students' else 'users' end)),
                   jsonb_build_object('full_name', f || ' ' || l),
                   now() - random() * interval '700 days'
            from (select n, ({first})[1 + n % 40] as f, ({last})[1 + (n / 40) % 40] as l
                  from generate_series(1, {people}) n) s;
            insert into auth.users (email, raw_user_meta_data, created_at)
            select format('%s%s@team.load.test', k, n),
                   jsonb_build_object('full_name', initcap(k) || ' ' || ({last})[n]),
                   now() - interval '720 days'
            from (select 'admin' as k, generate_series(1, {z["admins"]}) as n
                  union all select 'trainer', generate_series(1, {z["trainers"]})) t;
            update app.profiles p
            set role = (case when p.email like '%@students.load.test' then 'student'
                             when p.email like 'admin%@team.load.test' then 'admin'
                             when p.email like 'trainer%@team.load.test' then 'trainer'
                             else 'user' end)::app.user_role,
                phone = '9' || lpad((abs(hashtext(p.email)) % 1000000000)::text, 9, '0'),
                status = (case when p.email like '%@students.load.test' and random() < 0.03
                               then 'blocked' else 'active' end)::app.account_status,
                created_at = u.created_at
            from auth.users u where u.id = p.id;
            update app.profiles set blocked_at = now() - interval '9 days',
                   blocked_reason = 'Fees overdue' where status = 'blocked';
            insert into auth.sessions (user_id) select id from auth.users;
            insert into app.user_devices (user_id, device_hash, label, is_current)
            select id, encode(sha256(convert_to('load-test-device-' || id::text, 'UTF8')), 'hex'),
                   'Chrome on Windows', true
            from app.profiles where role = 'student';
            """,
        ),
        (
            "lessons",
            f"""
            insert into app.lessons (module_id, level, title, summary, body, duration_seconds,
                                     sort_order, is_published, created_at)
            select m.id, (array['basic','intermediate','advanced'])[1 + g % 3]::app.level,
                   format('%s: part %s', m.title, g), 'What this lesson covers, in two lines.',
                   repeat('Read the sentence aloud, then say it again without looking. ', 40),
                   600 + g * 45, g, g <> {z["lessons_per_module"]} or m.sort_order % 3 <> 0,
                   now() - interval '400 days'
            from app.course_modules m cross join generate_series(1, {z["lessons_per_module"]}) g;
            insert into app.lesson_assets (lesson_id, kind, title, storage_key, original_name,
                                           content_type, size_bytes, duration_seconds, sort_order)
            select l.id, 'pdf', 'Notes', 'lessons/' || gen_random_uuid(), 'notes.pdf',
                   'application/pdf', 240000, null, 1 from app.lessons l;
            insert into app.lesson_assets (lesson_id, kind, title, storage_key, original_name,
                                           content_type, size_bytes, duration_seconds, sort_order)
            select l.id, 'video', 'Class recording', 'lessons/' || gen_random_uuid(), 'class.mp4',
                   'video/mp4', 180000000, 1500, 2 from app.lessons l where l.sort_order % 2 = 0;
            insert into app.lesson_assets (lesson_id, kind, title, external_url, sort_order)
            select l.id, 'link', 'Further reading', 'https://example.com/reading/' || l.id, 3
            from app.lessons l where l.sort_order % 3 = 0;
            insert into app.library_items (kind, title, url, author, description, sort_order)
            select (array['newsletter','article','youtube','novel'])[1 + g % 4]::app.library_kind,
                   format('Reading %s', g), 'https://example.com/library/' || g, 'WINGZ Academy',
                   'Why this is worth your time.', g
            from generate_series(1, {z["library_items"]}) g;
            """,
        ),
        (
            "enrollments",
            f"""
            with s as {students},
                 c as (select id, row_number() over (order by sort_order, slug) - 1 as k
                       from app.courses)
            insert into app.enrollments (user_id, course_id, status, fee_amount, starts_on,
                                         access_until, next_due_on, created_at)
            select x.user_id, x.course_id,
                   (case when r1 < 0.92 then 'active' when r1 < 0.96 then 'paused'
                         else 'cancelled' end)::app.enrollment_status,
                   case when r1 > 0.99 then 0 else (5 + (x.n % 5) * 5) * 1000 end,
                   x.starts, x.starts + 60 + (r2 * 300)::int,
                   case when r3 < 0.4 then app.today() + (r3 * 150 - 20)::int end,
                   x.starts::timestamptz
            from (select s.id as user_id, c.id as course_id, s.n, random() as r1, random() as r2,
                         random() as r3, app.today() - (random() * 300)::int as starts
                  from s join c on c.k in (s.n % 5, (s.n + 1) % 5)
                                   or (s.n % 2 = 0 and c.k = (s.n + 3) % 5)) x;
            insert into app.feature_access_courses (feature_key, course_id)
            select f, c.id from app.courses c, unnest(array['resume_review','linkedin_review']) f
            where c.slug = 'campus-placement' on conflict do nothing;
            update app.feature_access set mode = 'enrolled'
            where feature_key in ('counselling', 'companies', 'question_bank', 'ai_practice');
            """,
        ),
        (
            "lesson progress",
            """
            insert into app.lesson_progress (user_id, lesson_id, status, last_position_seconds,
                                             completed_at, updated_at)
            select x.user_id, x.lesson_id, (case when done then 'completed' else 'started' end)::app.progress_status,
                   (random() * 1200)::int, case when done then at end, at
            from (select e.user_id, l.id as lesson_id, random() < 0.6 as done,
                         now() - random() * interval '200 days' as at
                  from app.enrollments e
                  join app.course_modules m on m.course_id = e.course_id
                  join app.lessons l on l.module_id = m.id
                  where random() < 0.074) x;
            insert into app.asset_progress (user_id, asset_id, position_seconds, updated_at)
            select p.user_id, a.id, (random() * 1400)::int, p.updated_at
            from app.lesson_progress p join app.lesson_assets a
              on a.lesson_id = p.lesson_id and a.kind = 'video'
            where random() < 0.6;
            insert into app.access_log (at, user_id, resource_type, resource_id, ip)
            select p.updated_at - g * interval '3 hours', p.user_id, 'lesson', p.lesson_id, '203.0.113.7'
            from app.lesson_progress p cross join generate_series(0, 1) g where random() < 0.75;
            insert into app.security_flags (user_id, kind, details, created_at, resolved_at)
            select id, 'rapid_lesson_access', '{"lessons": 31, "minutes": 10}',
                   now() - random() * interval '90 days',
                   case when random() < 0.6 then now() - interval '1 day' end
            from app.profiles where role = 'student' and random() < 0.05;
            """,
        ),
        (
            "quizzes",
            f"""
            insert into app.quizzes (course_id, level, title, starts_at, ends_at, duration_minutes,
                                     is_published, created_at)
            select c.id, (array['basic','intermediate','advanced'])[1 + g % 3]::app.level,
                   format('Weekly quiz %s', g), t.s, t.s + interval '2 days', 20,
                   g <= {z["quizzes_per_course"]}, t.s - interval '3 days'
            from app.courses c
            cross join generate_series(1, {z["quizzes_per_course"]} + 1) g
            cross join lateral (
              select now() - (({z["quizzes_per_course"]} - g) * 7) * interval '1 day'
                     - interval '1 hour' as s) t;
            insert into app.quiz_questions (quiz_id, position, prompt, options)
            select q.id, g, format('Question %s. Choose the sentence that is correct.', g),
                   '["She go to college.", "She goes to college.", "She going to college.", "She gone to college."]'
            from app.quizzes q cross join generate_series(1, {z["questions_per_quiz"]}) g;
            insert into app.quiz_answer_keys (question_id, correct_index, explanation)
            select id, position % 4, 'The verb agrees with the subject.' from app.quiz_questions;
            """,
        ),
        (
            "quiz attempts",
            f"""
            insert into app.quiz_attempts (quiz_id, user_id, started_at, submitted_at, score, total,
                                           time_seconds, deadline_at, auto_submitted)
            select quiz_id, user_id, st,
                   case when unfinished then null else st + secs * interval '1 second' end,
                   case when unfinished then null else 0 end,
                   case when unfinished then null else {z["questions_per_quiz"]} end,
                   case when unfinished then null else secs end,
                   st + interval '20 minutes', false
            from (select q.id as quiz_id, e.user_id, q.ends_at > now() as open,
                         case when q.ends_at > now() then now() - random() * interval '50 minutes'
                              else q.starts_at + random() * interval '40 hours' end as st,
                         (120 + random() * 1000)::int as secs, random() as r,
                         q.ends_at > now() and random() < 0.1 as unfinished
                  from app.quizzes q join app.enrollments e on e.course_id = q.course_id
                  where q.is_published) x
            where not open or r < 0.4;
            insert into app.quiz_attempt_answers (attempt_id, question_id, selected_index)
            select a.id, qq.id, floor(random() * 4)::int
            from app.quiz_attempts a join app.quiz_questions qq on qq.quiz_id = a.quiz_id
            where a.submitted_at is not null or qq.position <= 4;
            update app.quiz_attempts a set score = s.score
            from (select aa.attempt_id, count(*) filter (where aa.selected_index = k.correct_index) as score
                  from app.quiz_attempt_answers aa join app.quiz_answer_keys k using (question_id)
                  group by aa.attempt_id) s
            where s.attempt_id = a.id and a.submitted_at is not null;
            """,
        ),
        (
            "payments",
            """
            insert into app.payments (user_id, enrollment_id, amount, mode, paid_on, reference,
                                      recorded_by, created_at)
            select e.user_id, e.id, greatest(round(e.fee_amount * (0.15 + random() * 0.18)), 500),
                   (array['cash','upi','upi','bank_transfer','card'])[1 + floor(random() * 5)::int]::app.payment_mode,
                   least(app.today(), e.starts_on + g * 28 + (random() * 9)::int),
                   'UPI-' || substr(md5(random()::text), 1, 10),
                   (select id from app.profiles where role = 'admin' order by email limit 1),
                   least(now(), (e.starts_on + g * 28)::timestamptz)
            from app.enrollments e cross join generate_series(0, 2) g
            where e.fee_amount > 0 and random() < 0.55;
            update app.payments set voided_at = created_at + interval '1 day',
                   voided_by = recorded_by, void_reason = 'Entered twice'
            where random() < 0.02;
            """,
        ),
        (
            "submissions",
            f"""
            with s as {students}, t as (select id from app.profiles where role = 'trainer' order by email limit 1)
            insert into app.submissions (user_id, kind, storage_key, original_name, content_type,
                                         size_bytes, url, status, feedback, reviewed_by, reviewed_at,
                                         created_at)
            select x.id, x.kind::app.submission_kind,
                   case when x.kind = 'resume' then 'resumes/' || gen_random_uuid() end,
                   case when x.kind = 'resume' then 'resume.pdf' end,
                   case when x.kind = 'resume' then 'application/pdf' end,
                   case when x.kind = 'resume' then 180000 end,
                   case when x.kind = 'linkedin' then 'https://www.linkedin.com/in/load-test-' || x.n end,
                   x.status::app.submission_status,
                   case when x.status = 'reviewed' then 'Lead with your project. Cut the objective.' end,
                   case when x.status <> 'pending' then (select id from t) end,
                   case when x.status = 'reviewed' then x.at + interval '2 days' end, x.at
            from (select s.id, s.n, case when random() < 0.6 then 'resume' else 'linkedin' end as kind,
                         case when r < 0.7 then 'reviewed' when r < 0.8 then 'in_review' else 'pending' end as status,
                         now() - random() * interval '300 days' as at
                  from (select s.*, random() as r from s) s
                  where s.n <= {z["submissions"]}) x;
            """,
        ),
        (
            "counselling",
            f"""
            insert into app.trainer_profiles (user_id, bio, meeting_url, accepts_bookings)
            select id, 'Ten years of coaching for campus interviews.',
                   'https://meet.example.com/' || split_part(email, '@', 1), true
            from app.profiles where role = 'trainer';
            insert into app.trainer_availability (trainer_id, weekday, start_time, end_time, slot_minutes)
            select p.id, d, '10:00', '17:00', 30
            from app.profiles p cross join generate_series(1, 6) d where p.role = 'trainer';
            insert into app.trainer_availability_exceptions (trainer_id, on_date, kind, note)
            select p.id, app.today() + g * 5, 'unavailable', 'Leave'
            from app.profiles p cross join generate_series(1, 2) g where p.role = 'trainer';
            with s as {students},
                 t as (select id, row_number() over (order by email) - 1 as k
                       from app.profiles where role = 'trainer'),
                 slots as (
                   select t.id as trainer_id, t.k, d, slot,
                          ((app.today() + d)::timestamp + time '10:00' + slot * interval '30 minutes')
                            at time zone 'Asia/Kolkata' as starts_at,
                          random() as r, random() as r2
                   from t cross join generate_series(-{z["booking_days_back"]}, 13) d
                        cross join generate_series(0, 13) slot
                   where extract(isodow from app.today() + d) <> 7)
            insert into app.bookings (series_id, trainer_id, student_id, starts_at, ends_at, status,
                                      topic, cancel_reason, cancelled_by, cancelled_by_kind,
                                      cancelled_at, outcome_by, outcome_at, created_at)
            select gen_random_uuid(), x.trainer_id, s.id, x.starts_at,
                   x.starts_at + interval '30 minutes', x.status::app.booking_status,
                   'Help with HR round answers',
                   case when x.status = 'cancelled' then 'Exam on that day' end,
                   case when x.status = 'cancelled' then s.id end,
                   case when x.status = 'cancelled' then 'student' end,
                   case when x.status = 'cancelled' then x.starts_at - interval '2 days' end,
                   case when x.status in ('completed', 'no_show') then x.trainer_id end,
                   case when x.status in ('completed', 'no_show') then x.starts_at + interval '1 hour' end,
                   x.starts_at - interval '3 days'
            from (select slots.*,
                         case when starts_at < now() - interval '1 hour'
                              then case when r2 < 0.7 then 'completed' when r2 < 0.8 then 'no_show'
                                        else 'cancelled' end
                              else case when r2 < 0.85 then 'booked' else 'cancelled' end end as status
                  from slots where r < 0.52) x
            join s on s.n = 1 + (((x.d + {z["booking_days_back"]}) * 14 + x.slot) * 6 + x.k) % {z["students"]};
            """,
        ),
        (
            "outbox",
            f"""
            insert into app.email_outbox (to_user_id, kind, payload, status, attempts, last_error,
                                          created_at, next_attempt_at, sent_at)
            select b.student_id,
                   (array['booking_confirmed','booking_cancelled','booking_rescheduled'])[1 + g % 3],
                   jsonb_build_object('booking_id', b.id, 'starts_at', b.starts_at,
                                      'trainer_name', 'Trainer', 'topic', b.topic),
                   x.status::app.outbox_status,
                   case x.status when 'sent' then 1 when 'failed' then 5 else 0 end,
                   case when x.status = 'failed' then 'HTTP 503' end,
                   b.created_at + g * interval '1 minute', b.created_at + g * interval '1 minute',
                   case when x.status = 'sent' then b.created_at + interval '2 minutes' end
            from (select b.*, row_number() over (order by b.created_at) as rn from app.bookings b) b
            cross join generate_series(0, 1) g
            cross join lateral (
              select case when (b.rn + g) % 50 = 0 then 'failed'
                          when b.starts_at > now() and (b.rn + g) % 7 = 0 then 'pending'
                          else 'sent' end as status) x
            where b.rn * 2 + g <= {z["outbox_rows"]} + 1;
            """,
        ),
        (
            "ai practice",
            f"""
            with s as {students}
            insert into app.ai_sessions (user_id, kind, role_title, company_name, topic, status,
                                         provider, model, turn_count, student_turns, feedback,
                                         started_at, finished_at)
            select s.id, x.kind::app.ai_kind,
                   case when x.kind = 'mock_interview' then 'Graduate engineer trainee' end,
                   case when x.kind = 'mock_interview' and x.g % 2 = 0 then 'Infosys' end,
                   case when x.kind = 'extempore' then 'Is social media good for students?' end,
                   x.status::app.ai_status, 'groq', 'openai/gpt-oss-20b', x.turns, x.turns / 2,
                   case when x.status = 'finished'
                        then jsonb_build_object('overall', 7, 'summary', repeat('Clear answers. ', 20),
                                                'strengths', jsonb_build_array('Structure', 'Examples'),
                                                'improve', jsonb_build_array('Pace', 'Fillers')) end,
                   x.at, x.at + interval '12 minutes'
            from (select g, 1 + floor(random() * {z["students"]})::int as n,
                         case when g % 3 = 0 then 'extempore' else 'mock_interview' end as kind,
                         case when random() < 0.85 then 'finished' else 'abandoned' end as status,
                         case when g % 3 = 0 then 2 else 4 + 2 * floor(random() * 5)::int end as turns,
                         now() - interval '1 day' - random() * interval '150 days' as at
                  from generate_series(1, {z["ai_sessions"]}) g) x
            join s on s.n = x.n;
            insert into app.ai_turns (session_id, position, speaker, content, duration_seconds,
                                      word_count, created_at)
            select a.id, p, (case when p % 2 = 1 then 'interviewer' else 'student' end)::app.ai_speaker,
                   case when p % 2 = 1 then 'Tell me about a time you worked in a team and it went wrong.'
                        else repeat('In my final year project we were four people and ', 6) end,
                   case when p % 2 = 0 then 55 end, case when p % 2 = 0 then 60 end,
                   a.started_at + p * interval '1 minute'
            from app.ai_sessions a cross join lateral generate_series(1, a.turn_count) p;
            """,
        ),
        (
            "audit log",
            f"""
            with s as {students},
                 a as (select array_agg(id order by email) as ids from app.profiles where role = 'admin')
            insert into app.audit_log (at, actor_id, actor_role, action, entity_type, entity_id,
                                       request_id, ip, details)
            select now() - x.r2 * interval '365 days',
                   case when x.r < 0.6 then s.id else a.ids[1 + x.g % {z["admins"]}] end,
                   (case when x.r < 0.6 then 'student' else 'admin' end)::app.user_role,
                   case when x.r < 0.6 then 'auth.sign_in'
                        else (array['student.updated','payment.recorded','student.enrolled',
                                    'lesson.updated','student.created','booking.outcome_set',
                                    'submission.reviewed','quiz.created','student.password_reset',
                                    'fees.exported'])[1 + x.g % 10] end,
                   case when x.r >= 0.6 then (array['profile','payment','enrollment','lesson'])[1 + x.g % 4] end,
                   case when x.r >= 0.6 then s.id end,
                   md5(x.g::text), ('203.0.113.' || (x.g % 250))::inet,
                   case when x.r < 0.6 then '{{"device": "known"}}'::jsonb
                        else jsonb_build_object('fields', jsonb_build_array('phone', 'access_until')) end
            from (select g, 1 + floor(random() * {z["students"]})::int as n, random() as r,
                         random() as r2
                  from generate_series(1, {z["audit_rows"]}) g) x
            join s on s.n = x.n cross join a;
            """,
        ),
        (
            "jobs and career profiles",
            # Listings for the throwaway load database only, each with a random
            # vector, and a career profile with its vector for every student:
            # the worst case for the matches query.
            f"""
            insert into app.jobs (source, external_id, title, company, kind, seniority, worldwide,
                                  is_remote, skills, description, apply_url, posted_at)
            select 'himalayas', 'load-' || g,
                   ({_sql_array(JOB_TITLES)})[1 + g % 12] || ' ' || g, 'Load Co ' || (g % 400),
                   (array['internship','internship','full_time','full_time','part_time',
                          'contract'])[1 + g % 6]::app.job_kind,
                   case when g % 6 < 2 then array['intern'] when g % 9 = 0 then array['senior']
                        else array['entry'] end,
                   true, true,
                   array[({_sql_array(JOB_SKILLS)})[1 + g % 12],
                         ({_sql_array(JOB_SKILLS)})[1 + (g / 12 + 5) % 12],
                         ({_sql_array(JOB_SKILLS)})[1 + (g / 144 + 9) % 12]],
                   'Work with a small team on reports, customers and delivery. ' || g,
                   'https://example.org/load/' || g, now() - (g % 40) * interval '1 day'
            from generate_series(1, {z.get("jobs", 0)}) g;
            with s as {students}
            insert into app.career_profiles (user_id, source, use_for_matching, skills,
                                             experience_level, target_roles, wants)
            select s.id, 'form', true,
                   array[({_sql_array(JOB_SKILLS)})[1 + s.n % 12],
                         ({_sql_array(JOB_SKILLS)})[1 + (s.n / 12 + 5) % 12]],
                   'student', array[({_sql_array(JOB_TITLES)})[1 + s.n % 12]], 'both'
            from s where {z.get("jobs", 0)} > 0;
            insert into app.ai_index_state (active_model, active_version, target_model,
                                            target_version)
            select 'load-model', 1, 'load-model', 1
            where not exists (select 1 from app.ai_index_state);
            insert into app.ai_chunks (source_type, source_id, chunk_no, visibility, title, body,
                                       content_hash, embedding, embedding_model, embedding_version)
            select 'job', j.id, 0, 'students', j.title,
                   j.title || ' ' || array_to_string(j.skills, ' ') || ' ' || j.description,
                   md5(j.id::text) || md5(j.title),
                   (select array_agg(random() - 0.5) from generate_series(1, 768)
                    where j.id is not null)::extensions.vector,
                   'load-model', 1
            from app.jobs j;
            insert into app.ai_chunks (source_type, source_id, chunk_no, visibility, owner_id,
                                       title, body, content_hash, embedding, embedding_model,
                                       embedding_version)
            select 'career_profile', p.id, 0, 'owner', p.user_id, 'Career profile',
                   app.career_summary(p), md5(p.id::text) || md5(p.user_id::text),
                   (select array_agg(random() - 0.5) from generate_series(1, 768)
                    where p.id is not null)::extensions.vector,
                   'load-model', 1
            from app.career_profiles p;
            delete from app.ai_index_jobs where source_type in ('job', 'career_profile');
            update app.job_sources set last_finished_at = now() - interval '1 hour',
                                       last_ok_at = now() - interval '1 hour'
            where key = 'himalayas';
            """,
        ),
    ]


async def seed(
    conn: asyncpg.Connection[Any], sizes: dict[str, int] | None = None, *, quiet: bool = False
) -> dict[str, int]:
    """Fill a migrated database. The same seed gives the same data every time."""
    await conn.execute("select setseed(0.42)")
    for label, sql in seed_statements(sizes or SIZES):
        started = time.perf_counter()
        await conn.execute(sql)
        if not quiet:
            print(f"  seeded {label} in {time.perf_counter() - started:.1f}s", flush=True)
        if label == "enrollments":
            await _import_question_bank(conn)

    await conn.execute("vacuum analyze")
    counts: dict[str, int] = {}
    for table in (
        "profiles", "courses", "course_modules", "lessons", "lesson_assets", "enrollments",
        "lesson_progress", "access_log", "quizzes", "quiz_questions", "quiz_attempts",
        "quiz_attempt_answers", "payments", "submissions", "trainer_availability", "bookings",
        "companies", "company_rounds", "questions", "question_progress", "ai_sessions", "ai_turns",
        "audit_log", "email_outbox", "library_items", "user_devices", "jobs", "career_profiles",
    ):  # fmt: skip
        counts[table] = await conn.fetchval(f"select count(*) from app.{table}")
    return counts


async def _import_question_bank(conn: asyncpg.Connection[Any]) -> None:
    """content/question-bank through the real import function, then approved."""
    checked, _ = read_files(find_files([]))
    if checked.problems:
        raise SystemExit("content/question-bank has problems; run scripts.import_question_bank")
    admin_id = await conn.fetchval(
        "select id from app.profiles where role = 'admin' order by email limit 1"
    )
    await run_import(conn, checked.payload(), admin_id, dry_run=False)
    for table in ("companies", "company_rounds", "questions"):
        await conn.execute(
            f"update app.{table} set status = 'approved', reviewed_by = $1, reviewed_at = now()",
            admin_id,
        )
    await conn.execute(
        """
        insert into app.question_progress (user_id, question_id, known, bookmarked, revealed_count,
                                           first_seen_at, updated_at)
        select s.id, q.id, random() < 0.5, random() < 0.3, 1 + floor(random() * 3)::int,
               now() - interval '30 days', now() - random() * interval '30 days'
        from (select id, row_number() over (order by email) as n from app.profiles
              where role = 'student') s
        cross join app.questions q
        where s.n % 10 = 0 and random() < 0.085
        """
    )


# --- Measuring the SQL ---------------------------------------------------------


@dataclass
class Statement:
    count: int = 0
    total_ms: float = 0.0
    max_ms: float = 0.0
    sample_args: tuple[Any, ...] = ()
    sample_caller: tuple[Any, ...] | None = None


class SqlTimer:
    """Times every statement the API sends, by wrapping asyncpg for this run only.

    The local Postgres has neither pg_stat_statements nor auto_explain, so the
    time is taken on the client side: it includes the round trip over the
    local socket, which is a few hundredths of a millisecond.
    """

    METHODS = ("fetch", "fetchrow", "fetchval", "execute")

    def __init__(self) -> None:
        self.statements: dict[str, Statement] = defaultdict(Statement)
        self.recording = False
        self._callers: dict[int, tuple[Any, ...]] = {}
        self._originals: dict[str, Any] = {}

    def install(self) -> None:
        for name in self.METHODS:
            original = getattr(asyncpg.Connection, name)
            self._originals[name] = original
            setattr(asyncpg.Connection, name, self._wrap(original))

    def uninstall(self) -> None:
        for name, original in self._originals.items():
            setattr(asyncpg.Connection, name, original)

    def _wrap(self, original: Callable[..., Awaitable[Any]]) -> Callable[..., Awaitable[Any]]:
        timer = self

        async def timed(conn: Any, query: str, *args: Any, **kwargs: Any) -> Any:
            if "set_config('app.user_id'" in query:
                timer._callers[id(conn)] = args[:2]
            started = time.perf_counter()
            try:
                return await original(conn, query, *args, **kwargs)
            finally:
                if timer.recording:
                    took = (time.perf_counter() - started) * 1000
                    entry = timer.statements[" ".join(query.split())]
                    entry.count += 1
                    entry.total_ms += took
                    if took > entry.max_ms:
                        entry.max_ms = took
                        entry.sample_args = args
                        entry.sample_caller = timer._callers.get(id(conn))

        return timed

    def top(self, key: str, limit: int) -> list[tuple[str, Statement]]:
        rows = [(q, s) for q, s in self.statements.items() if not _is_transaction_control(q)]
        if key == "mean":
            rows = [r for r in rows if r[1].count >= 5]
            rows.sort(key=lambda r: r[1].total_ms / r[1].count, reverse=True)
        else:
            rows.sort(key=lambda r: r[1].total_ms, reverse=True)
        return rows[:limit]


def _is_transaction_control(query: str) -> bool:
    """BEGIN, COMMIT and the pool's reset between requests: round trips, not queries."""
    first = query.split(" ", 1)[0].rstrip(";").upper()
    return first in {"BEGIN", "COMMIT", "ROLLBACK", "SAVEPOINT", "RELEASE"} or (
        "pg_advisory_unlock_all" in query
    )


# --- The calls ----------------------------------------------------------------


@dataclass
class Person:
    id: str
    token: str
    headers: dict[str, str]
    courses: list[str] = field(default_factory=list)
    ai_sessions: list[str] = field(default_factory=list)
    bookings: list[str] = field(default_factory=list)


@dataclass
class Fixtures:
    students: list[Person]
    admins: list[Person]
    trainers: list[Person]
    lessons: dict[str, list[str]]  # course id -> published lesson ids
    closed_quizzes: dict[str, list[str]]  # course id -> quiz ids
    companies: list[tuple[str, str]]  # (id, slug)
    topics: list[str]
    names: list[str]
    emails: list[str]
    phones: list[str]
    student_ids: list[str]
    audit_cursors: list[str] = field(default_factory=list)


def make_token(user_id: str, session_id: str) -> str:
    now = int(time.time())
    claims = {
        "sub": user_id,
        "session_id": session_id,
        "aud": "authenticated",
        "iss": f"{SUPABASE_URL}/auth/v1",
        "iat": now,
        "exp": now + 3600,
        "role": "authenticated",
    }
    return jwt.encode(claims, JWT_SECRET, algorithm="HS256")


async def load_fixtures(
    conn: asyncpg.Connection[Any], sign: Callable[[str, str], str] = make_token
) -> Fixtures:
    """Who to call the API as, and which ids to ask for. `sign` makes a person's token."""

    async def people(where: str) -> list[Person]:
        rows = await conn.fetch(
            f"""
            select p.id::text, (select s.id::text from auth.sessions s where s.user_id = p.id limit 1) as sid
            from (select p.*, row_number() over (partition by role order by email) as n
                  from app.profiles p where p.status = 'active') p
            where {where} order by p.email
            """
        )
        return [
            Person(
                id=r["id"],
                token=(token := sign(r["id"], r["sid"])),
                headers={
                    "Authorization": f"Bearer {token}",
                    "X-Device-Id": f"load-test-device-{r['id']}",
                },
            )
            for r in rows
        ]

    students = await people("p.role = 'student' and p.n % 10 = 0")
    by_id = {s.id: s for s in students}
    for r in await conn.fetch(
        "select user_id::text, course_id::text from app.enrollments "
        "where status = 'active' and (access_until is null or access_until >= app.today())"
    ):
        if r["user_id"] in by_id:
            by_id[r["user_id"]].courses.append(r["course_id"])
    for r in await conn.fetch("select id::text, user_id::text from app.ai_sessions"):
        if r["user_id"] in by_id:
            by_id[r["user_id"]].ai_sessions.append(r["id"])
    for r in await conn.fetch("select id::text, student_id::text from app.bookings"):
        if r["student_id"] in by_id:
            by_id[r["student_id"]].bookings.append(r["id"])
    students = [s for s in students if s.courses]

    lessons: dict[str, list[str]] = defaultdict(list)
    for r in await conn.fetch(
        "select m.course_id::text, l.id::text from app.lessons l "
        "join app.course_modules m on m.id = l.module_id where l.is_published and m.is_published"
    ):
        lessons[r["course_id"]].append(r["id"])
    quizzes: dict[str, list[str]] = defaultdict(list)
    for r in await conn.fetch(
        "select course_id::text, id::text from app.quizzes where is_published and ends_at < now()"
    ):
        quizzes[r["course_id"]].append(r["id"])
    sample = await conn.fetch(
        "select id::text, full_name, email, phone from app.profiles where role = 'student' "
        "order by email limit 400"
    )
    return Fixtures(
        students=students,
        admins=await people("p.role = 'admin'"),
        trainers=await people("p.role = 'trainer'"),
        lessons=lessons,
        closed_quizzes=quizzes,
        companies=[
            (r["id"], r["slug"])
            for r in await conn.fetch("select id::text, slug from app.companies order by slug")
        ],
        topics=[
            r["topic"]
            for r in await conn.fetch(
                "select topic from app.questions group by topic order by count(*) desc limit 12"
            )
        ],
        names=[r["full_name"] for r in sample],
        emails=[r["email"] for r in sample],
        phones=[r["phone"] for r in sample],
        student_ids=[r["id"] for r in sample],
    )


Call = tuple[Person, str, dict[str, Any]]
Build = Callable[[Fixtures, random.Random], Call]


def _days(offset: int) -> str:
    return (date.today() + timedelta(days=offset)).isoformat()


def scenarios() -> list[tuple[str, int, Build]]:
    """(name, weight, how to build the call).

    A weight is relative to the others of the same kind of caller; `drive`
    then gives students four times the weight of staff.
    """

    def student(path: Callable[[Person, Fixtures, random.Random], str], **params: Any) -> Build:
        def build(f: Fixtures, rng: random.Random) -> Call:
            who = rng.choice(f.students)
            chosen = {k: (v(f, rng) if callable(v) else v) for k, v in params.items()}
            return who, path(who, f, rng), {k: v for k, v in chosen.items() if v is not None}

        return build

    def staff(group: str, path: Callable[[Fixtures, random.Random], str], **params: Any) -> Build:
        def build(f: Fixtures, rng: random.Random) -> Call:
            who = rng.choice(f.admins if group == "admin" else f.trainers)
            chosen = {k: (v(f, rng) if callable(v) else v) for k, v in params.items()}
            return who, path(f, rng), {k: v for k, v in chosen.items() if v is not None}

        return build

    def fixed(path: str) -> Callable[..., str]:
        return lambda *_: path

    def a_course(who: Person, f: Fixtures, rng: random.Random) -> str:
        return rng.choice(who.courses)

    def a_quiz(who: Person, f: Fixtures, rng: random.Random) -> str:
        return rng.choice(f.closed_quizzes[a_course(who, f, rng)])

    def name_part(f: Fixtures, rng: random.Random) -> str:
        return rng.choice(f.names).split()[rng.randrange(2)][:5].lower()

    def any_course(f: Fixtures, rng: random.Random) -> str:
        return rng.choice(list(f.lessons))

    return [
        # Students.
        ("student: GET /me", 14, student(fixed("/me"))),
        # Internships and jobs: the list (matches are worked out on the first read after a
        # sync, then kept), the jobs tab, and the career profile.
        ("student: GET /opportunities", 4, student(fixed("/opportunities"))),
        ("student: GET /opportunities?tab=jobs", 2, student(fixed("/opportunities"), tab="jobs")),
        (
            "student: GET /opportunities?skill=",
            1,
            student(fixed("/opportunities"), skill=lambda f, r: r.choice(JOB_SKILLS)),
        ),
        ("student: GET /opportunities/profile", 1, student(fixed("/opportunities/profile"))),
        ("student: GET /courses", 8, student(fixed("/courses"))),
        ("student: GET /courses/{id}", 8, student(lambda w, f, r: f"/courses/{a_course(w, f, r)}")),
        (
            "student: GET /lessons/{id}",
            10,
            student(lambda w, f, r: f"/lessons/{r.choice(f.lessons[a_course(w, f, r)])}"),
        ),
        ("student: GET /quizzes", 5, student(fixed("/quizzes"))),
        ("student: GET /leaderboard/quizzes", 3, student(fixed("/leaderboard/quizzes"))),
        (
            "student: GET /leaderboard/quizzes/{id}",
            3,
            student(lambda w, f, r: f"/leaderboard/quizzes/{a_quiz(w, f, r)}"),
        ),
        ("student: GET /leaderboard/toppers", 3, student(fixed("/leaderboard/toppers"))),
        ("student: GET /me/fees", 4, student(fixed("/me/fees"))),
        ("student: GET /me/payments", 2, student(fixed("/me/payments"))),
        ("student: GET /library", 3, student(fixed("/library"))),
        (
            "student: GET /counselling/slots (14 days)",
            4,
            student(fixed("/counselling/slots"), **{"from": _days(0), "to": _days(13)}),
        ),
        ("student: GET /counselling/bookings", 3, student(fixed("/counselling/bookings"))),
        ("student: GET /counselling/trainers", 1, student(fixed("/counselling/trainers"))),
        ("student: GET /counselling/limits", 1, student(fixed("/counselling/limits"))),
        ("student: GET /question-bank/questions", 4, student(fixed("/question-bank/questions"))),
        (
            "student: GET /question-bank/questions?company",
            2,
            student(
                fixed("/question-bank/questions"), company=lambda f, r: r.choice(f.companies)[1]
            ),
        ),
        (
            "student: GET /question-bank/questions?kind&difficulty",
            2,
            student(
                fixed("/question-bank/questions"),
                kind=lambda f, r: r.choice(["aptitude", "technical", "hr", "verbal"]),
                difficulty=lambda f, r: r.choice(["easy", "medium", "hard"]),
            ),
        ),
        (
            "student: GET /question-bank/questions?topic",
            1,
            student(fixed("/question-bank/questions"), topic=lambda f, r: r.choice(f.topics)),
        ),
        (
            "student: GET /question-bank/questions?bookmarked_only",
            1,
            student(fixed("/question-bank/questions"), bookmarked_only="true"),
        ),
        ("student: GET /question-bank/filters", 2, student(fixed("/question-bank/filters"))),
        ("student: GET /question-bank/summary", 2, student(fixed("/question-bank/summary"))),
        ("student: GET /companies", 1, student(fixed("/companies"))),
        (
            "student: GET /companies/{slug}",
            1,
            student(lambda w, f, r: f"/companies/{r.choice(f.companies)[1]}"),
        ),
        ("student: GET /ai/status", 3, student(fixed("/ai/status"))),
        ("student: GET /ai/sessions", 2, student(fixed("/ai/sessions"))),
        (
            "student: GET /ai/sessions/{id}",
            1,
            student(
                lambda w, f, r: (
                    f"/ai/sessions/{r.choice(w.ai_sessions)}" if w.ai_sessions else "/ai/sessions"
                )
            ),
        ),
        # A trainer.
        (
            "trainer: GET /staff/counselling/bookings",
            1,
            staff("trainer", fixed("/staff/counselling/bookings")),
        ),
        (
            "trainer: GET /staff/submissions?status=pending",
            1,
            staff("trainer", fixed("/staff/submissions"), status="pending"),
        ),
        # Admins.
        ("admin: GET /admin/overview", 2, staff("admin", fixed("/admin/overview"))),
        ("admin: GET /admin/students", 2, staff("admin", fixed("/admin/students"))),
        (
            "admin: GET /admin/students?q=name",
            2,
            staff("admin", fixed("/admin/students"), q=name_part),
        ),
        (
            "admin: GET /admin/students?q=email",
            1,
            staff(
                "admin", fixed("/admin/students"), q=lambda f, r: r.choice(f.emails).split("@")[0]
            ),
        ),
        (
            "admin: GET /admin/students?q=phone",
            1,
            staff("admin", fixed("/admin/students"), q=lambda f, r: r.choice(f.phones)[:7]),
        ),
        (
            "admin: GET /admin/students?course&fee_state=due&sort=due",
            1,
            staff(
                "admin", fixed("/admin/students"), course_id=any_course, fee_state="due", sort="due"
            ),
        ),
        (
            "admin: GET /admin/students?status=blocked",
            1,
            staff("admin", fixed("/admin/students"), status="blocked"),
        ),
        (
            "admin: GET /admin/students?sort=name&offset",
            1,
            staff(
                "admin",
                fixed("/admin/students"),
                sort="name",
                offset=lambda f, r: r.randrange(0, 2900, 25),
            ),
        ),
        (
            "admin: GET /admin/students?expiring_within_days",
            1,
            staff("admin", fixed("/admin/students"), expiring_within_days=14),
        ),
        (
            "admin: GET /admin/students/{id}",
            2,
            staff("admin", lambda f, r: f"/admin/students/{r.choice(f.student_ids)}"),
        ),
        ("admin: GET /admin/fees", 2, staff("admin", fixed("/admin/fees"))),
        ("admin: GET /admin/fees?q", 1, staff("admin", fixed("/admin/fees"), q=name_part)),
        (
            "admin: GET /admin/fees?state=due&course",
            1,
            staff("admin", fixed("/admin/fees"), state="due", course_id=any_course),
        ),
        (
            "admin: GET /admin/fees/top-dues",
            1,
            staff("admin", fixed("/admin/fees/top-dues"), limit=10),
        ),
        ("admin: GET /admin/fees/courses", 1, staff("admin", fixed("/admin/fees/courses"))),
        ("admin: GET /admin/fees/expiring", 1, staff("admin", fixed("/admin/fees/expiring"))),
        ("admin: GET /admin/payments", 1, staff("admin", fixed("/admin/payments"))),
        ("admin: GET /admin/audit", 2, staff("admin", fixed("/admin/audit"))),
        (
            "admin: GET /admin/audit (later pages)",
            2,
            staff(
                "admin",
                fixed("/admin/audit"),
                cursor=lambda f, r: r.choice(f.audit_cursors) if f.audit_cursors else None,
            ),
        ),
        (
            "admin: GET /admin/audit?action",
            1,
            staff(
                "admin",
                fixed("/admin/audit"),
                action=lambda f, r: r.choice(
                    ["payment.recorded", "auth.sign_in", "student.updated"]
                ),
            ),
        ),
        (
            "admin: GET /admin/audit?actor_id",
            1,
            staff("admin", fixed("/admin/audit"), actor_id=lambda f, r: r.choice(f.student_ids)),
        ),
        (
            "admin: GET /admin/audit?entity",
            1,
            staff(
                "admin",
                fixed("/admin/audit"),
                entity_type="profile",
                entity_id=lambda f, r: r.choice(f.student_ids),
            ),
        ),
        (
            "admin: GET /admin/counselling/bookings",
            2,
            staff("admin", fixed("/admin/counselling/bookings")),
        ),
        (
            "admin: GET /admin/counselling/bookings?status&trainer",
            1,
            staff(
                "admin",
                fixed("/admin/counselling/bookings"),
                status="completed",
                trainer_id=lambda f, r: r.choice(f.trainers).id,
            ),
        ),
        (
            "admin: GET /staff/question-bank/questions",
            1,
            staff("admin", fixed("/staff/question-bank/questions")),
        ),
        (
            "admin: GET /staff/question-bank/questions?q",
            1,
            staff(
                "admin",
                fixed("/staff/question-bank/questions"),
                q=lambda f, r: r.choice(["train", "average", "yourself", "array", "team"]),
            ),
        ),
        (
            "admin: GET /staff/question-bank/questions?status=draft",
            1,
            staff("admin", fixed("/staff/question-bank/questions"), status="draft"),
        ),
        (
            "admin: GET /staff/question-bank/counts",
            1,
            staff("admin", fixed("/staff/question-bank/counts")),
        ),
        ("admin: GET /admin/outbox", 1, staff("admin", fixed("/admin/outbox"))),
        (
            "admin: GET /admin/opportunities/overview",
            1,
            staff("admin", fixed("/admin/opportunities/overview")),
        ),
        (
            "admin: GET /admin/opportunities/listings",
            1,
            staff("admin", fixed("/admin/opportunities/listings")),
        ),
        (
            "trainer: GET /staff/opportunities/openings",
            1,
            staff("trainer", fixed("/staff/opportunities/openings")),
        ),
        (
            "admin: GET /admin/outbox?status=failed",
            1,
            staff("admin", fixed("/admin/outbox"), status="failed"),
        ),
        ("admin: GET /staff/submissions", 1, staff("admin", fixed("/staff/submissions"))),
        ("admin: GET /staff/quizzes", 1, staff("admin", fixed("/staff/quizzes"))),
        (
            "admin: GET /staff/quizzes/{id}/results",
            1,
            staff(
                "admin",
                lambda f, r: (
                    f"/staff/quizzes/{r.choice(r.choice(list(f.closed_quizzes.values())))}/results"
                ),
            ),
        ),
    ]


@dataclass
class RouteResult:
    times_ms: list[float] = field(default_factory=list)
    errors: int = 0
    statuses: dict[int, int] = field(default_factory=lambda: defaultdict(int))


def percentile(values: list[float], share: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, round(share * (len(ordered) - 1)))]


async def drive(
    client: httpx.AsyncClient,
    fixtures: Fixtures,
    *,
    seconds: float,
    concurrency: int,
    seed_value: int,
    record: bool,
) -> dict[str, RouteResult]:
    plan = scenarios()
    names = [name for name, _, _ in plan]
    # Thousands of students, a handful of staff: about nine calls in ten are a student's.
    weights = [weight * (4 if name.startswith("student") else 1) for name, weight, _ in plan]
    builders = {name: build for name, _, build in plan}
    results: dict[str, RouteResult] = defaultdict(RouteResult)
    deadline = time.perf_counter() + seconds

    async def worker(number: int) -> None:
        rng = random.Random(seed_value * 1000 + number)  # noqa: S311 - not for security
        while time.perf_counter() < deadline:
            name = rng.choices(names, weights)[0]
            who, path, params = builders[name](fixtures, rng)
            started = time.perf_counter()
            try:
                response = await client.get(f"/api/v1{path}", params=params, headers=who.headers)
                status = response.status_code
            except httpx.HTTPError:
                status = 599
            took = (time.perf_counter() - started) * 1000
            if record:
                result = results[name]
                result.times_ms.append(took)
                result.statuses[status] += 1
                if status >= 400:
                    result.errors += 1

    await asyncio.gather(*(worker(n) for n in range(concurrency)))
    return results


async def collect_audit_cursors(client: httpx.AsyncClient, fixtures: Fixtures) -> None:
    """Walk some pages of the audit log so later pages can be asked for directly."""
    admin = fixtures.admins[0]
    cursor: str | None = None
    for _ in range(40):
        params = {"cursor": cursor} if cursor else {}
        response = await client.get("/api/v1/admin/audit", params=params, headers=admin.headers)
        cursor = response.json().get("next_cursor") if response.status_code == 200 else None
        if not cursor:
            break
        fixtures.audit_cursors.append(cursor)


# --- Reports ------------------------------------------------------------------


def route_table(results: dict[str, RouteResult], order: list[str]) -> list[dict[str, Any]]:
    rows = []
    for name in order:
        result = results.get(name)
        if result is None or not result.times_ms:
            rows.append({"route": name, "count": 0})
            continue
        rows.append(
            {
                "route": name,
                "count": len(result.times_ms),
                "p50_ms": round(percentile(result.times_ms, 0.50), 1),
                "p95_ms": round(percentile(result.times_ms, 0.95), 1),
                "p99_ms": round(percentile(result.times_ms, 0.99), 1),
                "mean_ms": round(statistics.fmean(result.times_ms), 1),
                "errors": result.errors,
                "statuses": dict(result.statuses),
            }
        )
    return rows


def print_routes(rows: list[dict[str, Any]]) -> None:
    print("\n| Route | Calls | p50 ms | p95 ms | p99 ms | Errors |")
    print("| --- | ---: | ---: | ---: | ---: | ---: |")
    for row in rows:
        if not row["count"]:
            print(f"| {row['route']} | 0 | | | | |")
            continue
        print(
            f"| {row['route']} | {row['count']} | {row['p50_ms']} | {row['p95_ms']} | "
            f"{row['p99_ms']} | {row['errors']} |"
        )


def statement_rows(timer: SqlTimer, key: str, limit: int) -> list[dict[str, Any]]:
    return [
        {
            "calls": s.count,
            "total_ms": round(s.total_ms, 1),
            "mean_ms": round(s.total_ms / s.count, 2),
            "max_ms": round(s.max_ms, 1),
            "sql": q,
        }
        for q, s in timer.top(key, limit)
    ]


def print_statements(title: str, rows: list[dict[str, Any]]) -> None:
    print(f"\n{title}\n")
    print("| Calls | Total ms | Mean ms | Max ms | Statement |")
    print("| ---: | ---: | ---: | ---: | --- |")
    for row in rows:
        sql = row["sql"] if len(row["sql"]) <= 110 else row["sql"][:107] + "..."
        print(
            f"| {row['calls']} | {row['total_ms']} | {row['mean_ms']} | {row['max_ms']} | "
            f"`{sql.replace('|', '/')}` |"
        )


async def explain_statement(
    conn: asyncpg.Connection[Any], query: str, statement: Statement, options: str
) -> list[asyncpg.Record]:
    """EXPLAIN one recorded statement with the arguments and the caller it was sent with.

    `conn` is a connection as the API's database role. The statement runs
    inside a transaction that is rolled back.
    """
    transaction = conn.transaction()
    await transaction.start()
    try:
        if statement.sample_caller:
            await conn.execute(
                "select set_config('app.user_id', $1::uuid::text, true), "
                "set_config('app.session_id', $2::uuid::text, true)",
                *statement.sample_caller,
            )
        rows: list[asyncpg.Record] = await conn.fetch(
            f"explain ({options}) {query}", *statement.sample_args
        )
        return rows
    finally:
        await transaction.rollback()


async def explain_top(api_dsn: str, timer: SqlTimer, limit: int) -> list[dict[str, Any]]:
    """EXPLAIN (ANALYZE, BUFFERS) for the statements that took the most time."""
    chosen: dict[str, Statement] = {}
    for key in ("total", "mean"):
        for query, statement in timer.top(key, limit * 3):
            if query.split(" ", 1)[0].lower() in {"select", "with"} and len(chosen) < limit * 2:
                chosen.setdefault(query, statement)
    plans = []
    conn = await asyncpg.connect(api_dsn, statement_cache_size=0)
    try:
        await _init_connection(conn)
        for query, statement in chosen.items():
            try:
                rows = await explain_statement(conn, query, statement, "analyze, buffers")
                plan = "\n".join(r[0] for r in rows)
            except (asyncpg.PostgresError, asyncpg.InterfaceError) as exc:
                plan = f"could not explain: {type(exc).__name__}: {exc}"
            plans.append(
                {
                    "sql": query,
                    "calls": statement.count,
                    "mean_ms": round(statement.total_ms / statement.count, 2),
                    "args": [str(a)[:80] for a in statement.sample_args],
                    "plan": plan,
                }
            )
    finally:
        await conn.close()
    return plans


# --- Running ------------------------------------------------------------------


async def prepare_database(
    admin_url: str, without: list[str], extra_sql: list[tuple[str, str]]
) -> tuple[str, str, str]:
    """A new database with the migrations. Returns (name, owner DSN, API DSN)."""
    require_local(admin_url)
    name = f"wingz_load_{uuid.uuid4().hex[:10]}"
    root = await asyncpg.connect(admin_url)
    try:
        await root.execute(f'create database "{name}"')
    finally:
        await root.close()
    owner = urlsplit(admin_url)
    owner_dsn = derive_dsn(
        admin_url, user=owner.username or "postgres", password=owner.password or "", database=name
    )
    conn = await asyncpg.connect(owner_dsn)
    try:
        await conn.execute(STUB.read_text())
        for migration in sorted(MIGRATIONS.glob("*.sql")):
            if any(part in migration.name for part in without):
                print(f"  left out {migration.name}")
                continue
            await conn.execute(migration.read_text())
        for label, sql in extra_sql:
            # A change being tried out before it becomes a migration.
            await conn.execute(sql)
            print(f"  applied {label}")
        await conn.execute(f"alter role wingz_api with login password '{API_ROLE_PASSWORD}'")
    finally:
        await conn.close()
    api_dsn = derive_dsn(admin_url, user="wingz_api", password=API_ROLE_PASSWORD, database=name)
    return name, owner_dsn, api_dsn


def api_settings(api_dsn: str, pool: int) -> Settings:
    require_local(api_dsn)
    return Settings(
        _env_file=None,
        environment="test",
        log_level="ERROR",
        database_url=api_dsn,
        db_pool_max=pool,
        # As in production behind Supabase's transaction pooler: no statement cache.
        db_statement_cache_size=0,
        supabase_url=SUPABASE_URL,
        supabase_secret_key="load-test",
        supabase_jwt_secret=JWT_SECRET,
        media_signing_key=hashlib.sha256(b"load-test").hexdigest(),
        ai_provider="fake",
        rate_limit_ip_per_minute=10_000_000,
        rate_limit_user_per_minute=10_000_000,
        rate_limit_sensitive_per_minute=10_000_000,
    )


async def run(args: argparse.Namespace) -> dict[str, Any]:
    server = None
    data_dir = None
    admin_url: str = args.admin_url or ""
    if not admin_url:
        import pgserver  # noqa: PLC0415 - only when no server was given

        data_dir = tempfile.mkdtemp(prefix="wingz-load-")
        server = pgserver.get_server(data_dir)  # type: ignore[attr-defined]
        admin_url = server.get_uri()
    require_local(admin_url)

    name = ""
    timer = SqlTimer()
    try:
        print("Preparing the database...", flush=True)
        name, owner_dsn, api_dsn = await prepare_database(admin_url, args.without, args.extra_sql)
        owner = await asyncpg.connect(owner_dsn, command_timeout=600)
        try:
            version = await owner.fetchval("show server_version")
            counts = await seed(owner)
            fixtures = await load_fixtures(owner)
        finally:
            await owner.close()

        app = create_app(api_settings(api_dsn, args.pool))
        timer.install()
        async with app.router.lifespan_context(app):
            transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
            async with httpx.AsyncClient(
                transport=transport, base_url="http://api.test", timeout=60
            ) as client:
                await collect_audit_cursors(client, fixtures)
                print(f"Warming up for {args.warmup}s...", flush=True)
                await drive(
                    client, fixtures, seconds=args.warmup, concurrency=args.concurrency,
                    seed_value=args.seed + 1, record=False,
                )  # fmt: skip
                print(
                    f"Measuring for {args.seconds}s at {args.concurrency} at a time...", flush=True
                )
                timer.recording = True
                started = time.perf_counter()
                results = await drive(
                    client, fixtures, seconds=args.seconds, concurrency=args.concurrency,
                    seed_value=args.seed, record=True,
                )  # fmt: skip
                elapsed = time.perf_counter() - started
                timer.recording = False
        timer.uninstall()

        order = [n for n, _, _ in scenarios()]
        routes = route_table(results, order)
        every = [t for r in results.values() for t in r.times_ms]
        report: dict[str, Any] = {
            "postgres": version,
            "machine": f"{platform.machine()} {platform.system()} {platform.release()}",
            "python": platform.python_version(),
            "concurrency": args.concurrency,
            "pool": args.pool,
            "seconds": round(elapsed, 1),
            "left_out": args.without,
            "extra_sql": [label for label, _ in args.extra_sql],
            "rows": counts,
            "requests": len(every),
            "requests_per_second": round(len(every) / elapsed, 1),
            "errors": sum(r.errors for r in results.values()),
            "overall": {
                "p50_ms": round(percentile(every, 0.5), 1),
                "p95_ms": round(percentile(every, 0.95), 1),
                "p99_ms": round(percentile(every, 0.99), 1),
            },
            "routes": routes,
            "sql_by_total": statement_rows(timer, "total", 15),
            "sql_by_mean": statement_rows(timer, "mean", 15),
        }

        print(f"\nPostgres {version}; rows: {json.dumps(counts)}")
        print(
            f"\n{report['requests']} requests in {report['seconds']}s "
            f"({report['requests_per_second']}/s), {report['errors']} errors; "
            f"overall p50 {report['overall']['p50_ms']} ms, p95 {report['overall']['p95_ms']} ms, "
            f"p99 {report['overall']['p99_ms']} ms"
        )
        print_routes(routes)
        print_statements("SQL statements by total time", report["sql_by_total"])
        print_statements("SQL statements by mean time (5 calls or more)", report["sql_by_mean"])

        if args.explain:
            report["plans"] = await explain_top(api_dsn, timer, args.explain)
            for plan in report["plans"]:
                print(f"\n-- {plan['calls']} calls, mean {plan['mean_ms']} ms\n{plan['sql']}")
                print(f"-- with {plan['args']}\n{plan['plan']}")
        if args.keep:
            print(f"\nKept the database. Owner connection: {owner_dsn}")
        return report
    finally:
        timer.uninstall()
        if name and not args.keep:
            root = await asyncpg.connect(admin_url)
            try:
                await root.execute(f'drop database if exists "{name}" with (force)')
            finally:
                await root.close()
        if server is not None:
            server.cleanup()
        if data_dir is not None:
            shutil.rmtree(data_dir, ignore_errors=True)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("--seconds", type=float, default=75, help="how long to measure")
    parser.add_argument("--warmup", type=float, default=5, help="unmeasured seconds first")
    parser.add_argument("--concurrency", type=int, default=20, help="calls in flight at once")
    parser.add_argument("--pool", type=int, default=10, help="database connections (DB_POOL_MAX)")
    parser.add_argument("--seed", type=int, default=7, help="makes a run repeatable")
    parser.add_argument(
        "--without",
        action="append",
        default=[],
        metavar="NAME",
        help="leave out migrations whose file name contains NAME (for a before/after comparison)",
    )
    parser.add_argument(
        "--extra-sql",
        action="append",
        default=[],
        metavar="FILE",
        help="apply this SQL file after the migrations (to try a change before writing it up)",
    )
    parser.add_argument(
        "--explain", type=int, default=0, metavar="N", help="EXPLAIN the N slowest statements"
    )
    parser.add_argument("--out", help="also write the report to this JSON file")
    parser.add_argument(
        "--keep", action="store_true", help="keep the database afterwards (needs --admin-url)"
    )
    parser.add_argument(
        "--admin-url",
        help="superuser URL of a Postgres on this machine, instead of starting a temporary one",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.admin_url:
        require_local(args.admin_url)
        if "supabase" in args.admin_url.lower():
            raise SystemExit("Refusing to run against anything that names Supabase.")
    if args.keep and not args.admin_url:
        raise SystemExit("--keep needs --admin-url: the temporary server is removed at the end.")
    args.extra_sql = [(Path(p).name, Path(p).read_text()) for p in args.extra_sql]
    report = asyncio.run(run(args))
    if args.out:
        Path(args.out).write_text(json.dumps(report, indent=2, default=str))
        print(f"\nWrote {args.out}")
    return 1 if report["errors"] else 0


if __name__ == "__main__":
    sys.exit(main())
