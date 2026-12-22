import type { BadgeProps } from "@/components/ui/badge";
import type { components } from "@/lib/api/schema";

/**
 * Shows an amount exactly as the API sent it ("125000.50" → "₹1,25,000.50").
 *
 * The work is done on the digits as text. The amount is never turned into a
 * floating-point number, so nothing can be rounded or drift by a paisa, and
 * no total is ever added up here: totals come from the API.
 */
export function formatInr(amount: string | null | undefined): string {
  if (amount === null || amount === undefined) return "—";
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(amount.trim());
  if (!match) return amount;
  const [, sign, whole = "0", fraction = ""] = match;
  const digits = whole.replace(/^0+(?=\d)/, "");
  // Indian grouping: the last three digits, then pairs.
  const head = digits.slice(0, -3);
  const tail = digits.slice(-3);
  const grouped = head ? `${head.replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${tail}` : tail;
  const paise = /^0*$/.test(fraction) ? "" : `.${fraction.padEnd(2, "0")}`;
  return `${sign}₹${grouped}${paise}`;
}

type FeeState = components["schemas"]["MyFees"]["state"];
type PaymentMode = components["schemas"]["MyPayment"]["mode"];

/** Words for the state the API decided. */
export const FEE_STATE: Record<FeeState, { label: string; tone: BadgeProps["tone"] }> = {
  no_fee: { label: "No fee set", tone: "neutral" },
  not_paid: { label: "Not paid", tone: "danger" },
  partly_paid: { label: "Partly paid", tone: "warning" },
  cleared: { label: "Cleared", tone: "success" },
};

export const PAYMENT_MODE: Record<PaymentMode, string> = {
  upi: "UPI",
  bank_transfer: "Bank transfer",
  cash: "Cash",
  card: "Card",
  other: "Other",
};
