import type { components } from "./schema";

export type ApiErrorBody = components["schemas"]["ErrorBody"];

/**
 * An error returned by the API, in its one error format.
 *
 * `kind` separates the cases the UI must treat differently. In particular
 * "not_found" (the thing does not exist) is never confused with "unavailable"
 * (we could not load it; try again), which the old app mixed up.
 */
export type ApiErrorKind =
  | "unauthenticated"
  | "forbidden"
  | "not_found"
  | "invalid"
  | "conflict"
  | "rate_limited"
  | "unavailable";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | null;
  readonly details: { field?: string | null; message: string }[];
  /** Seconds the server asked us to wait (`Retry-After`), when it said. */
  readonly retryAfter: number | null;

  constructor(
    status: number,
    body: Partial<ApiErrorBody> | null,
    retryAfter: number | null = null,
  ) {
    super(body?.message ?? "Something went wrong. Please try again.");
    this.name = "ApiError";
    this.status = status;
    this.code = body?.code ?? "unknown";
    this.requestId = body?.request_id ?? null;
    this.details = body?.details ?? [];
    this.retryAfter = retryAfter;
  }

  get kind(): ApiErrorKind {
    if (this.status === 401) return "unauthenticated";
    if (this.status === 403) return "forbidden";
    if (this.status === 404) return "not_found";
    if (this.status === 409) return "conflict";
    if (this.status === 429) return "rate_limited";
    if (this.status === 400 || this.status === 422) return "invalid";
    return "unavailable";
  }

  /** True when trying again later could work. */
  get retryable(): boolean {
    return this.kind === "unavailable" || this.kind === "rate_limited";
  }
}

/** The API could not be reached at all (offline, timeout, API down). */
export class NetworkError extends ApiError {
  constructor() {
    super(0, {
      code: "network_error",
      message: "We could not reach WINGZHub. Check your connection and try again.",
    });
    this.name = "NetworkError";
  }
}

const MAX_WAIT_SECONDS = 3600;

/** Reads a `Retry-After` header: a number of seconds, or a date. */
export function parseRetryAfter(
  value: string | null | undefined,
  nowMs = Date.now(),
): number | null {
  if (!value) return null;
  const text = value.trim();
  let seconds: number;
  if (/^\d+$/.test(text)) {
    seconds = Number(text);
  } else {
    const at = Date.parse(text);
    if (Number.isNaN(at)) return null;
    seconds = Math.ceil((at - nowMs) / 1000);
  }
  return Math.min(Math.max(seconds, 1), MAX_WAIT_SECONDS);
}

/**
 * The API (or the database behind it) is too busy to answer right now: 503
 * `service_busy`, with a `Retry-After`. Nothing was changed; the same request
 * can be sent again after the wait.
 */
export function isServiceBusy(error: unknown): boolean {
  return error instanceof ApiError && error.status === 503 && error.code === "service_busy";
}

export const SERVICE_BUSY_MESSAGE =
  "WINGZHub is busy right now. Please wait a moment and try again.";

export async function toApiError(response: Response): Promise<ApiError> {
  let body: Partial<ApiErrorBody> | null = null;
  try {
    const json = (await response.json()) as { error?: Partial<ApiErrorBody> };
    body = json.error ?? null;
  } catch {
    body = null;
  }
  return new ApiError(response.status, body, parseRetryAfter(response.headers.get("Retry-After")));
}
