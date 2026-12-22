-- Reference data: the five courses and their modules (moved out of the old
-- src/data/pages.js) and the default feature access settings.
-- Safe to run more than once.

insert into app.courses (slug, title, description, icon, sort_order, is_published) values
  ('spoken-english', 'Spoken English', 'Build strong grammar and speak English with confidence.', '🗣️', 10, true),
  ('communication', 'Communication', 'Speak with confidence: extempore, GD, notes and tips.', '🎤', 20, true),
  ('verbal-ability', 'Verbal Ability', 'Build vocabulary and crack verbal ability questions.', '🔤', 30, true),
  ('campus-placement', 'Campus Placement', 'Interview preparation, resume and LinkedIn for placements.', '💼', 40, true),
  ('ielts-preparation', 'IELTS Preparation', 'Prepare for all four IELTS modules with practice and strategies.', '🌍', 50, true)
on conflict (slug) do nothing;

insert into app.course_modules (course_id, slug, title, description, icon, sort_order, is_published)
select c.id, m.slug, m.title, m.description, m.icon, m.sort_order, true
from (values
  ('spoken-english', 'tenses', 'Tenses', 'Present, past and future tenses with rules and examples.', '⏳', 10),
  ('spoken-english', 'prepositions', 'Prepositions', 'Prepositions of time, place and direction.', '📍', 20),
  ('spoken-english', 'pronouns', 'Pronouns', 'Types of pronouns and how to use them correctly.', '👤', 30),
  ('spoken-english', 'conjunctions', 'Conjunctions', 'Join words and sentences smoothly.', '🔗', 40),
  ('spoken-english', 'modals', 'Modals', 'Can, could, may, might, must, should and more.', '🔑', 50),

  ('communication', 'extempore', 'Extempore', 'Topics and structure for speaking on the spot.', '🗣️', 10),
  ('communication', 'gd-topics', 'GD Topics', 'Latest and evergreen group discussion topics.', '💬', 20),
  ('communication', 'gd-bank', 'GD Knowledge Bank', 'Facts, data and points to strengthen your GD.', '🏦', 30),
  ('communication', 'guidelines', 'Notes & Guidelines', 'Notes and guidelines for better communication.', '📝', 40),
  ('communication', 'tips', 'Tips', 'Quick tips to improve speaking and confidence.', '💡', 50),

  ('verbal-ability', 'vocab', 'Vocab', 'Words, meanings, synonyms and antonyms.', '📖', 10),
  ('verbal-ability', 'para-jumbles', 'Para Jumbles', 'Arrange sentences in the correct order.', '🧩', 20),
  ('verbal-ability', 'para-summary', 'Para Summary', 'Pick the best summary of a paragraph.', '✍️', 30),
  ('verbal-ability', 'reading-comprehension', 'Reading Comprehension', 'Passages with questions to practise.', '📚', 40),
  ('verbal-ability', 'idioms', 'Idioms & Phrases', 'Common idioms and phrases with meanings.', '💭', 50),
  ('verbal-ability', 'spotting-errors', 'Spotting Errors', 'Find the error in the sentence.', '🔍', 60),

  ('campus-placement', 'questions', 'Interview Questions', 'Commonly asked interview questions.', '❓', 10),
  ('campus-placement', 'preparation', 'Interview Preparation', 'How to prepare before the interview.', '🎯', 20),
  ('campus-placement', 'hr', 'HR Round', 'HR questions and how to answer them.', '🤝', 30),
  ('campus-placement', 'mr', 'MR Round', 'Managerial round questions and tips.', '👔', 40),
  ('campus-placement', 'technical', 'Technical Round', 'Technical round questions and topics.', '⚙️', 50),
  ('campus-placement', 'resume', 'Resume Preparation', 'Build a strong resume step by step.', '📄', 60),
  ('campus-placement', 'linkedin', 'LinkedIn Building', 'Create a LinkedIn profile that recruiters notice.', '🔗', 70),

  ('ielts-preparation', 'listening', 'Listening', 'Listening practice, question types and tips.', '🎧', 10),
  ('ielts-preparation', 'reading', 'Reading', 'Reading passages and question strategies.', '📖', 20),
  ('ielts-preparation', 'writing-task-1', 'Writing Task 1', 'Describe graphs, charts, maps and processes.', '📊', 30),
  ('ielts-preparation', 'writing-task-2', 'Writing Task 2', 'Essay structures, topics and sample answers.', '✍️', 40),
  ('ielts-preparation', 'speaking', 'Speaking', 'Speaking parts 1, 2 and 3 with sample questions.', '🎤', 50),
  ('ielts-preparation', 'vocabulary', 'IELTS Vocabulary', 'Topic-wise vocabulary and useful phrases.', '🔤', 60),
  ('ielts-preparation', 'strategies', 'Strategies & Tips', 'Time management and band score tips.', '💡', 70)
) as m (course_slug, slug, title, description, icon, sort_order)
join app.courses c on c.slug = m.course_slug
on conflict (course_id, slug) do nothing;

insert into app.feature_access (feature_key, title, mode, sort_order) values
  ('courses', 'My courses', 'enrolled', 10),
  ('library', 'Library', 'all_users', 20),
  ('quiz', 'Weekly quiz', 'enrolled', 30),
  ('leaderboard', 'Leaderboard', 'enrolled', 40),
  ('resume_review', 'Resume review', 'courses', 50),
  ('linkedin_review', 'LinkedIn review', 'courses', 60),
  ('fees', 'Fees and payments', 'enrolled', 70),
  ('counselling', 'Counselling sessions', 'coming_soon', 80),
  ('companies', 'Company guides', 'coming_soon', 90),
  ('question_bank', 'Question bank', 'coming_soon', 100),
  ('ai_practice', 'AI practice', 'coming_soon', 110)
on conflict (feature_key) do nothing;

insert into app.feature_access_courses (feature_key, course_id)
select f.feature_key, c.id
from (values ('resume_review'), ('linkedin_review')) as f (feature_key)
join app.courses c on c.slug = 'campus-placement'
on conflict do nothing;
