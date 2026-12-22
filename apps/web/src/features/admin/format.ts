import { ApiError } from "@/lib/api/errors";

/**
 * Small pure helpers shared by the admin screens.
 *
 * Money arrives from the API as a decimal string ("12000.00"). It is shown
 * and compared as text here, never turned into a floating-point number, so a
 * total on screen is exactly the total the API worked out.
 */

/** What a person may type for an amount: rupees, optionally with paise. */
export const AMOUNT_PATTERN = /^\d{1,8}(\.\d{1,2})?$/;

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

/** "1536000.00" → "₹15,36,000"; paise are shown only when there are any. */
export function formatInr(amount: string | null | undefined): string {
  const match = DECIMAL.exec((amount ?? "").trim());
  if (!match) return "—";
  const whole = match[2]!.replace(/^0+(?=\d)/, "");
  const lastThree = whole.slice(-3);
  const rest = whole.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${lastThree}` : lastThree;
  const paise = (match[3] ?? "").padEnd(2, "0").slice(0, 2);
  const negative = match[1] === "-" && /[1-9]/.test(`${whole}${paise}`);
  return `${negative ? "−" : ""}₹${grouped}${paise === "00" ? "" : `.${paise}`}`;
}

/** True for an amount above zero. */
export function isPositiveAmount(amount: string | null | undefined): boolean {
  const text = (amount ?? "").trim();
  return DECIMAL.test(text) && !text.startsWith("-") && /[1-9]/.test(text);
}

/** "12000", "12000.0" and "012000.00" are the same amount. */
export function normalizeAmount(amount: string): string {
  const match = DECIMAL.exec(amount.trim());
  if (!match) return amount.trim();
  const whole = match[2]!.replace(/^0+(?=\d)/, "");
  const paise = (match[3] ?? "").padEnd(2, "0").slice(0, 2);
  return `${match[1]}${whole}.${paise}`;
}

export function sameAmount(a: string, b: string): boolean {
  return normalizeAmount(a) === normalizeAmount(b);
}

const dateTimeFormat = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZone: "Asia/Kolkata",
});

/** An ISO timestamp as Indian date and time. */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : dateTimeFormat.format(date);
}

/** Today's date in India as "2026-12-23", for date inputs and date checks. */
export function todayInIndia(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now);
}

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A real calendar date in "YYYY-MM-DD" form. */
export function isIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** The message to show for a failed request. */
export function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : "Something went wrong. Please try again.";
}

/** The API's per-field messages, keyed by field name ("amount", "enrollments.0.fee_amount"). */
export function fieldErrors(error: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!(error instanceof ApiError)) return out;
  for (const detail of error.details) {
    if (detail.field && !(detail.field in out)) out[detail.field] = detail.message;
  }
  return out;
}

/** Messages the API sent that do not belong to a field the form shows. */
export function otherErrors(error: unknown, shownFields: readonly string[]): string[] {
  if (!(error instanceof ApiError)) return [];
  return error.details
    .filter((d) => !d.field || !shownFields.includes(d.field))
    .map((d) => (d.field ? `${d.field}: ${d.message}` : d.message));
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
