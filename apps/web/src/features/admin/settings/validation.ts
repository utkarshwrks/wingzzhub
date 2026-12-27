import type { Schemas } from "../queries";

export type Setting = Schemas["Setting"];

export type SettingCheck = { ok: true; value: number } | { ok: false; message: string };

/**
 * Checks what an admin typed for a setting against its allowed range. The
 * range comes from the API with the setting, and the database refuses a value
 * outside it whatever the browser sends.
 */
export function checkSettingValue(
  text: string,
  setting: Pick<Setting, "min_value" | "max_value">,
): SettingCheck {
  const typed = text.trim();
  if (typed === "") return { ok: false, message: "Enter a number." };
  if (!/^-?\d{1,9}$/.test(typed)) {
    return { ok: false, message: "Enter a whole number, with no decimals or other characters." };
  }
  const value = Number(typed);
  if (value < setting.min_value || value > setting.max_value) {
    return {
      ok: false,
      message: `Enter a number from ${setting.min_value} to ${setting.max_value}.`,
    };
  }
  return { ok: true, value };
}

/** Headings for the settings the API has today, in plain words. */
export const SETTING_TITLES: Record<string, string> = {
  counselling_max_upcoming: "Sessions a student can have booked at one time",
  counselling_max_per_week: "Sessions a student can have in one week",
  counselling_max_bookings_per_day: "Bookings a student can make in a day",
  counselling_min_notice_minutes: "Notice needed to book a session",
  counselling_cancel_cutoff_minutes: "Latest time to cancel or move a session",
  counselling_max_reschedules: "Times a session can be moved",
  counselling_horizon_days: "How far ahead sessions can be booked",
  ai_daily_mock_interview: "AI mock interviews a student can start in a day",
  ai_daily_extempore: "AI extempore rounds a student can start in a day",
  ai_max_turns: "Answers in one AI practice session",
  fun_fact_max_rounds_per_day: "Fun Fact rounds a student can start in a day",
  ai_cap_writing_review_student: "AI writing reviews a student can get in a day",
  ai_cap_writing_review_academy: "AI writing reviews for the whole academy in a day",
  ai_cap_gd_review_student: "GD bot replies a student can get in a day",
  ai_cap_gd_review_academy: "GD bot replies for the whole academy in a day",
  ai_cap_embedding_student: "Searches by meaning a student can make in a day",
  ai_cap_embedding_academy: "Embedding calls for the whole academy in a day",
  ai_index_max_attempts: "Tries before an item is marked as failed to index",
  writing_review_min_words: "Shortest writing the AI will review",
  gd_sessions_per_week: "GD brainstorming sessions a student can have in a week",
  jobs_sync_page_budget: "Pages of listings fetched from a job source in one sync",
  jobs_reconfirm_per_run: "Open listings checked again with their source in one sync",
  jobs_max_open: "Most job listings kept open at once",
  ai_cap_career_profile_student: "Resume readings by AI a student can get in a day",
  ai_cap_career_profile_academy: "Resume readings by AI for the whole academy in a day",
  ai_cap_job_explain_student: "Job match explanations a student can get in a day",
  ai_cap_job_explain_academy: "Job match explanations for the whole academy in a day",
  jobs_match_low: "Job match: lowest similarity shown as Low (hundredths)",
  jobs_match_medium: "Job match: lowest similarity shown as Medium (hundredths)",
  jobs_match_high: "Job match: lowest similarity shown as High (hundredths)",
};

/**
 * A row's heading. A setting this screen does not know yet (a newer API) is
 * shown from its key, "booking_max_upcoming" as "Booking max upcoming".
 */
export function settingTitle(key: string): string {
  const known = SETTING_TITLES[key];
  if (known) return known;
  const words = key.replace(/_/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : key;
}

/** "5 sessions", "30 minutes"; the unit is the API's own word. */
export function withUnit(value: number, unit: string): string {
  return unit ? `${value} ${unit}` : String(value);
}

const OUTBOX_KIND: Record<Schemas["OutboxMail"]["kind"], string> = {
  booking_confirmed: "Booking confirmed",
  booking_cancelled: "Booking cancelled",
  booking_rescheduled: "Booking moved",
};

export function outboxKindLabel(kind: string): string {
  return (OUTBOX_KIND as Record<string, string>)[kind] ?? kind;
}

export const OUTBOX_STATUSES = ["pending", "sending", "sent", "failed"] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export const OUTBOX_STATUS: Record<
  OutboxStatus,
  { label: string; tone: "warning" | "info" | "success" | "danger" }
> = {
  pending: { label: "Waiting", tone: "warning" },
  sending: { label: "Sending", tone: "info" },
  sent: { label: "Sent", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
};

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The result of "Send waiting emails now" in a sentence or two. */
export function sendResultMessage(result: Schemas["SendOutboxResult"]): {
  tone: "success" | "warning" | "info";
  text: string;
} {
  if (!result.configured) {
    return {
      tone: "warning",
      text: "Email is not set up yet, so nothing was sent. The messages are still waiting.",
    };
  }
  if (result.claimed === 0) {
    return { tone: "info", text: "No emails were due to be sent." };
  }
  const parts = [`${count(result.sent, "email", "emails")} sent.`];
  if (result.retry_later > 0) {
    parts.push(
      `${count(result.retry_later, "email", "emails")} could not be sent and will be tried again later.`,
    );
  }
  if (result.gave_up > 0) {
    parts.push(`${count(result.gave_up, "email", "emails")} failed for good after several tries.`);
  }
  if (result.unmarked > 0) {
    parts.push(
      `${count(result.unmarked, "email", "emails")} may have gone out without being marked as sent; check the list.`,
    );
  }
  const trouble = result.retry_later + result.gave_up + result.unmarked > 0;
  return { tone: trouble ? "warning" : "success", text: parts.join(" ") };
}
