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

  constructor(status: number, body: Partial<ApiErrorBody> | null) {
    super(body?.message ?? "Something went wrong. Please try again.");
    this.name = "ApiError";
    this.status = status;
    this.code = body?.code ?? "unknown";
    this.requestId = body?.request_id ?? null;
    this.details = body?.details ?? [];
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

export async function toApiError(response: Response): Promise<ApiError> {
  let body: Partial<ApiErrorBody> | null = null;
  try {
    const json = (await response.json()) as { error?: Partial<ApiErrorBody> };
    body = json.error ?? null;
  } catch {
    body = null;
  }
  return new ApiError(response.status, body);
}
