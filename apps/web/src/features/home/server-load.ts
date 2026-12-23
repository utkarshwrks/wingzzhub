import "server-only";

import { redirect } from "next/navigation";

import { ApiError } from "@/lib/api/errors";

import { DEVICE_EXPIRED_PATH, isDeviceError, isLockedError } from "./access";

export type Loaded<T> =
  { ok: true; data: T } | { ok: false; problem: "locked" | "forbidden" | "not_found" };

/**
 * Loads a page's first data on the server and sorts failures into the cases a
 * screen must treat differently:
 *
 * - another device took over, signed out or blocked: leave for the login page;
 * - not enrolled / feature not open: "locked", shown as an invitation to enrol;
 * - not allowed, not found: their own screens;
 * - anything else (API down, network): thrown to the error screen, which
 *   offers a retry and never says "not found".
 */
export async function load<T>(request: () => Promise<T>): Promise<Loaded<T>> {
  try {
    return { ok: true, data: await request() };
  } catch (error) {
    if (error instanceof ApiError) {
      if (isDeviceError(error)) redirect(DEVICE_EXPIRED_PATH);
      if (error.code === "account_blocked") redirect("/auth/expired?reason=blocked");
      if (error.kind === "unauthenticated") redirect("/auth/expired?reason=session");
      if (isLockedError(error)) return { ok: false, problem: "locked" };
      if (error.kind === "forbidden" || error.kind === "not_found") {
        return { ok: false, problem: error.kind };
      }
    }
    throw error;
  }
}

/**
 * First data for a screen that afterwards loads and reloads in the browser:
 * with it the server can send the screen already filled in, instead of a
 * placeholder that waits for the scripts to arrive and ask.
 *
 * It is a head start, not the judge. Signed out, blocked or moved to another
 * device leaves for the login page, as `load` does. Any other failure gives
 * `undefined`: the screen then asks the API itself and shows its own "closed",
 * "coming soon" or "could not load, try again" exactly as it always has.
 */
export async function seed<T>(request: () => Promise<T>): Promise<T | undefined> {
  try {
    return await request();
  } catch (error) {
    if (error instanceof ApiError) {
      if (isDeviceError(error)) redirect(DEVICE_EXPIRED_PATH);
      if (error.code === "account_blocked") redirect("/auth/expired?reason=blocked");
      if (error.kind === "unauthenticated") redirect("/auth/expired?reason=session");
    }
    return undefined;
  }
}

/**
 * Starts a request now, to be awaited later. For a page that needs both the
 * signed-in person and its own data: the two are asked for at the same time,
 * and the page still waits for the sign-in check first, so being signed out
 * or having to change a password is dealt with before any failure of this.
 */
export function early<T>(request: () => Promise<T>): Promise<T> {
  const started = request();
  // Awaited later; until then a failure must not count as unhandled.
  started.catch(() => undefined);
  return started;
}

export function notFoundError(message: string): ApiError {
  return new ApiError(404, { code: "not_found", message });
}
