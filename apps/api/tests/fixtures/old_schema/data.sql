-- A small copy of "old data" for the migration tests. Every person here is
-- invented. Ids are fixed so tests can name rows:
--   students   00000000-0000-4000-8000-0000000000NN
--   payments   00000000-0000-4000-8000-0000000001NN
--   content    00000000-0000-4000-8000-0000000002NN
--   submissions 00000000-0000-4000-8000-0000000003NN
--   library    00000000-0000-4000-8000-0000000004NN
-- Each "bad" row is marked with the reason the migration must report.

insert into auth.users (id, email, encrypted_password) values
  ('00000000-0000-4000-8000-000000000001', 'student1@example.test', '$2a$10$old-hash-must-never-be-copied-01'),
  ('00000000-0000-4000-8000-000000000002', 'Student2@Example.test', '$2a$10$old-hash-must-never-be-copied-02'),
  ('00000000-0000-4000-8000-000000000003', 'student3@example.test', '$2a$10$old-hash-must-never-be-copied-03'),
  ('00000000-0000-4000-8000-000000000004', null,                    '$2a$10$old-hash-must-never-be-copied-04'),
  ('00000000-0000-4000-8000-000000000005', 'dup@example.test',      '$2a$10$old-hash-must-never-be-copied-05'),
  ('00000000-0000-4000-8000-000000000006', 'dup2@example.test',     '$2a$10$old-hash-must-never-be-copied-06'),
  ('00000000-0000-4000-8000-000000000007', 'student7@example.test', '$2a$10$old-hash-must-never-be-copied-07'),
  ('00000000-0000-4000-8000-000000000008', 'student8@example.test', '$2a$10$old-hash-must-never-be-copied-08'),
  ('00000000-0000-4000-8000-000000000009', 'student9@example.test', '$2a$10$old-hash-must-never-be-copied-09'),
  ('00000000-0000-4000-8000-000000000010', 'admin1@example.test',   '$2a$10$old-hash-must-never-be-copied-10'),
  ('00000000-0000-4000-8000-000000000011', 'student11@example.test','$2a$10$old-hash-must-never-be-copied-11'),
  ('00000000-0000-4000-8000-000000000012', 'student12@example.test','$2a$10$old-hash-must-never-be-copied-12');

insert into public.students
  (id, full_name, email, phone, status, access_till, next_due_date, course, total_fee, created_at) values
  -- good: two courses, three payments
  ('00000000-0000-4000-8000-000000000001', 'Student One', 'student1@example.test', '9000000001', 'active', '2027-06-30', '2027-01-15', 'Spoken English, Campus Placement', 20000, '2026-06-01 10:00+05:30'),
  -- good: email in mixed case, expired with an end date in the past, fee 0
  ('00000000-0000-4000-8000-000000000002', 'Student Two', 'Student2@Example.test', '90000 00002', 'expired', '2026-09-30', null, 'Verbal Ability', 0, '2026-03-01 10:00+05:30'),
  -- good: blocked
  ('00000000-0000-4000-8000-000000000003', 'Student Three', 'student3@example.test', '9000000003', 'blocked', '2027-03-31', null, 'IELTS Preparation', 15000, '2026-07-10 10:00+05:30'),
  -- BAD missing_email
  ('00000000-0000-4000-8000-000000000004', 'Student Four', null, '9000000004', 'active', null, null, 'Communication', 5000, '2026-07-11 10:00+05:30'),
  -- BAD duplicate_email (the same address twice, in different case)
  ('00000000-0000-4000-8000-000000000005', 'Student Five', 'dup@example.test', '9000000005', 'active', null, null, 'Communication', 5000, '2026-07-12 10:00+05:30'),
  ('00000000-0000-4000-8000-000000000006', 'Student Six', 'DUP@example.test', '9000000006', 'active', null, null, 'Communication', 5000, '2026-07-13 10:00+05:30'),
  -- good, with a WARNING duplicate_phone: two students share one phone
  ('00000000-0000-4000-8000-000000000007', 'Student Seven', 'student7@example.test', '9000000007', 'active', '2027-02-28', null, 'Communication', 6000, '2026-08-01 10:00+05:30'),
  ('00000000-0000-4000-8000-000000000008', 'Student Eight', 'student8@example.test', '9000000007', 'expired', null, null, 'Communication', 6000, '2026-08-02 10:00+05:30'),
  -- BAD no_auth_user: no sign-in account is made for this one in the tests
  ('00000000-0000-4000-8000-000000000009', 'Student Nine', 'student9@example.test', '9000000009', 'active', null, null, 'Spoken English', 8000, '2026-08-03 10:00+05:30'),
  -- BAD is_admin_account: admins also had a students row in the old app
  ('00000000-0000-4000-8000-000000000010', 'Admin One', 'admin1@example.test', '9000000010', 'active', null, null, null, 0, '2026-01-01 10:00+05:30'),
  -- good, with a WARNING phone_not_migrated (too short for the new schema)
  ('00000000-0000-4000-8000-000000000011', 'Student Eleven', 'student11@example.test', '123', 'active', null, null, 'Verbal Ability', 4000, '2026-08-05 10:00+05:30'),
  -- good student whose only enrollment is to a course that no longer exists
  ('00000000-0000-4000-8000-000000000012', 'Student Twelve', 'student12@example.test', '9000000012', 'active', null, null, 'German', 3000, '2026-08-06 10:00+05:30');

