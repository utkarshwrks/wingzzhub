import { z } from "zod";

import type { BadgeProps } from "@/components/ui/badge";
import { discountLabel } from "@/lib/referral";
import { formatDate } from "@/lib/utils";

import { isIsoDate } from "../format";
import type { Schemas } from "../queries";

export type ReferralCode = Schemas["ReferralCode"];
export type Redemption = Schemas["Redemption"];
export type CodeStatus = ReferralCode["status"];

/** The API decides the status; this is only how it reads. */
export const CODE_STATUS: Record<CodeStatus, { label: string; tone: BadgeProps["tone"] }> = {
  active: { label: "Active", tone: "success" },
  inactive: { label: "Switched off", tone: "neutral" },
  scheduled: { label: "Not started yet", tone: "info" },
  expired: { label: "Expired", tone: "warning" },
  used_up: { label: "Used up", tone: "warning" },
};

// No look-alike characters (0/O, 1/I), so a code read out loud is not mistyped.
// 32 characters: a random byte maps onto them evenly.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** A random code. The API refuses one that already exists. */
export function generateCode(length = 8): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (byte) => ALPHABET[byte % ALPHABET.length]).join("");
}

/** The link to share: it opens the sign-up page with the code filled in. */
export function signupLink(origin: string, code: string): string {
  return `${origin}/signup?ref=${encodeURIComponent(code)}`;
}

export function usesLine(code: Pick<ReferralCode, "redemptions" | "max_redemptions">): string {
  if (code.max_redemptions != null) {
    return `${code.redemptions} of ${code.max_redemptions} sign-ups used`;
  }
  if (code.redemptions === 0) return "No sign-ups yet";
  return `${code.redemptions} sign-up${code.redemptions === 1 ? "" : "s"}`;
}

export function validityLine(code: Pick<ReferralCode, "starts_on" | "expires_on">): string {
  if (code.starts_on && code.expires_on) {
    return `${formatDate(code.starts_on)} to ${formatDate(code.expires_on)}`;
  }
  if (code.starts_on) return `From ${formatDate(code.starts_on)}`;
  if (code.expires_on) return `Until ${formatDate(code.expires_on)}`;
  return "No end date";
}

export function codeDiscount(code: Pick<ReferralCode, "discount_type" | "discount_value">): string {
  return discountLabel(code.discount_type, code.discount_value);
}

const optionalDate = z
  .string()
  .refine((value) => value === "" || isIsoDate(value), "Enter a valid date.");

/** Shape and friendly messages only. The API validates everything again. */
export const referralCodeSchema = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9]{4,20}$/, "Use 4 to 20 letters and numbers, with no spaces."),
    discount_type: z.enum(["percent", "amount"]),
    discount_value: z
      .string()
      .trim()
      .regex(/^\d{1,8}(\.\d{1,2})?$/, "Enter a number, for example 10."),
    max_redemptions: z
      .string()
      .trim()
      .regex(/^(|[1-9]\d{0,5})$/, "Enter a whole number, or leave it empty for no limit."),
    starts_on: optionalDate,
    expires_on: optionalDate,
    note: z.string().trim().max(300, "Keep the note under 300 characters."),
  })
  .superRefine((values, ctx) => {
    const amount = Number(values.discount_value);
    if (Number.isFinite(amount) && amount <= 0) {
      ctx.addIssue({
        code: "custom",
        path: ["discount_value"],
        message: "Enter a discount above 0.",
      });
    } else if (values.discount_type === "percent" && amount > 100) {
      ctx.addIssue({
        code: "custom",
        path: ["discount_value"],
        message: "A percentage cannot be more than 100.",
      });
    }
    if (values.starts_on && values.expires_on && values.expires_on < values.starts_on) {
      ctx.addIssue({
        code: "custom",
        path: ["expires_on"],
        message: "The last day cannot be before the first day.",
      });
    }
  });

export type ReferralCodeValues = z.infer<typeof referralCodeSchema>;

export function valuesOf(code?: ReferralCode): ReferralCodeValues {
  return {
    code: code?.code ?? "",
    discount_type: code?.discount_type ?? "percent",
    // "10.00" reads as "10" in the box.
    discount_value: code ? String(Number(code.discount_value)) : "",
    max_redemptions: code?.max_redemptions != null ? String(code.max_redemptions) : "",
    starts_on: code?.starts_on ?? "",
    expires_on: code?.expires_on ?? "",
    note: code?.note ?? "",
  };
}

/** Everything but the code itself, which cannot change once it exists. */
export function toUpdateBody(values: ReferralCodeValues) {
  return {
    discount_type: values.discount_type,
    discount_value: values.discount_value,
    max_redemptions: values.max_redemptions ? Number(values.max_redemptions) : null,
    starts_on: values.starts_on || null,
    expires_on: values.expires_on || null,
    note: values.note || null,
  } satisfies Schemas["UpdateReferralCode"];
}

export function toCreateBody(values: ReferralCodeValues): Schemas["CreateReferralCode"] {
  return { ...toUpdateBody(values), code: values.code.toUpperCase(), is_active: true };
}

/** What became of one person's discount, in a few words. */
export function redemptionOutcome(
  r: Pick<Redemption, "applied" | "discount_amount" | "course_title">,
  formatInr: (amount: string | null | undefined) => string,
): string {
  if (!r.applied) return "Not used yet";
  return `${formatInr(r.discount_amount)} off${r.course_title ? ` ${r.course_title}` : ""}`;
}
