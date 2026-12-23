/**
 * Dates and times for counselling. Pure functions, no browser or server APIs.
 *
 * The API sends every instant in UTC ("2026-12-28T04:30:00Z"). Counselling
 * runs on India time, so every instant is shown in Asia/Kolkata whatever time
 * zone the device is set to, and "a day" always means an India calendar day
 * ("2026-12-28"), which is also what the API takes in its `from` and `to`.
 */

export const INDIA_ZONE = "Asia/Kolkata";

/** The most days the slots API searches in one request, counted with both ends. */
export const MAX_SLOT_RANGE_DAYS = 30;

const partsFormat = new Intl.DateTimeFormat("en-IN", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hourCycle: "h12",
  timeZone: INDIA_ZONE,
});

const indiaDateFormat = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  timeZone: INDIA_ZONE,
});

const indiaHourFormat = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  hourCycle: "h23",
  timeZone: INDIA_ZONE,
});

const calendarDayFormat = new Intl.DateTimeFormat("en-IN", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

interface Parts {
  weekday: string;
  day: string;
  month: string;
  year: string;
  hour: string;
  minute: string;
  period: string;
}

function toDate(value: string | Date): Date | null {
  const date = typeof value === "string" ? new Date(value) : value;
  return Number.isNaN(date.getTime()) ? null : date;
}

function indiaParts(value: string | Date): Parts | null {
  const date = toDate(value);
  if (!date) return null;
  const found: Record<string, string> = {};
  for (const part of partsFormat.formatToParts(date)) found[part.type] = part.value;
  return {
    weekday: found.weekday ?? "",
    day: found.day ?? "",
    month: found.month ?? "",
    year: found.year ?? "",
    hour: found.hour ?? "",
    minute: found.minute ?? "",
    period: (found.dayPeriod ?? "").toLowerCase(),
  };
}

/** "10:00 am", in India time. */
export function formatIndiaTime(value: string | Date | null | undefined): string {
  const parts = value ? indiaParts(value) : null;
  return parts ? `${parts.hour}:${parts.minute} ${parts.period}` : "—";
}

/** "Mon 28 Dec", the India calendar day of an instant. */
export function formatIndiaDay(value: string | Date | null | undefined): string {
  const parts = value ? indiaParts(value) : null;
  return parts ? `${parts.weekday} ${parts.day} ${parts.month}` : "—";
}

/** "Mon 28 Dec, 10:00 am IST": how a session's start is written everywhere. */
export function formatSessionTime(value: string | Date | null | undefined): string {
  const parts = value ? indiaParts(value) : null;
  if (!parts) return "—";
  return `${parts.weekday} ${parts.day} ${parts.month}, ${parts.hour}:${parts.minute} ${parts.period} IST`;
}

/** "Mon 28 Dec 2026, 10:00 am IST", for lists that reach into other years. */
export function formatSessionTimeWithYear(value: string | Date | null | undefined): string {
  const parts = value ? indiaParts(value) : null;
  if (!parts) return "—";
  return `${parts.weekday} ${parts.day} ${parts.month} ${parts.year}, ${parts.hour}:${parts.minute} ${parts.period} IST`;
}

/** "10:00 am to 10:30 am". */
export function formatIndiaTimeRange(start: string | Date, end: string | Date): string {
  return `${formatIndiaTime(start)} to ${formatIndiaTime(end)}`;
}

/** The India calendar date of an instant, as "2026-12-28". */
export function indiaDate(value: string | Date): string {
  const date = toDate(value);
  return date ? indiaDateFormat.format(date) : "";
}

/** Today's India date. */
export function indiaToday(now: Date | number = new Date()): string {
  return indiaDate(new Date(now));
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar date written "YYYY-MM-DD". */
export function isCalendarDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Moves a calendar date by whole days. Works on the calendar, not on clocks. */
export function addDays(date: string, days: number): string {
  const match = ISO_DATE.exec(date);
  if (!match) return date;
  const moved = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days));
  return moved.toISOString().slice(0, 10);
}

/** The dates a student may book on: today and the next `horizonDays` days. */
export function bookingDays(today: string, horizonDays: number): string[] {
  const count = Math.max(0, Math.min(366, Math.floor(horizonDays)));
  return Array.from({ length: count + 1 }, (_, index) => addDays(today, index));
}

