/**
 * Referral codes: what a person may type, and how a discount reads. Shared by
 * the sign-up form, the server actions and the admin screens. The API decides
 * whether a code can be used; this only shapes text.
 */

export type DiscountType = "percent" | "amount";

/** Letters and digits, with spaces or hyphens between them. The API's own rule. */
export const REFERRAL_CODE_SHAPE = /^[A-Za-z0-9][A-Za-z0-9 -]{0,39}$/;

/** A code as it is stored: capitals, no spaces or hyphens. */
export function normalizeReferralCode(typed: string): string {
  return typed.replace(/[\s-]/g, "").toUpperCase();
}

/** "10% off" or "₹500 off". */
export function discountLabel(type: DiscountType, value: string | number): string {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "a discount";
  return type === "percent"
    ? `${amount}% off`
    : `₹${amount.toLocaleString("en-IN", { maximumFractionDigits: 2 })} off`;
}
