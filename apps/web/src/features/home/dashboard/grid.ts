import type { components } from "@/lib/api/schema";

/*
 * The arithmetic behind the progress dashboard. Every date here is an India
 * date the API already worked out ("2026-12-22"); they are handled as plain
 * calendar days and never passed through the device's own time zone.
 */

export type Dashboard = components["schemas"]["Dashboard"];
export type ActivityDay = components["schemas"]["ActivityDay"];
export type CourseProgress = components["schemas"]["CourseProgress"];
type Streak = components["schemas"]["Streak"];

const DAY = 86_400_000;
export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A calendar day as a number of milliseconds, with no time zone involved. */
const toDay = (iso: string) =>
  Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
/** 0 for Monday … 6 for Sunday. */
const weekdayOf = (day: number) => (new Date(day).getUTCDay() + 6) % 7;

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "22 Dec" for an India date. */
export function shortDate(iso: string): string {
  const date = new Date(toDay(iso));
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
}

/** How strongly a day is shaded: 0 is a day with nothing, 4 the busiest. */
export function intensity(total: number): 0 | 1 | 2 | 3 | 4 {
  if (total <= 0) return 0;
  if (total === 1) return 1;
  if (total <= 3) return 2;
  if (total <= 5) return 3;
  return 4;
}

type Counts = Pick<ActivityDay, "lessons" | "quizzes" | "practice" | "counselling">;

/** What a day is called out loud: "Tue 22 Dec: 2 lessons, 1 quiz". */
export function dayName(iso: string, counts?: Counts): string {
  const day = toDay(iso);
  const parts = counts
    ? [
        counts.lessons ? count(counts.lessons, "lesson") : "",
        counts.quizzes ? count(counts.quizzes, "quiz", "quizzes") : "",
        counts.practice ? count(counts.practice, "practice question") : "",
        counts.counselling ? count(counts.counselling, "counselling session") : "",
      ].filter(Boolean)
    : [];
  return `${WEEKDAYS[weekdayOf(day)]} ${shortDate(iso)}: ${parts.length ? parts.join(", ") : "no activity"}`;
}

export interface Cell {
  date: string;
  level: 0 | 1 | 2 | 3 | 4;
  name: string;
}

export interface Heatmap {
  /** One list per week, Monday first. Days after today are `null`. */
  weeks: (Cell | null)[][];
  /** A month's name over the first week that starts in it. */
  months: { column: number; label: string }[];
  activeDays: number;
  summary: string;
}

/**
 * Lays the days from `from` to `today` out in weeks. The API sends only the
 * days with activity; every other day is filled in as empty.
 */
export function buildHeatmap(from: string, today: string, activity: ActivityDay[]): Heatmap {
  // The API sends a Monday. Should it ever not be one, start from that week's.
  const first = toDay(from) - weekdayOf(toDay(from)) * DAY;
  const last = toDay(today);
  const byDate = new Map(activity.map((day) => [day.date, day]));
  const weeks: (Cell | null)[][] = [];
  let activeDays = 0;

  for (let monday = first; monday <= last; monday += 7 * DAY) {
    const week: (Cell | null)[] = [];
    for (let i = 0; i < 7; i++) {
      const day = monday + i * DAY;
      if (day > last) {
        week.push(null);
        continue;
      }
      const date = new Date(day).toISOString().slice(0, 10);
      const found = byDate.get(date);
      if (found && found.total > 0) activeDays += 1;
      week.push({ date, level: intensity(found?.total ?? 0), name: dayName(date, found) });
    }
    weeks.push(week);
  }

  const starts = weeks.map((_, column) => new Date(first + column * 7 * DAY).getUTCMonth());
  const months: Heatmap["months"] = [];
  starts.forEach((month, column) => {
    if (column > 0 && month === starts[column - 1]) return;
    // A month with under three weeks before the next would run into its label.
    const next = starts.findIndex((m, i) => i > column && m !== month);
    if (column === 0 && next !== -1 && next < 3) return;
    months.push({ column, label: MONTHS[month]! });
  });

  return {
    weeks,
    months,
    activeDays,
    summary: `${count(activeDays, "active day")} in the last ${count(weeks.length, "week")}`,
  };
}

/** The streak in words, so its state never rests on colour or an icon. */
export function streakWords(streak: Streak): { title: string; note: string; longest: string } {
  const longest =
    streak.longest > 0 && streak.longest === streak.current
      ? "This is your longest streak so far."
      : `Longest streak: ${count(streak.longest, "day")}`;
  if (streak.current === 0) {
    return {
      title: "No streak yet",
      note: "Open a lesson or take a quiz today to start one.",
      longest,
    };
  }
  return {
    title: `${streak.current}-day streak`,
    note: streak.active_today
      ? "You have studied today. Come back tomorrow to keep it going."
      : "Not studied yet today. A lesson or a quiz keeps your streak going.",
    longest,
  };
}

/** Said when access to a course is about to end; nothing otherwise. */
export function accessWarning(daysLeft: number | null): string | null {
  if (daysLeft === null || daysLeft > 10) return null;
  if (daysLeft <= 0) return "Access ends today";
  return `Access ends in ${count(daysLeft, "day")}`;
}

/** The lesson to carry on with: from the course touched most recently. */
export function continueTarget(courses: CourseProgress[]): CourseProgress | null {
  const stamp = (c: CourseProgress) => (c.last_activity_at ? Date.parse(c.last_activity_at) : 0);
  return (
    [...courses].sort((a, b) => stamp(b) - stamp(a)).find((course) => course.next_lesson) ?? null
  );
}

/** A new account: nothing done yet, so there is nothing to chart. */
export function isUntouched(dashboard: Dashboard): boolean {
  const t = dashboard.totals;
  return (
    dashboard.activity.length === 0 &&
    dashboard.recent_quizzes.length === 0 &&
    t.lessons_completed + t.quizzes_taken + t.practice_questions + t.counselling_attended === 0
  );
}

export interface WeekBar {
  label: string;
  lessons: number;
  quizzes: number;
  practice: number;
  total: number;
}

/** The eight weeks of the small chart, and the tallest of them. */
export function weekBars(weekly: Dashboard["weekly"]): { bars: WeekBar[]; max: number } {
  const bars = weekly.map((week) => ({
    label: shortDate(week.week_start),
    lessons: week.lessons,
    quizzes: week.quizzes,
    practice: week.practice,
    total: week.lessons + week.quizzes + week.practice,
  }));
  return { bars, max: Math.max(1, ...bars.map((bar) => bar.total)) };
}