/** Cuts a run of days into the ranges the slots API accepts in one request. */
export function slotRanges(today: string, horizonDays: number): { from: string; to: string }[] {
  const days = bookingDays(today, horizonDays);
  const ranges: { from: string; to: string }[] = [];
  for (let start = 0; start < days.length; start += MAX_SLOT_RANGE_DAYS) {
    const end = Math.min(days.length, start + MAX_SLOT_RANGE_DAYS) - 1;
    ranges.push({ from: days[start]!, to: days[end]! });
  }
  return ranges;
}

/** A calendar date in pieces for the day strip: "Mon", "28", "Dec". */
export function calendarDayParts(date: string): { weekday: string; day: string; month: string } {
  const found: Record<string, string> = {};
  if (isCalendarDate(date)) {
    for (const part of calendarDayFormat.formatToParts(new Date(`${date}T00:00:00Z`))) {
      found[part.type] = part.value;
    }
  }
  return { weekday: found.weekday ?? "", day: found.day ?? "", month: found.month ?? "" };
}

/** "Mon 28 Dec" for a calendar date. */
export function formatCalendarDay(date: string): string {
  const parts = calendarDayParts(date);
  return parts.day ? `${parts.weekday} ${parts.day} ${parts.month}` : "—";
}

export type PartOfDay = "morning" | "afternoon" | "evening";

export const PART_OF_DAY_LABEL: Record<PartOfDay, string> = {
  morning: "Morning",
  afternoon: "Afternoon",
  evening: "Evening",
};

/** Before noon is morning, noon to 5 pm is afternoon, the rest is evening (India time). */
export function partOfDay(value: string | Date): PartOfDay {
  const date = toDate(value);
  const hour = date ? Number(indiaHourFormat.format(date)) : 0;
  if (hour < 12) return "morning";
  return hour < 17 ? "afternoon" : "evening";
}

interface Timed {
  starts_at: string;
}

/** Slots by India date, each day's slots in time order. */
export function groupByIndiaDate<T extends Timed>(slots: readonly T[]): Map<string, T[]> {
  const sorted = [...slots].sort(
    (a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime(),
  );
  const days = new Map<string, T[]>();
  for (const slot of sorted) {
    const day = indiaDate(slot.starts_at);
    const list = days.get(day);
    if (list) list.push(slot);
    else days.set(day, [slot]);
  }
  return days;
}

/** One day's slots under Morning, Afternoon and Evening; empty parts are left out. */
export function groupByPartOfDay<T extends Timed>(
  slots: readonly T[],
): { part: PartOfDay; slots: T[] }[] {
  const order: PartOfDay[] = ["morning", "afternoon", "evening"];
  return order
    .map((part) => ({ part, slots: slots.filter((slot) => partOfDay(slot.starts_at) === part) }))
    .filter((group) => group.slots.length > 0);
}

/**
 * With "Any trainer", two trainers can offer the same time. The student picks
 * a time, so each start is listed once: the first trainer the API returned.
 */
export function uniqueByStart<T extends Timed>(slots: readonly T[]): T[] {
  const seen = new Set<number>();
  return slots.filter((slot) => {
    const start = new Date(slot.starts_at).getTime();
    if (seen.has(start)) return false;
    seen.add(start);
    return true;
  });
}

/** A length of time in words: "30 minutes", "2 hours", "1 hour 30 minutes", "2 days". */
export function formatMinutes(total: number): string {
  const minutes = Math.max(0, Math.round(total));
  const unit = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
  if (minutes >= 2880 && minutes % 1440 === 0) return unit(minutes / 1440, "day");
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return unit(rest, "minute");
  return rest === 0 ? unit(hours, "hour") : `${unit(hours, "hour")} ${unit(rest, "minute")}`;
}

/** Minutes since midnight for "HH:MM" ("24:00" is the end of the day), or null. */
export function minutesOfDay(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (minutes > 59 || hours > 24 || (hours === 24 && minutes !== 0)) return null;
  return hours * 60 + minutes;
}

/** "10:00" as "10:00 am"; "24:00" as "midnight". A wall-clock time, no zone involved. */
export function formatClockTime(value: string | null | undefined): string {
  const total = value ? minutesOfDay(value) : null;
  if (total === null) return "—";
  if (total === 1440) return "midnight";
  const hours = Math.floor(total / 60);
  const minutes = String(total % 60).padStart(2, "0");
  return `${hours % 12 === 0 ? 12 : hours % 12}:${minutes} ${hours < 12 ? "am" : "pm"}`;
}
