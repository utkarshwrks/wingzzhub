"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The quiz countdown.
 *
 * The server owns the deadline and tells us how many seconds are left. We
 * count down from that with a clock that only moves forward
 * (`performance.now()`), not the device's wall clock, so changing the phone's
 * time does nothing. Every answer the server saves comes back with the
 * seconds left, and the countdown is corrected from it.
 */

export type MonotonicNow = () => number;

export const monotonicNow: MonotonicNow = () => performance.now();

/** The moment (on the monotonic clock, in ms) when the time runs out. */
export function deadlineFrom(remainingSeconds: number, now: number): number {
  return now + Math.max(0, remainingSeconds) * 1000;
}

/** Whole seconds left, rounded up so "0" is only shown when time is really over. */
export function secondsLeft(deadline: number, now: number): number {
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

export interface CountdownOptions {
  /** Seconds left according to the server when the attempt was loaded. */
  remainingSeconds: number;
  /** Called once, when the time reaches zero. */
  onExpire: () => void;
  /** Called once, when `warnAt` seconds or fewer are left. */
  onWarn?: () => void;
  warnAt?: number;
  now?: MonotonicNow;
  tickMs?: number;
}

export function useCountdown({
  remainingSeconds,
  onExpire,
  onWarn,
  warnAt = 60,
  now = monotonicNow,
  tickMs = 250,
}: CountdownOptions): { secondsLeft: number; sync: (remainingSeconds: number) => void } {
  const [left, setLeft] = useState(() => Math.max(0, Math.ceil(remainingSeconds)));
  const deadline = useRef<number | null>(null);
  const callbacks = useRef({ onExpire, onWarn });
  useEffect(() => {
    callbacks.current = { onExpire, onWarn };
  }, [onExpire, onWarn]);

  useEffect(() => {
    deadline.current = deadlineFrom(remainingSeconds, now());
    let warned = false;
    let expired = false;
    const tick = () => {
      if (deadline.current === null || expired) return;
      const seconds = secondsLeft(deadline.current, now());
      setLeft(seconds);
      if (seconds <= warnAt && seconds > 0 && !warned) {
        warned = true;
        callbacks.current.onWarn?.();
      }
      if (seconds <= 0) {
        expired = true;
        callbacks.current.onExpire();
      }
    };
    const timer = setInterval(tick, tickMs);
    return () => clearInterval(timer);
  }, [remainingSeconds, now, warnAt, tickMs]);

  /** Corrects the countdown from a fresh server answer. */
  const sync = useCallback(
    (fresh: number) => {
      deadline.current = deadlineFrom(fresh, now());
    },
    [now],
  );

  return { secondsLeft: left, sync };
}
