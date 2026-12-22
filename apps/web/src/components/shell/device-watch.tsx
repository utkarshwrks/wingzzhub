"use client";

import { useEffect } from "react";

import { api } from "@/lib/api/client";

const EVERY_MS = 45_000;

// A full page load on purpose: the sign-out route clears the session cookies.
const leave = (path: string) => window.location.replace(new URL(path, window.location.origin));

/**
 * A student account works on one device at a time. This asks the API, every
 * 45 seconds and whenever the tab is looked at again, whether this device is
 * still the current one, and signs out here when the account was opened
 * elsewhere. The API refuses paid content from the old device regardless; this
 * only makes the screen say so promptly.
 */
export function DeviceWatch() {
  useEffect(() => {
    let stopped = false;
    let busy = false;
    const check = async () => {
      if (stopped || busy || document.visibilityState !== "visible") return;
      busy = true;
      try {
        const { data, response } = await api.GET("/api/v1/me/device");
        if (stopped) return;
        if (response.status === 401) leave("/auth/expired");
        else if (response.ok && data && !data.current) {
          leave("/auth/expired?reason=device");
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
  }, []);
  return null;
}
