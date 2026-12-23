import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

const rupeeFormat = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

/** Money arrives from the API as a decimal string, e.g. "12000.00". */
export function formatRupees(amount: string | number): string {
  const value = typeof amount === "string" ? Number(amount) : amount;
  return rupeeFormat.format(Number.isFinite(value) ? value : 0);
}

const dateFormat = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "Asia/Kolkata",
});

/** Dates arrive as "2027-03-31" or an ISO timestamp. */
export function formatDate(value: string | null | undefined): string {
  if (!value) return "No end date";
  const date = new Date(value.length === 10 ? `${value}T00:00:00+05:30` : value);
  return Number.isNaN(date.getTime()) ? "—" : dateFormat.format(date);
}

/** Whole days from today (IST) until the given date. Negative when past. */
export function daysUntil(value: string | null | undefined, now: Date = new Date()): number | null {
  if (!value) return null;
  const end = new Date(`${value.slice(0, 10)}T00:00:00+05:30`).getTime();
  const today = new Date(
    `${new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now)}T00:00:00+05:30`,
  ).getTime();
  return Math.round((end - today) / 86_400_000);
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters =
    parts.length >= 2 ? `${parts[0]![0]}${parts[parts.length - 1]![0]}` : parts[0]?.slice(0, 2);
  return (letters ?? "?").toUpperCase();
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || "there";
}

/**
 * "this course" but "these courses": the right pointing word for the noun a
 * message is about. The noun that decides is the first word of "list of
 * students" and the last word of "course list".
 */
export function pointTo(what: string, far = false): string {
  const words = what.trim().split(/\s+/);
  const of = words.indexOf("of");
  const head = (of > 0 ? words[of - 1] : words[words.length - 1]) ?? "";
  const many = /[^su]s$/i.test(head) && !/(is|ss)$/i.test(head);
  const word = many ? (far ? "those" : "these") : far ? "that" : "this";
  return `${word} ${what}`;
}
