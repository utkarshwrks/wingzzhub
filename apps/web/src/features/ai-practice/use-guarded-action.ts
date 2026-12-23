"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { Problem } from "./errors";
import { useAiProblems } from "./gate";
import { useCountdown } from "./timing";

interface Action {
  label: string;
  work: () => Promise<void>;
  autoRetry: boolean;
}

/** How many times a request the server is still working on is tried again by itself. */
const MAX_AUTO_RETRIES = 5;

export interface GuardedAction {
  /**
   * Runs `work` unless something is already running. A second tap while the
   * first request is on its way does nothing at all.
   *
   * `autoRetry` is for requests the API treats as safe to repeat: when the
   * server says the last request is still being processed, the same request
   * is sent again after a short wait, with the buttons kept disabled.
   */
  run: (label: string, work: () => Promise<void>, options?: { autoRetry?: boolean }) => void;
  /** Sends the last request again. */
  retry: () => void;
  /** The label of the request on its way, or null. */
  pending: string | null;
  problem: Problem | null;
  clearProblem: () => void;
  /** Seconds until the retry button is enabled; 0 when it may be pressed. */
  waitSeconds: number;
  /** True while nothing may be sent: a request is running, or the wait is not over. */
  locked: boolean;
}

/**
 * One request at a time, with the error turned into a `Problem` and the
 * server's `Retry-After` turned into a countdown.
 */
export function useGuardedAction(): GuardedAction {
  const toProblem = useAiProblems();
  const running = useRef(false);
  const last = useRef<Action | null>(null);
  const autoRetries = useRef(0);
  const waitingOnServer = useRef(false);
  const [pending, setPending] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const execute = useRef<(action: Action) => void>(() => {});

  const wait = useCountdown(() => {
    const action = last.current;
    if (waitingOnServer.current && action?.autoRetry && autoRetries.current < MAX_AUTO_RETRIES) {
      autoRetries.current += 1;
      execute.current(action);
    }
  });
  const { start: startWait, stop: stopWait } = wait;

  const exec = useCallback(
    (action: Action) => {
      if (running.current) return;
      running.current = true;
      last.current = action;
      waitingOnServer.current = false;
      setPending(action.label);
      setProblem(null);
      stopWait();
      void (async () => {
        try {
          await action.work();
          autoRetries.current = 0;
        } catch (error) {
          const found = toProblem(error);
          if (found) {
            waitingOnServer.current = found.kind === "in_progress";
            setProblem(found);
            if (found.retryAfter) startWait(found.retryAfter);
          }
        } finally {
          running.current = false;
          setPending(null);
        }
      })();
    },
    [toProblem, startWait, stopWait],
  );
  useEffect(() => {
    execute.current = exec;
  }, [exec]);

  const run = useCallback<GuardedAction["run"]>(
    (label, work, options) => {
      autoRetries.current = 0;
      exec({ label, work, autoRetry: options?.autoRetry ?? false });
    },
    [exec],
  );
  const retry = useCallback(() => {
    if (last.current) exec(last.current);
  }, [exec]);
  const clearProblem = useCallback(() => {
    setProblem(null);
    stopWait();
  }, [stopWait]);

  const waitSeconds = wait.secondsLeft ?? 0;
  return {
    run,
    retry,
    pending,
    problem,
    clearProblem,
    waitSeconds,
    locked: pending !== null || waitSeconds > 0,
  };
}
