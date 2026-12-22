import type { CourseCard, Me, Overview, StudentSummary } from "@/lib/api/server";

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
