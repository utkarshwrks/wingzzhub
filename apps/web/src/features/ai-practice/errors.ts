import { ApiError, isServiceBusy, SERVICE_BUSY_MESSAGE } from "@/lib/api/errors";

/**
 * What an AI practice error means for the screen. Each kind has its own
 * behaviour; the wording is fixed here so every screen says the same thing.
 */
export type ProblemKind =
  | "coming_soon"
  | "daily_limit"
  | "busy"
  | "service_busy"
  | "rephrase"
  | "session_ended"
  | "turn_limit"
  | "nothing_to_review"
  | "out_of_order"
  | "in_progress"
  | "too_short"
  | "rate_limited"
  | "invalid"
  | "not_found"
  | "offline"
  | "unknown";

export interface Problem {
  kind: ProblemKind;
  message: string;
  /** Seconds to wait before trying again; null when there is nothing to wait for. */
  retryAfter: number | null;
  /** True when the same request may work if sent again. */
  retryable: boolean;
  /** Problems the API found with single fields, by field name. */
  fields: Record<string, string>;
}

/**
 * The daily limit met in the middle of a session (an answer, the finish, a
 * speech), not at its start. The API counts every request it makes to the AI
 * provider, so the day's allowance can run out part-way through.
 */
export const DAILY_LIMIT_MID_SESSION =
  "You have reached today's limit for AI practice. Come back tomorrow.";

export const MESSAGES = {
  daily_limit: "You have used today's practice sessions. Come back tomorrow.",
  busy: "The AI coach is busy right now. Please try again in a little while.",
  service_busy: SERVICE_BUSY_MESSAGE,
  rephrase: "Please rephrase your answer.",
  session_ended: "This practice session has ended. Please start a new one.",
  turn_limit: "This practice session has reached its length. Finish it for feedback.",
  nothing_to_review: "Answer at least one question to get feedback.",
  out_of_order: "That question is not waiting for an answer.",
  in_progress: "Your last request is still being processed. Please wait a moment.",
  too_short: "That was very short. Please say a little more so there is something to review.",
  rate_limited: "Too many requests. Please wait a moment and try again.",
  invalid: "Some fields are not valid.",
  not_found: "We could not find that practice session.",
  offline: "We could not reach WINGZHub. Check your connection and try again.",
  unknown: "Something went wrong. Please try again.",
} as const;

const BUSY_DEFAULT_WAIT = 30;
const RATE_DEFAULT_WAIT = 10;
/** How long to hold the button when the server is still working on the last request. */
export const IN_PROGRESS_WAIT = 3;

/** "Coming soon": the feature is not open to this person, or no AI provider is set up. */
export function isComingSoon(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    ((error.status === 403 && error.code === "feature_not_available") ||
      (error.status === 503 && error.code === "ai_not_configured"))
  );
}

export function errorCode(error: unknown): string | null {
  return error instanceof ApiError ? error.code : null;
}

function waitOf(error: ApiError): number | null {
  const wait = error.retryAfter;
  return typeof wait === "number" && wait > 0 ? wait : null;
}

function problem(
  kind: Exclude<ProblemKind, "coming_soon">,
  extra: Partial<Omit<Problem, "kind">> = {},
): Problem {
  return {
    kind,
    message: MESSAGES[kind],
    retryAfter: null,
    retryable: false,
    fields: {},
    ...extra,
  };
}

/** Sorts any failure of an AI call into the case the screen must handle. */
export function toProblem(error: unknown): Problem {
  if (!(error instanceof ApiError)) return problem("unknown", { retryable: true });
  if (isComingSoon(error)) {
    return { kind: "coming_soon", message: "", retryAfter: null, retryable: false, fields: {} };
  }
  // Any route can say this: the API could not get to the database in time.
  if (isServiceBusy(error)) {
    return problem("service_busy", {
      retryAfter: waitOf(error) ?? RATE_DEFAULT_WAIT,
      retryable: true,
    });
  }
  switch (error.code) {
    case "daily_limit":
      return problem("daily_limit");
    case "ai_busy":
      return problem("busy", { retryAfter: waitOf(error) ?? BUSY_DEFAULT_WAIT, retryable: true });
    case "ai_rephrase":
      return problem("rephrase");
    case "session_not_active":
      return problem("session_ended");
    case "turn_limit":
      return problem("turn_limit");
    case "nothing_to_review":
      return problem("nothing_to_review");
    case "turn_out_of_order":
      return problem("out_of_order");
    case "ai_in_progress":
      return problem("in_progress", { retryAfter: IN_PROGRESS_WAIT, retryable: true });
    case "speech_too_short":
      return problem("too_short");
    case "rate_limited":
      return problem("rate_limited", {
        retryAfter: waitOf(error) ?? RATE_DEFAULT_WAIT,
        retryable: true,
      });
    case "network_error":
      return problem("offline", { retryable: true });
    default:
  }
  if (error.kind === "rate_limited") {
    return problem("rate_limited", {
      retryAfter: waitOf(error) ?? RATE_DEFAULT_WAIT,
      retryable: true,
    });
  }
  if (error.kind === "invalid") {
    const fields: Record<string, string> = {};
    let general: string | null = null;
    for (const detail of error.details) {
      // The API names body fields "body.answer" or "answer": keep the last part.
      const name = detail.field?.split(".").pop();
      if (name) fields[name] ??= detail.message;
      else general ??= detail.message;
    }
    return problem("invalid", { fields, message: general ?? MESSAGES.invalid });
  }
  if (error.kind === "not_found") return problem("not_found");
  if (error.retryable) {
    return problem("unknown", { retryAfter: waitOf(error), retryable: true });
  }
  return problem("unknown");
}
