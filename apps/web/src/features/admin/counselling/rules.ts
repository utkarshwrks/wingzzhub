import { z } from "zod";

import { addDays, isCalendarDate, minutesOfDay } from "@/features/counselling/lib/time";
import { isPlainHttpsLink } from "@/features/home/access";
import { ApiError } from "@/lib/api/errors";

import type { Schemas } from "../queries";

/**
 * Checks the counselling forms make before sending, so a trainer sees what is
 * wrong while typing. The API and the database make the same checks again and
 * have the last word.
 */

export const WEEKDAYS = [
  { value: 1, label: "Monday" },
  { value: 2, label: "Tuesday" },
  { value: 3, label: "Wednesday" },
  { value: 4, label: "Thursday" },
  { value: 5, label: "Friday" },
  { value: 6, label: "Saturday" },
  { value: 7, label: "Sunday" },
] as const;

export const SLOT_MIN = 10;
export const SLOT_MAX = 240;
export const BIO_MAX = 1000;
export const LINK_MAX = 500;
export const NOTE_MAX = 200;
export const REASON_MAX = 500;
/** How far ahead time off or extra hours can be set. */
export const EXCEPTION_DAYS_AHEAD = 366;

export const MEETING_LINK_REQUIRED = "Add a meeting link before you accept bookings.";

const START_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const END_TIME = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;

export type Span = { ok: true; slots: number } | { ok: false; message: string };

/** Whether hours from `start` to `end` cut exactly into slots of `slotMinutes`. */
export function checkSpan(start: string, end: string, slotMinutes: number): Span {
  const from = START_TIME.test(start) ? minutesOfDay(start) : null;
  const to = END_TIME.test(end) ? minutesOfDay(end) : null;
  if (from === null) return { ok: false, message: "Enter a start time." };
  if (to === null) return { ok: false, message: "Enter an end time." };
  if (!Number.isInteger(slotMinutes) || slotMinutes < SLOT_MIN || slotMinutes > SLOT_MAX) {
    return {
      ok: false,
      message: `A slot must be a whole number of minutes from ${SLOT_MIN} to ${SLOT_MAX}.`,
    };
  }
  const length = to - from;
  if (length <= 0) return { ok: false, message: "The end time must be after the start time." };
  if (length < slotMinutes) return { ok: false, message: "The hours are shorter than one slot." };
  if (length % slotMinutes !== 0) {
    return {
      ok: false,
      message: `These hours do not divide exactly into ${slotMinutes}-minute slots. Change the end time or the slot length.`,
    };
  }
  return { ok: true, slots: length / slotMinutes };
}

/**
 * Why a meeting link would be refused, or null when it is fine (or empty).
 *
 * The API accepts only a link whose shown host is the host opened: https, a
 * plain dotted host in ASCII, no `user@` part, no backslash, nothing but
 * printable ASCII after the host. The same rule is applied here so the
 * trainer hears about it while typing; the API has the last word.
 */