insert into public.admins (user_id) values ('00000000-0000-4000-8000-000000000010');

insert into public.enrollments (student_id, course, fee) values
  ('00000000-0000-4000-8000-000000000001', 'spoken-english', 8000),
  ('00000000-0000-4000-8000-000000000001', 'campus-placement', 12000),
  ('00000000-0000-4000-8000-000000000002', 'verbal-ability', 0),
  ('00000000-0000-4000-8000-000000000003', 'ielts-preparation', 15000),
  ('00000000-0000-4000-8000-000000000004', 'communication', 5000),      -- BAD student_not_migrated
  ('00000000-0000-4000-8000-000000000005', 'communication', 5000),      -- BAD student_not_migrated
  ('00000000-0000-4000-8000-000000000007', 'communication', 6000),
  ('00000000-0000-4000-8000-000000000007', 'verbal-ability', -500),     -- BAD negative_fee
  ('00000000-0000-4000-8000-000000000008', 'communication', 6000),      -- WARNING expired_without_end_date
  ('00000000-0000-4000-8000-000000000009', 'spoken-english', 8000),     -- BAD student_not_migrated
  ('00000000-0000-4000-8000-000000000011', 'verbal-ability', 4000),
  ('00000000-0000-4000-8000-000000000012', 'german', 3000),             -- BAD unknown_course
  ('00000000-0000-4000-8000-000000000099', 'spoken-english', 1000);     -- BAD unknown_student

insert into public.payments (id, student_id, amount, course, mode, paid_on, note) values
  ('00000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-000000000001', 3000, 'spoken-english', 'UPI', '2026-06-02', 'First instalment'),
  ('00000000-0000-4000-8000-000000000102', '00000000-0000-4000-8000-000000000001', 5000.50, null, 'Cash', '2026-07-02', null),
  ('00000000-0000-4000-8000-000000000103', '00000000-0000-4000-8000-000000000001', 4000, 'campus-placement', 'Bank Transfer', '2026-08-02', 'NEFT'),
  ('00000000-0000-4000-8000-000000000104', '00000000-0000-4000-8000-000000000003', 15000, 'ielts-preparation', 'Card', '2026-07-10', null),
  ('00000000-0000-4000-8000-000000000105', '00000000-0000-4000-8000-000000000099', 2000, null, 'UPI', '2026-07-10', null),               -- BAD unknown_student
  ('00000000-0000-4000-8000-000000000106', '00000000-0000-4000-8000-000000000001', -100, null, 'Cash', '2026-07-11', 'refund?'),         -- BAD non_positive_amount
  ('00000000-0000-4000-8000-000000000107', '00000000-0000-4000-8000-000000000001', 0, null, 'Cash', '2026-07-12', null),                 -- BAD non_positive_amount
  ('00000000-0000-4000-8000-000000000108', '00000000-0000-4000-8000-000000000007', 1000, null, 'UPI', '2099-01-01', null),               -- BAD bad_date (in the future)
  ('00000000-0000-4000-8000-000000000109', '00000000-0000-4000-8000-000000000007', 1000, null, 'UPI', '0202-08-01', null),               -- BAD bad_date (year 202)
  ('00000000-0000-4000-8000-000000000110', '00000000-0000-4000-8000-000000000007', 2500, 'communication', 'Cheque', '2026-08-03', 'no. 4411'), -- WARNING mode_mapped_to_other
  ('00000000-0000-4000-8000-000000000111', '00000000-0000-4000-8000-000000000007', 500, 'ielts-preparation', 'UPI', '2026-08-04', null), -- WARNING course_without_enrollment
  ('00000000-0000-4000-8000-000000000112', '00000000-0000-4000-8000-000000000004', 5000, 'communication', 'Cash', '2026-07-11', null),   -- BAD student_not_migrated
  ('00000000-0000-4000-8000-000000000113', '00000000-0000-4000-8000-000000000011', 999.999, null, 'UPI', '2026-08-06', null);            -- BAD bad_amount (fractions of a paisa)

