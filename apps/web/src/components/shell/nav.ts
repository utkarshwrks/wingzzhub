import {
  BookOpen,
  Activity,
  BookOpenCheck,
  BotMessageSquare,
  BriefcaseBusiness,
  Building2,
  CalendarClock,
  Clapperboard,
  ClipboardCheck,
  FileText,
  Gamepad2,
  Handshake,
  GraduationCap,
  House,
  IndianRupee,
  LayoutDashboard,
  Library,
  Megaphone,
  MessageCircleMore,
  PenLine,
  SpellCheck,
  Target,
  UserRoundSearch,
  MessagesSquare,
  ScrollText,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  TicketPercent,
  Trophy,
  Users,
  type LucideIcon,
} from "lucide-react";

import type { components } from "@/lib/api/schema";

type FeatureState = components["schemas"]["FeatureState"];

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Shown in the phone's bottom bar. */
  primary?: boolean;
  state?: "open" | "locked" | "soon";
}

const FEATURE_NAV: Record<
  string,
  { href: string; label: string; icon: LucideIcon; primary?: boolean }
> = {
  courses: { href: "/courses", label: "Courses", icon: GraduationCap, primary: true },
  library: { href: "/library", label: "Library", icon: Library, primary: true },
  quiz: { href: "/quizzes", label: "Quizzes", icon: ClipboardCheck, primary: true },
  leaderboard: { href: "/leaderboard", label: "Leaderboard", icon: Trophy },
  resume_review: { href: "/resume-review", label: "Resume review", icon: FileText },
  linkedin_review: { href: "/linkedin-review", label: "LinkedIn review", icon: UserRoundSearch },
  fees: { href: "/fees", label: "My fees", icon: IndianRupee },
  counselling: { href: "/counselling", label: "Counselling", icon: CalendarClock },
  companies: { href: "/companies", label: "Companies", icon: Building2 },
  question_bank: { href: "/question-bank", label: "Question bank", icon: MessagesSquare },
  ai_practice: { href: "/ai-practice", label: "AI practice", icon: Sparkles },
  notice_board: { href: "/notice-board", label: "Notice board", icon: Megaphone },
  cat_corner: { href: "/cat", label: "CAT corner", icon: Target },
  mba_corner: { href: "/mba", label: "MBA corner", icon: BriefcaseBusiness },
  movies: { href: "/movies", label: "Movies", icon: Clapperboard },
  fun_fact: { href: "/fun-fact", label: "Fun Fact", icon: Gamepad2 },
  // PPDT is a tab of the Writing section, with its own access row and no menu entry.
  writing: { href: "/writing", label: "Writing", icon: PenLine },
  gd_brainstorm: { href: "/gd", label: "GD brainstorming", icon: BotMessageSquare },
  opportunities: { href: "/opportunities", label: "Internships and jobs", icon: Handshake },
};

export function featureIcon(key: string): LucideIcon {
  return FEATURE_NAV[key]?.icon ?? BookOpen;
}

export function featureHref(key: string): string {
  return FEATURE_NAV[key]?.href ?? "/";
}

export function featureNavState(feature: FeatureState): "open" | "locked" | "soon" {
  if (feature.mode === "coming_soon") return "soon";
  return feature.allowed ? "open" : "locked";
}

/**
 * The student menu. What appears is decided by the feature list the API
 * returned for this user; the API checks the same rule again on every request,
 * so hiding a link here is presentation only.
 */
export function studentNav(features: FeatureState[]): NavItem[] {
  const items: NavItem[] = [
    { href: "/", label: "Home", icon: House, primary: true, state: "open" },
  ];
  for (const feature of features) {
    const def = FEATURE_NAV[feature.key];
    if (!def) continue;
    items.push({ ...def, state: featureNavState(feature) });
  }
  return items;
}

export const ADMIN_NAV: NavItem[] = [
  { href: "/admin", label: "Dashboard", icon: LayoutDashboard, primary: true },
  { href: "/admin/students", label: "Students", icon: Users, primary: true },
  { href: "/admin/content", label: "Content", icon: GraduationCap, primary: true },
  { href: "/admin/reviews", label: "Reviews", icon: FileText, primary: true },
  { href: "/admin/quizzes", label: "Quizzes", icon: ClipboardCheck },
  { href: "/admin/fees", label: "Fees", icon: IndianRupee },
  { href: "/admin/referrals", label: "Referral codes", icon: TicketPercent },
  { href: "/admin/library", label: "Library", icon: Library },
  { href: "/admin/counselling", label: "Counselling", icon: CalendarClock },
  { href: "/admin/question-bank", label: "Question bank", icon: MessagesSquare },
  { href: "/admin/notice-board", label: "Notice board", icon: Megaphone },
  { href: "/admin/practice", label: "Practice sets", icon: BookOpenCheck },
  { href: "/admin/gd-topics", label: "GD topics", icon: MessageCircleMore },
  { href: "/admin/words", label: "Word bank", icon: SpellCheck },
  { href: "/admin/writing", label: "Writing prompts", icon: PenLine },
  { href: "/admin/opportunities", label: "Internships and jobs", icon: Handshake },
  { href: "/admin/mba", label: "MBA corner", icon: BriefcaseBusiness },
  { href: "/admin/movies", label: "Movies", icon: Clapperboard },
  { href: "/admin/ai", label: "AI health", icon: Activity },
  { href: "/admin/features", label: "Access", icon: SlidersHorizontal },
  { href: "/admin/team", label: "Team", icon: ShieldCheck },
  { href: "/admin/audit", label: "Audit log", icon: ScrollText },
  { href: "/admin/settings", label: "Settings", icon: Settings },
];

/** Trainers review submissions, run counselling, review questions and prepare weekly content. */
export const TRAINER_NAV: NavItem[] = [
  { href: "/admin/reviews", label: "Reviews", icon: FileText, primary: true },
  { href: "/admin/counselling", label: "Counselling", icon: CalendarClock, primary: true },
  { href: "/admin/question-bank", label: "Question bank", icon: MessagesSquare, primary: true },
  { href: "/admin/notice-board", label: "Notice board", icon: Megaphone },
  { href: "/admin/practice", label: "Practice sets", icon: BookOpenCheck },
  { href: "/admin/gd-topics", label: "GD topics", icon: MessageCircleMore },
  { href: "/admin/words", label: "Word bank", icon: SpellCheck },
  { href: "/admin/writing", label: "Writing prompts", icon: PenLine },
  { href: "/admin/opportunities", label: "Internships and jobs", icon: Handshake },
  { href: "/admin/mba", label: "MBA corner", icon: BriefcaseBusiness },
];
