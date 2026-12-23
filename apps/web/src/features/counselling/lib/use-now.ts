"use client";

import { useEffect, useState } from "react";

/**
 * The current time, refreshed every half minute so "upcoming" and "today" stay true.
 *
 * `startAt` is for a screen the server sent already drawn: the first drawing
 * in the browser then uses the server's clock, as the server's own drawing
 * did, and moves to this device's clock straight after.
 */
export function useNow(intervalMs = 30_000, startAt?: number): number {
  const [now, setNow] = useState(() => startAt ?? Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = startAt === undefined ? undefined : window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, intervalMs);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [intervalMs, startAt]);
  return now;
}
