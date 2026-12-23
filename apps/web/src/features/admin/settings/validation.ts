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

/** "booking_max_upcoming" as "Booking max upcoming", for a row's heading. */
export function settingTitle(key: string): string {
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
