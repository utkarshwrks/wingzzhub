import type { FieldValues, Path, UseFormSetError } from "react-hook-form";

import { ApiError } from "@/lib/api/errors";

/** A sentence for any failure. API messages are already written for people. */
export function messageOf(
  error: unknown,
  fallback = "Something went wrong. Please try again.",
): string {
  return error instanceof ApiError ? error.message : fallback;
}

export function codeOf(error: unknown): string | null {
  return error instanceof ApiError ? error.code : null;
}

/** Field name -> first message, from the API's `details`. */
export function fieldErrorsOf(error: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!(error instanceof ApiError)) return out;
  for (const detail of error.details) {
    if (detail.field && !(detail.field in out)) out[detail.field] = detail.message;
  }
  return out;
}

/**
 * Shows the API's field errors under the matching form fields. `fields` maps
 * an API field (also matched by its first path segment, so "options.2" finds
 * "options") to the form field. Returns true when at least one was placed;
 * otherwise the caller shows the general message.
 */
export function applyFieldErrors<T extends FieldValues>(
  error: unknown,
  setError: UseFormSetError<T>,
  fields: Partial<Record<string, Path<T>>>,
): boolean {
  let placed = false;
  for (const [field, message] of Object.entries(fieldErrorsOf(error))) {
    const target = fields[field] ?? fields[field.split(".")[0] ?? ""];
    if (!target) continue;
    setError(target, { type: "server", message });
    placed = true;
  }
  return placed;
}
