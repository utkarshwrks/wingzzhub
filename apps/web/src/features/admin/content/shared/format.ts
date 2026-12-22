/** Display and input helpers shared by the admin content, quiz and library screens. */

const UNITS = ["bytes", "KB", "MB", "GB"] as const;

/** 1536 -> "1.5 KB". Sizes use 1024 steps, as the server's limits do. */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "—";
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  return `${Number(value.toFixed(digits))} ${UNITS[unit]}`;
}

/** 750 -> "12 min 30 s"; 3900 -> "1 h 5 min". */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "—";
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return m > 0 ? `${h} h ${m} min` : `${h} h`;
  if (m > 0) return s > 0 ? `${m} min ${s} s` : `${m} min`;
  return `${s} s`;
}

export const MAX_DURATION_SECONDS = 864_000;

/**
 * Reads a length typed by a person: "12" (minutes), "12:30" (minutes:seconds)
 * or "1:05:00" (hours:minutes:seconds). Empty means "no length" (null).
 * Returns undefined when it cannot be read.
 */
export function parseDurationInput(input: string): number | null | undefined {
  const text = input.trim();
  if (text === "") return null;
  if (!/^\d{1,5}(:\d{1,2}){0,2}$/.test(text)) return undefined;
  const parts = text.split(":").map(Number);
  let seconds: number;
  if (parts.length === 1) seconds = (parts[0] ?? 0) * 60;
  else if (parts.length === 2) seconds = (parts[0] ?? 0) * 60 + (parts[1] ?? 0);
  else seconds = (parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0);
  if (parts.slice(1).some((part) => part > 59)) return undefined;
  return seconds <= MAX_DURATION_SECONDS ? seconds : undefined;
}

/** The text `parseDurationInput` reads back to the same number of seconds. */
export function durationToInput(seconds: number | null | undefined): string {
  if (seconds == null) return "";
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}:${two(m)}:${two(s)}`;
  return s > 0 ? `${m}:${two(s)}` : String(m);
}

const two = (n: number) => String(n).padStart(2, "0");

/** An API timestamp as the value of a `datetime-local` input, in this device's time zone. */
export function isoToLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`;
}

/**
 * A `datetime-local` value ("2027-01-05T18:30") as an ISO timestamp that
 * carries this device's offset ("2027-01-05T18:30:00+05:30"), so the server
 * stores the moment the admin meant. Null when the value is not a real time.
 */
export function localInputToIso(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1).map((part) => Number(part ?? 0));
  const date = new Date(year ?? 0, (month ?? 1) - 1, day ?? 1, hour ?? 0, minute ?? 0, second ?? 0);
  // Rejects dates that do not exist (30 February) or fall in a clock change gap.
  if (
    Number.isNaN(date.getTime()) ||
    date.getFullYear() !== year ||
    date.getMonth() !== (month ?? 1) - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  ) {
    return null;
  }
  const offset = -date.getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(offset);
  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${two(second ?? 0)}${sign}${two(Math.floor(abs / 60))}:${two(abs % 60)}`;
}

/** "5 Jan 2027, 6:30 pm" in this device's time zone. */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

/** The device's time zone for "times are shown in ..." notes, e.g. "Asia/Kolkata (GMT+5:30)". */
export function localZoneLabel(now: Date = new Date()): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "your device's time zone";
  const short = new Intl.DateTimeFormat("en-IN", { timeZoneName: "shortOffset" })
    .formatToParts(now)
    .find((part) => part.type === "timeZoneName")?.value;
  return short ? `${zone} (${short})` : zone;
}

export function plural(count: number, one: string, many: string = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID.test(value);
}
