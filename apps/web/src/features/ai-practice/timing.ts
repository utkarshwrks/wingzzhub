"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** A clock that only moves forward, so changing the device's time does nothing. */
export type Now = () => number;
export const monotonicNow: Now = () => performance.now();

/** Whole seconds left, rounded up so "0" is shown only when the time is really over. */
export function secondsLeft(deadline: number, now: number): number {
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

/** Whole seconds between two readings of the monotonic clock. */
export function elapsedSeconds(startedAt: number, now: number): number {
  return Math.max(0, Math.round((now - startedAt) / 1000));
}

/**
 * What a screen reader is told about a countdown: only at a few moments
 * (30 and 10 seconds left), never every second.
 */
export function countdownAnnouncement(left: number | null, what: string): string {
  if (left === null) return "";
  if (left <= 0) return `${what} is over.`;
  if (left <= 10) return `10 seconds of ${what} left.`;
  if (left <= 30) return `30 seconds of ${what} left.`;
  return "";
}

interface Running {
  deadline: number;
  /** The clock reading the screen was last drawn from. */
  at: number;
}

export interface Countdown {
  /** Seconds left; null when the countdown is not running. */
  secondsLeft: number | null;
  running: boolean;
  start: (seconds: number) => void;
  stop: () => void;
}

/**
 * A countdown worked out from timestamps, never from the number of ticks, so
 * it is right after the tab was in the background or the phone slept: the
 * browser may delay the ticks, but each one reads the clock again.
 */
export function useCountdown(
  onExpire?: () => void,
  { now = monotonicNow, tickMs = 250 }: { now?: Now; tickMs?: number } = {},
): Countdown {
  const [running, setRunning] = useState<Running | null>(null);
  const expire = useRef(onExpire);
  useEffect(() => {
    expire.current = onExpire;
  }, [onExpire]);

  const deadline = running?.deadline ?? null;
  // The deadline that has already run out, so its end is reported only once.
  const expired = useRef<number | null>(null);
  useEffect(() => {
    if (deadline === null) return;
    const tick = () => {
      if (expired.current === deadline) return;
      const at = now();
      setRunning((current) => {
        if (!current || current.deadline !== deadline) return current;
        return secondsLeft(deadline, at) === secondsLeft(deadline, current.at)
          ? current
          : { deadline, at };
      });
      if (at >= deadline) {
        expired.current = deadline;
        expire.current?.();
      }
    };
    const timer = setInterval(tick, tickMs);
    // Coming back to the tab: catch up at once instead of waiting for a tick.
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [deadline, now, tickMs]);

  const start = useCallback(
    (seconds: number) => {
      const at = now();
      expired.current = null;
      setRunning({ deadline: at + Math.max(0, seconds) * 1000, at });
    },
    [now],
  );
  const stop = useCallback(() => setRunning(null), []);

  return {
    secondsLeft: running ? secondsLeft(running.deadline, running.at) : null,
    running: running !== null,
    start,
    stop,
  };
}
