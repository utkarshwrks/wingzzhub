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

export function notFoundError(message: string): ApiError {
  return new ApiError(404, { code: "not_found", message });
}
