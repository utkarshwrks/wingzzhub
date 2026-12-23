"use client";

import createClient from "openapi-fetch";

import { CSRF_HEADER, CSRF_HEADER_VALUE } from "@/lib/security";

import { ApiError, NetworkError, parseRetryAfter, type ApiErrorBody } from "./errors";
import type { paths } from "./schema";

/**
 * Typed API client for the browser. It calls our own origin; the web server
 * attaches the session. There is no token in browser code.
 */
export const api = createClient<paths>({
  baseUrl: "",
  headers: { [CSRF_HEADER]: CSRF_HEADER_VALUE },
  credentials: "same-origin",
});

/** Runs one API call and turns every failure into an ApiError. */
export async function unwrap<T>(
  request: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  let result: { data?: T; error?: unknown; response: Response };
  try {
    result = await request;
  } catch {
    throw new NetworkError();
  }
  if (!result.response.ok) {
    const body = (result.error as { error?: ApiErrorBody } | undefined)?.error ?? null;
    // Tests hand in bare responses; a real one always has headers.
    const wait = result.response.headers?.get("Retry-After");
    throw new ApiError(result.response.status, body, parseRetryAfter(wait));
  }
  return result.data as T;
}