insert into public.content (id, course, page_path, level, title, body, file_url, file_path, file_name, sort_order, published) values
  ('00000000-0000-4000-8000-000000000201', 'spoken-english', '/spoken-english/tenses', 'Basic', 'Simple present', E'# Simple present\n- I walk\n- She walks', null, null, null, 1, true),
  ('00000000-0000-4000-8000-000000000202', 'spoken-english', '/spoken-english/tenses', 'Basic', 'Watch: tenses in ten minutes', null, 'https://www.youtube.com/watch?v=example', null, null, 2, true),
  ('00000000-0000-4000-8000-000000000203', 'spoken-english', '/spoken-english/tenses', 'Intermediate', 'Tenses worksheet', 'Print and fill in.', null, 'spoken-english/1766000000000-tenses-worksheet.pdf', 'tenses worksheet.pdf', 1, true),
  ('00000000-0000-4000-8000-000000000204', 'campus-placement', '/campus-placement/hr', 'Advanced', 'HR round: salary questions', 'Draft notes.', null, null, null, 0, false),
  ('00000000-0000-4000-8000-000000000205', 'german', '/german/verbs', 'Basic', 'Verbs', 'Old course.', null, null, null, 0, true),                     -- BAD unknown_topic
  ('00000000-0000-4000-8000-000000000206', 'communication', '/communication/tips', 'Expert', 'Tips for experts', 'x', null, null, null, 0, true),     -- BAD unknown_level
  ('00000000-0000-4000-8000-000000000207', 'communication', '/communication/tips', 'Basic', 'An old link', 'See the link.', 'http://example.test/tips', null, null, 3, true), -- WARNING link_not_https
  ('00000000-0000-4000-8000-000000000208', 'communication', '/communication/tips', 'Basic', '   ', 'No title.', null, null, null, 4, true);            -- BAD bad_title

insert into public.library_items (id, kind, title, url, description, author, published, created_at) values
  ('00000000-0000-4000-8000-000000000401', 'article', 'How to read faster', 'https://example.test/read-faster', 'A short piece.', 'A. Writer', true, '2026-05-01 09:00+05:30'),
  ('00000000-0000-4000-8000-000000000402', 'novel', 'A hidden novel', 'https://example.test/novel', null, null, false, '2026-05-02 09:00+05:30'),
  ('00000000-0000-4000-8000-000000000403', 'youtube', 'An old channel', 'http://example.test/channel', null, null, true, '2026-05-03 09:00+05:30'),   -- BAD link_not_https
  ('00000000-0000-4000-8000-000000000404', 'podcast', 'A podcast', 'https://example.test/podcast', null, null, true, '2026-05-04 09:00+05:30');       -- BAD unknown_kind

insert into public.quizzes (id, title, course, level, starts_at, ends_at, duration_minutes, published) values
  (1, 'Week 1: tenses', 'spoken-english', 'Basic', '2026-11-01 18:00+05:30', '2026-11-01 21:00+05:30', 20, true),
  (2, 'German quiz', 'german', 'Basic', '2026-11-08 18:00+05:30', '2026-11-08 21:00+05:30', 20, true),              -- BAD unknown_course
  (3, 'Backwards quiz', 'communication', 'Basic', '2026-11-15 21:00+05:30', '2026-11-15 18:00+05:30', 20, true),    -- BAD bad_date (ends before it starts)
  (4, 'Week 4: idioms', 'verbal-ability', 'Intermediate', '2026-11-22 18:00+05:30', '2026-11-22 21:00+05:30', 15, true),
  (5, 'All day quiz', 'communication', 'Basic', '2026-11-29 08:00+05:30', '2026-11-29 21:00+05:30', 600, false);   -- BAD bad_duration

insert into public.quiz_questions (id, quiz_id, position, question, options, correct_index) values
  (11, 1, 1, 'She ___ to school every day.', '["go", "goes", "going", "gone"]', 1),
  (12, 1, 2, 'They ___ playing now.', '["is", "am", "are", "be"]', 2),
  (13, 1, 3, 'I ___ him yesterday.', '["see", "saw", "seen", "seeing"]', 1),
  (21, 2, 1, 'Der, die oder das?', '["der", "die", "das", "den"]', 0),                 -- BAD quiz_not_migrated
  (41, 4, 1, '"Break the ice" means:', '["start a conversation", "break something", "feel cold", "leave"]', 0),
  (42, 4, 2, '"Once in a blue moon" means:', '["often", "rarely", "at night", "never"]', 7),   -- BAD unknown_answer
  (43, 4, 3, 'Only one option here', '["only"]', 0),                                   -- BAD bad_options
  (44, 4, 1, 'A second question at position 1', '["a", "b", "c", "d"]', 0),            -- BAD duplicate_position
  (91, 9, 1, 'A question of a quiz that does not exist', '["a", "b", "c", "d"]', 0);   -- BAD unknown_quiz