export function meetingLinkProblem(value: string): string | null {
  const text = value.trim();
  if (text === "") return null;
  if (text.length > LINK_MAX) return `Keep the link to ${LINK_MAX} characters or fewer.`;
  if (!/^https:\/\//i.test(text)) return "Enter a full link that starts with https://";
  if (/\s/.test(text)) return "A link cannot have spaces in it.";
  if (text.includes("\\")) return "Use forward slashes (/) only, not backslashes.";
  const host = text.slice("https://".length).split(/[/?#]/, 1)[0] ?? "";
  if (host.includes("@")) {
    return "Remove the part before the @ sign. The link must go straight to the meeting site.";
  }
  if ([...text].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) > 126)) {
    return "Use plain English letters, numbers and symbols only. Paste the link exactly as the meeting site gives it.";
  }
  if (!host.replace(/:\d*$/, "").includes(".")) {
    return "The link needs a full site name, such as meet.google.com.";
  }
  if (!isPlainHttpsLink(text)) {
    return "This link has something in it that is not allowed. Paste it again from the meeting site.";
  }
  return null;
}

export const profileSchema = z
  .object({
    bio: z.string().max(BIO_MAX, `Keep this to ${BIO_MAX} characters or fewer.`),
    meeting_url: z.string(),
    accepts_bookings: z.boolean(),
  })
  .superRefine((values, ctx) => {
    const problem = meetingLinkProblem(values.meeting_url);
    if (problem) {
      ctx.addIssue({ code: "custom", path: ["meeting_url"], message: problem });
    } else if (values.accepts_bookings && values.meeting_url.trim() === "") {
      ctx.addIssue({
        code: "custom",
        path: ["meeting_url"],
        message: MEETING_LINK_REQUIRED,
      });
    }
  });
export type ProfileValues = z.infer<typeof profileSchema>;

const slotMinutesField = z
  .string()
  .trim()
  .regex(/^\d{1,3}$/, "Enter the slot length in whole minutes.")
  .refine((v) => Number(v) >= SLOT_MIN && Number(v) <= SLOT_MAX, {
    message: `Enter a number from ${SLOT_MIN} to ${SLOT_MAX}.`,
  });

export const windowSchema = z
  .object({
    weekday: z.string().regex(/^[1-7]$/, "Choose a day."),
    start_time: z.string().regex(START_TIME, "Enter a start time."),
    end_time: z.string(),
    ends_midnight: z.boolean(),
    slot_minutes: slotMinutesField,
  })
  .superRefine((values, ctx) => {
    const end = values.ends_midnight ? "24:00" : values.end_time;
    if (!END_TIME.test(end)) {
      ctx.addIssue({ code: "custom", path: ["end_time"], message: "Enter an end time." });
      return;
    }
    const span = checkSpan(values.start_time, end, Number(values.slot_minutes));
    if (!span.ok) ctx.addIssue({ code: "custom", path: ["end_time"], message: span.message });
  });
export type WindowValues = z.infer<typeof windowSchema>;

export function windowBody(values: WindowValues): Schemas["WindowIn"] {
  return {
    weekday: Number(values.weekday),
    start_time: values.start_time,
    end_time: values.ends_midnight ? "24:00" : values.end_time,
    slot_minutes: Number(values.slot_minutes),
  };
}

/** The form for time off or extra hours on one date. `today` is the India date. */
export function exceptionSchema(today: string) {
  const last = addDays(today, EXCEPTION_DAYS_AHEAD);
  return z
    .object({
      on_date: z
        .string()
        .refine(isCalendarDate, "Choose a date.")
        .refine((v) => !isCalendarDate(v) || v >= today, "Choose today or a later date.")
        .refine((v) => !isCalendarDate(v) || v <= last, "Choose a date within the next year."),
      kind: z.enum(["unavailable", "extra"]),
      whole_day: z.boolean(),
      start_time: z.string(),
      end_time: z.string(),
      ends_midnight: z.boolean(),
      slot_minutes: z.string().trim(),
      note: z.string().max(NOTE_MAX, `Keep the note to ${NOTE_MAX} characters or fewer.`),
    })
    .superRefine((values, ctx) => {
      const timed = values.kind === "extra" || !values.whole_day;
      if (!timed) return;
      const end = values.ends_midnight ? "24:00" : values.end_time;
      if (!START_TIME.test(values.start_time)) {
        ctx.addIssue({ code: "custom", path: ["start_time"], message: "Enter a start time." });
        return;
      }
      if (!END_TIME.test(end)) {
        ctx.addIssue({ code: "custom", path: ["end_time"], message: "Enter an end time." });
        return;
      }
      if (values.kind === "extra") {
        const slot = slotMinutesField.safeParse(values.slot_minutes);
        if (!slot.success) {
          ctx.addIssue({
            code: "custom",
            path: ["slot_minutes"],
            message: slot.error.issues[0]?.message ?? "Enter the slot length in whole minutes.",
          });
          return;
        }
        const span = checkSpan(values.start_time, end, Number(slot.data));
        if (!span.ok) ctx.addIssue({ code: "custom", path: ["end_time"], message: span.message });
      } else if ((minutesOfDay(end) ?? 0) <= (minutesOfDay(values.start_time) ?? 0)) {
        ctx.addIssue({
          code: "custom",
          path: ["end_time"],
          message: "The end time must be after the start time.",
        });
      }
    });
}
export type ExceptionValues = z.infer<ReturnType<typeof exceptionSchema>>;

export function exceptionBody(values: ExceptionValues): Schemas["ExceptionIn"] {
  const timed = values.kind === "extra" || !values.whole_day;
  return {
    on_date: values.on_date,
    kind: values.kind,
    start_time: timed ? values.start_time : null,
    end_time: timed ? (values.ends_midnight ? "24:00" : values.end_time) : null,
    slot_minutes: values.kind === "extra" ? Number(values.slot_minutes) : null,
    note: values.note.trim() || null,
  };
}

/** Why students cannot book this trainer right now; empty when they can. */
export function notBookableReasons(trainer: Schemas["TrainerState"]): string[] {
  const reasons: string[] = [];
  if (trainer.account_status !== "active") reasons.push("The account is blocked");
  if (!trainer.accepts_bookings) reasons.push("Not accepting bookings");
  if (!trainer.meeting_url) reasons.push("No meeting link");
  if (trainer.weekly_windows === 0) reasons.push("No weekly hours");
  if (reasons.length === 0 && !trainer.bookable) reasons.push("Not bookable");
  return reasons;
}

/** "3 sessions are already booked in this time. Time off does not cancel them: ..." */
export function bookedWarning(count: number, where = "My sessions"): string | null {
  if (count <= 0) return null;
  return `${count} ${count === 1 ? "session is" : "sessions are"} already booked in this time. Time off does not cancel them: cancel each one from ${where}.`;
}

const STAFF_MESSAGES: Record<string, string> = {
  availability_overlap: "These hours overlap other hours on the same day. Change the times.",
  too_many_windows: "That day already has the most sets of hours allowed. Remove one first.",
  too_many_exceptions: "That date already has the most entries allowed. Remove one first.",
  meeting_link_required: MEETING_LINK_REQUIRED,
  session_not_started: "This session has not started yet. You can mark it once it has begun.",
  booking_state:
    "This session has changed since the page loaded, so that is no longer possible. The list has been refreshed.",
};

/** What to tell a trainer or an admin when the API refuses a counselling change. */
export function staffProblem(error: unknown): string {
  if (!(error instanceof ApiError)) return "Something went wrong. Please try again.";
  const known = STAFF_MESSAGES[error.code];
  if (known) return known;
  if (error.retryable) return "We could not save that. Check your connection and try again.";
  if (error.kind === "not_found") return "That was not found. It may have been removed.";
  // invalid_window, invalid_exception and field errors: the API's own sentence says what to fix.
  const detail = error.details.find((d) => d.message)?.message;
  return error.code === "validation_error" && detail ? detail : error.message;
}
