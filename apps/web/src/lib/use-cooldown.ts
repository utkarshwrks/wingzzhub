"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export interface Cooldown {
  /** True while the wait is not over: keep the button disabled. */
  active: boolean;
  /** Starts (or restarts) a wait of this many seconds. */
  start: (seconds: number) => void;
}

/**
 * A short wait the server asked for (`Retry-After`): the button that was
 * refused stays disabled until it is over, then comes back by itself.
 */
export function useCooldown(): Cooldown {
  const [active, setActive] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const start = useCallback((seconds: number) => {
    if (timer.current) clearTimeout(timer.current);
    if (!(seconds > 0)) {
      setActive(false);
      return;
    }
    setActive(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      setActive(false);
    }, seconds * 1000);
  }, []);

  return { active, start };
}
