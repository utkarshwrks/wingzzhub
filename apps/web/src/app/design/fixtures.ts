import type { CourseCard, Dashboard, Me, Overview, StudentSummary } from "@/lib/api/server";

/** Made-up data for the design preview pages. Never used by real pages. */

const course = (
  n: number,
  slug: string,
  title: string,
  description: string,
  icon: string,
  modules: number,
  has: boolean,
): CourseCard => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  slug,
  title,
  description,
  icon,
  module_count: modules,
  has_access: has,
  total_lessons: has ? 24 : null,
  completed_lessons: has ? 9 : null,
  progress_percent: has ? 37 : null,
});

export const COURSES: CourseCard[] = [
  course(
    1,
    "spoken-english",
    "Spoken English",
    "Build strong grammar and speak English with confidence.",
    "🗣️",
    8,
    true,
  ),
  course(
    2,
    "communication",
    "Communication",
    "Speak with confidence: extempore, GD, notes and tips.",
    "🎤",
    5,
    false,
  ),
  course(
    3,
    "verbal-ability",
    "Verbal Ability",
    "Build vocabulary and crack verbal ability questions.",
    "🔤",
    6,
    false,
  ),
  course(
    4,
    "campus-placement",
    "Campus Placement",
    "Interview preparation, resume and LinkedIn for placements.",
    "💼",
    6,
    true,
  ),
  course(
    5,
    "ielts-preparation",
    "IELTS Preparation",
    "Prepare for all four IELTS modules with practice and strategies.",
    "🌍",
    5,
    false,
  ),
];

const feature = (
  key: string,
  title: string,
  mode: Me["features"][number]["mode"],
  allowed: boolean,
) => ({ key, title, mode, allowed });

