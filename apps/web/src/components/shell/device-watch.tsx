"use client";

import { useEffect } from "react";

import { api } from "@/lib/api/client";

const EVERY_MS = 45_000;

// A full page load on purpose: the sign-out route clears the session cookies.
const leave = (path: string) => window.location.replace(new URL(path, window.location.origin));

/**
 * Where an open tab must go after the API's answer to the device check, or
 * null to stay. The API decides; this only reads its answer:
 *
 * - 401 (signed out elsewhere, session ended, account removed): sign out here.
 * - 403 `account_blocked`: sign out here and say access is on hold.
 * - 200 with `current: false`: the account was opened on another device.
 *
 * Any other refusal (a rate limit, the API being down, a forced password
 * change) leaves the tab alone; the next check decides.
 */
export function leaveFor(
  status: number,
  code: string | undefined,
  current: boolean | undefined,
): string | null {
  if (status === 401) return "/auth/expired";
  if (status === 403 && code === "account_blocked") return "/auth/expired?reason=blocked";
  if (status >= 200 && status < 300 && current === false) return "/auth/expired?reason=device";
  return null;
}

/**
 * A student account works on one device at a time, and can be put on hold by
 * the academy. This asks the API, every 45 seconds and whenever the tab is
 * looked at again, whether this session may still be used here, and signs out
 * when it may not. The API refuses the old device and a blocked account
 * regardless; this only makes the screen say so promptly.
 */
export function DeviceWatch({
  onLeave = leave,
}: {
  /** Where to send the tab. Only tests pass this; the default is a full page load. */
  onLeave?: (path: string) => void;
} = {}) {
  useEffect(() => {
    let stopped = false;
    let busy = false;
    const check = async () => {
      if (stopped || busy || document.visibilityState !== "visible") return;
      busy = true;
      try {
        const { data, error, response } = await api.GET("/api/v1/me/device");
        if (stopped) return;
        const code = (error as { error?: { code?: string } } | undefined)?.error?.code;
        const next = leaveFor(response.status, code, data?.current);
        if (next) {
          stopped = true;
          onLeave(next);
        }
      } catch {
        // Offline: try again on the next tick.
      } finally {
        busy = false;
      }
    };
    const timer = window.setInterval(check, EVERY_MS);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, [onLeave]);
  return null;
}