insert into public.quiz_attempts (id, quiz_id, student_id, started_at, submitted_at, score, total, time_seconds) values
  (101, 1, '00000000-0000-4000-8000-000000000001', '2026-11-01 18:05+05:30', '2026-11-01 18:17+05:30', 2, 3, 720),
  (102, 1, '00000000-0000-4000-8000-000000000003', '2026-11-01 18:10+05:30', '2026-11-01 18:15+05:30', 3, 3, 300),
  (103, 1, '00000000-0000-4000-8000-000000000007', '2026-11-01 19:00+05:30', null, null, null, null),               -- WARNING not_submitted
  (104, 1, '00000000-0000-4000-8000-000000000004', '2026-11-01 18:20+05:30', '2026-11-01 18:30+05:30', 1, 3, 600),  -- BAD student_not_migrated
  (105, 1, '00000000-0000-4000-8000-000000000099', '2026-11-01 18:20+05:30', '2026-11-01 18:30+05:30', 1, 3, 600),  -- BAD unknown_student
  (106, 2, '00000000-0000-4000-8000-000000000001', '2026-11-08 18:05+05:30', '2026-11-08 18:10+05:30', 1, 1, 300),  -- BAD quiz_not_migrated
  (107, 4, '00000000-0000-4000-8000-000000000011', '2026-11-22 18:05+05:30', '2026-11-22 18:12+05:30', 5, 2, 420),  -- BAD bad_score (above the total)
  (108, 4, '00000000-0000-4000-8000-000000000002', '2026-11-22 18:05+05:30', '2026-11-22 18:14+05:30', 2, 3, 540);

insert into public.submissions (id, student_id, kind, file_path, file_name, url, status, feedback, reviewed_at, created_at) values
  ('00000000-0000-4000-8000-000000000301', '00000000-0000-4000-8000-000000000001', 'resume', '00000000-0000-4000-8000-000000000001/1766000000001-Student_One_Resume.pdf', 'Student One Resume.pdf', null, 'reviewed', 'Add your projects above your education.', '2026-10-03 12:00+05:30', '2026-10-01 12:00+05:30'),
  ('00000000-0000-4000-8000-000000000302', '00000000-0000-4000-8000-000000000001', 'linkedin', null, null, 'https://www.linkedin.com/in/student-one-example', 'pending', null, null, '2026-10-05 12:00+05:30'),
  ('00000000-0000-4000-8000-000000000303', '00000000-0000-4000-8000-000000000003', 'linkedin', null, null, 'http://linkedin.com/in/student-three', 'pending', null, null, '2026-10-06 12:00+05:30'),      -- BAD bad_linkedin_url (http)
  ('00000000-0000-4000-8000-000000000304', '00000000-0000-4000-8000-000000000002', 'linkedin', null, null, 'https://example.test/me', 'pending', null, null, '2026-10-07 12:00+05:30'),                   -- BAD bad_linkedin_url (not LinkedIn)
  ('00000000-0000-4000-8000-000000000305', '00000000-0000-4000-8000-000000000003', 'resume', null, null, null, 'pending', null, null, '2026-10-08 12:00+05:30'),                                        -- BAD missing_file
  ('00000000-0000-4000-8000-000000000306', '00000000-0000-4000-8000-000000000003', 'portfolio', null, null, 'https://example.test/portfolio', 'pending', null, null, '2026-10-09 12:00+05:30'),          -- BAD unknown_kind
  ('00000000-0000-4000-8000-000000000307', '00000000-0000-4000-8000-000000000099', 'linkedin', null, null, 'https://www.linkedin.com/in/nobody', 'pending', null, null, '2026-10-10 12:00+05:30'),       -- BAD unknown_student
  ('00000000-0000-4000-8000-000000000308', '00000000-0000-4000-8000-000000000007', 'resume', '00000000-0000-4000-8000-000000000007/1766000000002-cv.docx', 'cv.docx', null, 'pending', null, null, '2026-10-11 12:00+05:30');

insert into public.student_devices (student_id, device_id, label) values
  ('00000000-0000-4000-8000-000000000001', 'device-aaaa', 'Chrome on Windows');