function inDays(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

export const STUDENT: Me = {
  id: "00000000-0000-4000-8000-0000000000aa",
  email: "asha.verma@example.com",
  full_name: "Asha Verma",
  phone: "+91 98765 43210",
  role: "student",
  must_change_password: false,
  enrollments: [
    {
      course_id: COURSES[0]!.id,
      course_slug: "spoken-english",
      course_title: "Spoken English",
      course_icon: "🗣️",
      access_until: inDays(120),
      has_access: true,
    },
    {
      course_id: COURSES[3]!.id,
      course_slug: "campus-placement",
      course_title: "Campus Placement",
      course_icon: "💼",
      access_until: inDays(9),
      has_access: true,
    },
  ],
  features: [
    feature("courses", "Courses", "enrolled", true),
    feature("library", "Library", "all_users", true),
    feature("quiz", "Quizzes", "enrolled", true),
    feature("leaderboard", "Leaderboard", "enrolled", true),
    feature("resume_review", "Resume review", "courses", true),
    feature("linkedin_review", "LinkedIn review", "courses", true),
    feature("fees", "My fees", "enrolled", true),
    feature("counselling", "Counselling", "coming_soon", false),
    feature("companies", "Companies", "coming_soon", false),
    feature("question_bank", "Question bank", "coming_soon", false),
    feature("ai_practice", "AI practice", "coming_soon", false),
  ],
};

export const GENERAL_USER: Me = {
  ...STUDENT,
  full_name: "Rohit Kumar",
  email: "rohit@example.com",
  phone: null,
  role: "user",
  enrollments: [],
  features: STUDENT.features.map((f) =>
    f.mode === "all_users" || f.mode === "coming_soon" ? f : { ...f, allowed: false },
  ),
};

export const OVERVIEW: Overview = {
  students: 128,
  students_blocked: 3,
  general_users: 46,
  staff: 4,
  fees_total: "1536000.00",
  fees_collected: "1102500.00",
  fees_pending: "433500.00",
  submissions_pending: 7,
  security_flags_open: 1,
  submissions_in_review: 2,
  access_expiring_days: 7,
  access_expiring_count: 0,
  access_expiring: [],
  top_pending_dues: [],
  course_fees: [],
};

const student = (
  n: number,
  name: string,
  email: string,
  due: string,
  extra: Partial<StudentSummary> = {},
): StudentSummary => ({
  id: `00000000-0000-4000-8000-0000000001${n.toString().padStart(2, "0")}`,
  full_name: name,
  email,
  phone: "+91 90000 00000",
  status: "active",
  must_change_password: false,
  last_sign_in_at: null,
  total_fee: "12000.00",
  total_paid: (12000 - Number(due)).toFixed(2),
  total_due: due,
  created_at: new Date(Date.now() - n * 86_400_000).toISOString(),
  ...extra,
});

export const RECENT_STUDENTS: StudentSummary[] = [
  student(1, "Priya Nair", "priya.nair@example.com", "12000.00", { must_change_password: true }),
  student(2, "Arjun Mehta", "arjun.mehta@example.com", "4000.00"),
  student(3, "Sneha Kulkarni", "sneha.k@example.com", "0.00"),
  student(4, "Mohammed Irfan", "irfan.m@example.com", "6000.00", { status: "blocked" }),
  student(5, "Kavya Reddy", "kavya.reddy@example.com", "0.00"),
];

/** A student's progress, made up, for the design preview of the dashboard. */
export const DASHBOARD: Dashboard = (() => {
  const day = 86_400_000;
  const today = Date.UTC(2026, 11, 24);
  const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
  // The Monday 25 weeks before this week.
  const from = today - 3 * day - 25 * 7 * day;
  const activity = Array.from({ length: 60 }, (_, i) => {
    const lessons = (i * 7) % 4;
    const quizzes = i % 9 === 0 ? 1 : 0;
    const practice = i % 5 === 0 ? 3 : 0;
    return {
      date: iso(today - (59 - i) * 2 * day - (i % 3 === 0 ? day : 0)),
      lessons,
      quizzes,
      practice,
      counselling: 0,
      total: lessons + quizzes + practice,
    };
  }).filter((d, i, all) => d.total > 0 && all.findIndex((o) => o.date === d.date) === i);
  const mine = STUDENT.enrollments.filter((e) => e.has_access);
  return {
    today: iso(today),
    activity_from: iso(from),
    activity,
    streak: { current: 4, longest: 12, active_today: false },
    totals: {
      lessons_completed: 17,
      lessons_available: 45,
      quizzes_taken: 5,
      average_score_percent: 76,
      best_score_percent: 90,
      practice_questions: 38,
      ai_sessions: 2,
      counselling_attended: 1,
    },
    courses: mine.map((e, i) => ({
      course_id: e.course_id,
      slug: e.course_slug,
      title: e.course_title,
      icon: e.course_icon,
      lessons_total: 20 + i * 5,
      lessons_completed: 11 - i * 5,
      percent: i === 0 ? 55 : 24,
      access_until: i === 0 ? iso(today + 6 * day) : e.access_until,
      days_left: i === 0 ? 6 : 140,
      last_activity_at: new Date(today - i * 3 * day).toISOString(),
      next_lesson: {
        id: `00000000-0000-4000-8000-00000000000${i}`,
        title: i === 0 ? "Relative pronouns: who, which, that" : "Speaking for one minute",
        module_id: `00000000-0000-4000-8000-00000000001${i}`,
        module_title: i === 0 ? "Pronouns" : "Extempore",
      },
    })),
    recent_quizzes: [
      {
        quiz_id: "00000000-0000-4000-8000-000000000021",
        title: "Tenses in everyday conversation",
        course_title: "Spoken English",
        score: 8,
        total: 10,
        percent: 80,
        submitted_at: new Date(today - 5 * day).toISOString(),
        rank: 3,
      },
      {
        quiz_id: "00000000-0000-4000-8000-000000000022",
        title: "Workplace communication etiquette",
        course_title: "Communication",
        score: 6,
        total: 9,
        percent: 66,
        submitted_at: new Date(today - 12 * day).toISOString(),
        rank: null,
      },
    ],
    upcoming: {
      counselling: {
        booking_id: "00000000-0000-4000-8000-000000000031",
        starts_at: new Date(today + 2 * day + 12.5 * 3_600_000).toISOString(),
        ends_at: new Date(today + 2 * day + 13 * 3_600_000).toISOString(),
        trainer_name: "Neha Kapoor",
      },
      quizzes: [
        {
          id: "00000000-0000-4000-8000-000000000041",
          title: "Articles and prepositions",
          course_title: "Spoken English",
          closes_at: new Date(today + 2 * day + 16.5 * 3_600_000).toISOString(),
        },
      ],
    },
    weekly: Array.from({ length: 8 }, (_, i) => ({
      week_start: iso(today - 3 * day - (7 - i) * 7 * day),
      lessons: 2 + ((i * 3) % 5),
      quizzes: i % 2,
      practice: (i * 2) % 7,
      counselling: i === 5 ? 1 : 0,
    })),
  };
})();
