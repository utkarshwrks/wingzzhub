/** Readers for values in the address bar. Anything can be typed there, so each one is checked. */

/** Reads a 1-based page number; anything odd becomes page 1. */
export function readPage(params: URLSearchParams): number {
  const page = Number.parseInt(params.get("page") ?? "1", 10);
  return Number.isFinite(page) && page >= 1 && page <= 4000 ? page : 1;
}

/** Reads a value that must be one of a fixed set. */
export function readChoice<T extends string>(
  params: URLSearchParams,
  name: string,
  allowed: readonly T[],
): T | null {
  const value = params.get(name);
  return value !== null && (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

/**
 * Search text as the API accepts it: trimmed and capped at 80 characters.
 *
 * Search text for people (names, phones, emails) is never read from or written
 * to the address bar. It lives in component state, so it stays out of browser
 * history and out of the host's page logs.
 */
export function cleanSearch(text: string, max = 80): string {
  return text.trim().slice(0, max);
}
