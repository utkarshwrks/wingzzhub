/**
 * What to tell a person when Supabase Auth refuses a sign-up or a sign-in.
 *
 * Decided from the error's CODE and status only. The error's own text is
 * never shown and never logged: it can contain the address that was typed.
 */

export interface AuthFailure {
  code?: string | undefined;
  status?: number | undefined;
  message?: string | undefined;
}

export type SignUpProblem =
  /** Answer exactly as a successful sign-up does, so nothing is revealed about the address. */
  | { kind: "as_success" }
  | { kind: "field"; field: "email" | "password"; message: string }
  | { kind: "error"; message: string };

export const SIGN_UP_MESSAGES = {
  busy: "Too many sign-ups right now. Please try again in an hour.",
  noEmail: "We cannot send confirmation emails yet. Please contact WINGZ Academy.",
  closed: "Sign-up is closed right now. Please contact WINGZ Academy.",
  captcha: "Please complete the security check and try again.",
  weakPassword: "Please choose a stronger password.",
  badEmail: "Enter a valid email address.",
  unknown: "We could not create your account. Please try again.",
} as const;

const RATE_LIMIT_CODES = new Set(["over_email_send_rate_limit", "over_request_rate_limit"]);
// The project has no sender for real addresses, or may not write to this one.
const NO_EMAIL_CODES = new Set(["email_address_not_authorized", "email_provider_disabled"]);
// Only reported at all when email confirmation is off; never passed on.
const EXISTING_CODES = new Set(["user_already_exists", "email_exists"]);

export function signUpProblem(error: AuthFailure): SignUpProblem {
  const code = error.code ?? "";
  if (EXISTING_CODES.has(code)) return { kind: "as_success" };
  if (code === "weak_password") {
    return { kind: "field", field: "password", message: SIGN_UP_MESSAGES.weakPassword };
  }
  if (code === "email_address_invalid") {
    return { kind: "field", field: "email", message: SIGN_UP_MESSAGES.badEmail };
  }
  if (code === "captcha_failed") return { kind: "error", message: SIGN_UP_MESSAGES.captcha };
  if (RATE_LIMIT_CODES.has(code) || error.status === 429) {
    return { kind: "error", message: SIGN_UP_MESSAGES.busy };
  }
  if (NO_EMAIL_CODES.has(code)) return { kind: "error", message: SIGN_UP_MESSAGES.noEmail };
  if (code === "signup_disabled") return { kind: "error", message: SIGN_UP_MESSAGES.closed };
  // A sender that is set up wrongly answers 500 "Error sending confirmation
  // email" with the catch-all code. The text is only matched, never passed on.
  if ((error.status ?? 0) >= 500 && /sending .*(email|mail)/i.test(error.message ?? "")) {
    return { kind: "error", message: SIGN_UP_MESSAGES.noEmail };
  }
  return { kind: "error", message: SIGN_UP_MESSAGES.unknown };
}

/** One structured line for the server log: what failed, its code and status. Nothing personal. */
export function authFailureLog(event: string, error: AuthFailure): string {
  const safe = (value: string | undefined) =>
    value && /^[a-z0-9_]{1,60}$/.test(value) ? value : "unknown";
  return JSON.stringify({
    event,
    code: safe(error.code),
    status: typeof error.status === "number" ? error.status : null,
  });
}
