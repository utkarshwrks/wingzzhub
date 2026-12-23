import { clsx, type ClassValue } from "clsx";

const TEXT_SIZE = /^text-(xs|sm|base|lg|[2-9]?xl)$/;
const TEXT_OTHER =
  /^text-(left|center|right|justify|start|end|wrap|nowrap|balance|pretty|ellipsis|clip)$/;
const BORDER_OTHER =
  /^border(-[trblxyse])?(-\d+)?$|^border-(solid|dashed|dotted|double|hidden|none|collapse|separate)$|^border-spacing/;
const BG_OTHER =
  /^bg-(gradient|linear|radial|conic|none|cover|contain|center|fixed|repeat|no-repeat)/;
const SIMPLE = /^(size|h|w|min-h|min-w|max-h|max-w|gap-x|gap-y|gap|p[xytrbl]?|leading|bg)-/;

/** The settings a later class replaces when it sets one of them. */
const ALSO_REPLACES: Record<string, string[]> = {
  p: ["px", "py", "pt", "pr", "pb", "pl"],
  px: ["pl", "pr"],
  py: ["pt", "pb"],
  size: ["h", "w"],
  gap: ["gap-x", "gap-y"],
  "text-size": ["leading"],
};

/**
 * Which setting a class controls, for the handful of settings that one part
 * of this app overrides on another (a button's height, a dialog's width, a
 * state's colours). Null for every other class: those are only ever added.
 */
function settingOf(utility: string): string | null {
  if (TEXT_SIZE.test(utility)) return "text-size";
  if (utility.startsWith("text-")) return TEXT_OTHER.test(utility) ? null : "text-color";
  if (utility.startsWith("border-")) return BORDER_OTHER.test(utility) ? null : "border-color";
  if (BG_OTHER.test(utility)) return null;
  return SIMPLE.exec(utility)?.[1] ?? null;
}

/**
 * Joins class names; where two of them set the same thing, the later one
 * wins and the earlier one is dropped, so `<Button size="sm" className="h-11">`
 * is 44 px tall whatever order the stylesheet happens to list the two in.
 *
 * This knows only the settings listed above, not all of Tailwind: a general
 * merging library costs every page about 10 kB. A class with a condition in
 * front ("sm:", "hover:") only replaces one with the same condition.
 */
export function cn(...inputs: ClassValue[]): string {
  const classes = clsx(inputs).split(" ");
  const taken = new Set<string>();
  const kept: string[] = [];
  for (let i = classes.length - 1; i >= 0; i--) {
    const name = classes[i]!;
    const cut = name.lastIndexOf(":") + 1;
    const setting = name.includes("[") ? null : settingOf(name.slice(cut));
    if (setting) {
      const key = name.slice(0, cut) + setting;
      if (taken.has(key)) continue;
      taken.add(key);
      for (const other of ALSO_REPLACES[setting] ?? []) taken.add(name.slice(0, cut) + other);
    }
    kept.unshift(name);
  }
  return kept.join(" ");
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
