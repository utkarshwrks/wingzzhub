import { formatDate } from "@/lib/utils";

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A `?week=` value as the API wants it, or undefined for anything else. */
export function weekParam(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" && ISO_DAY.test(value) ? value : undefined;
}

/** "Week of 21 Dec 2026", from the Monday the week starts on. */
export function weekLabel(weekStart: string): string {
  return `Week of ${formatDate(weekStart)}`;
}

export function weekHref(weekStart: string, currentWeek: string): string {
  return weekStart === currentWeek ? "/notice-board" : `/notice-board?week=${weekStart}`;
}
