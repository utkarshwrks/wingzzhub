/**
 * Where a page request goes before any page runs: on, to the login page, or
 * (for a signed-out visitor at the front door) to the public landing page.
 *
 * Kept apart from `src/proxy.ts` so that every case can be unit-tested. This
 * is a convenience gate only: the API checks every request again.
 */

/** Pages a signed-out visitor may open. Everything else needs a session. */
export const PUBLIC_PATHS = ["/login", "/signup", "/forgot-password", "/auth/"];
/** Pages that make no sense once signed in. */
export const SIGNED_OUT_ONLY = ["/login", "/signup", "/forgot-password"];
/**
 * The file route of the landing page. Nobody is ever sent to this address:
 * signed-out visitors see it at "/", and asking for it by name goes to "/".
 */
export const LANDING_PATH = "/welcome";

export type RouteDecision =
  | { kind: "continue" }
  /** Show another page's content without changing the address. */
  | { kind: "rewrite"; path: string }
  /** `next` is the page to come back to after signing in. */
  | { kind: "redirect"; path: string; next?: string };

export function isPublicPath(pathname: string, designPreview = false): boolean {
  if (designPreview && pathname.startsWith("/design")) return true;
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(p));
}

export function decideRoute({
  pathname,
  signedIn,
  designPreview = false,
}: {
  pathname: string;
  signedIn: boolean;
  designPreview?: boolean;
}): RouteDecision {
  // The gateway answers API calls itself (401 without a session).
  if (pathname.startsWith("/api/")) return { kind: "continue" };
  // One address for the front door, whoever asks.
  if (pathname === LANDING_PATH || pathname.startsWith(`${LANDING_PATH}/`)) {
    return { kind: "redirect", path: "/" };
  }
  if (!signedIn) {
    if (pathname === "/") return { kind: "rewrite", path: LANDING_PATH };
    if (!isPublicPath(pathname, designPreview)) {
      return { kind: "redirect", path: "/login", next: pathname };
    }
    return { kind: "continue" };
  }
  if (SIGNED_OUT_ONLY.includes(pathname)) return { kind: "redirect", path: "/" };
  return { kind: "continue" };
}

/** The least time between two wake-up nudges to the API from one server copy. */
export const WAKE_EVERY_MS = 60_000;

/**
 * Whether to nudge the API now. `last` is when this copy last did (0: never).
 * A clock that went backwards counts as due.
 */
export function wakeDue(now: number, last: number): boolean {
  return last === 0 || now < last || now - last >= WAKE_EVERY_MS;
}
