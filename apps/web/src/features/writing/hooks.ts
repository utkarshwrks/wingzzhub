"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "@/lib/api/errors";

import { AUTOSAVE_MS } from "./logic";

/** The device's time, refreshed on an interval, for countdowns. */
export function useNow(intervalMs: number, running = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs, running]);
  return now;
}

export type SaveState = "idle" | "waiting" | "saving" | "saved" | "retrying" | "closed";

const CLOSED_CODES = new Set(["writing_time_up", "writing_already_submitted"]);
const RETRY_MS = 6000;

/** One save at a time, the newest value only, with a retry. No React in here. */
class Autosaver<T> {
  save: (value: T) => Promise<unknown> = () => Promise.resolve();
  private pending: { value: T } | null = null;
  private timer: number | null = null;
  private inFlight: Promise<void> | null = null;
  private closed = false;

  constructor(private readonly onState: (state: SaveState) => void) {}

  private clearTimer() {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
  }

  schedule(value: T) {
    if (this.closed) return;
    this.pending = { value };
    if (!this.inFlight) this.onState("waiting");
    this.clearTimer();
    this.timer = window.setTimeout(() => void this.flush(), AUTOSAVE_MS);
  }

  async flush(): Promise<void> {
    this.clearTimer();
    if (this.inFlight) await this.inFlight;
    const next = this.pending;
    if (!next || this.closed) return;
    this.pending = null;
    this.onState("saving");
    this.inFlight = this.send(next);
    await this.inFlight;
    this.inFlight = null;
  }

  private async send(next: { value: T }): Promise<void> {
    try {
      await this.save(next.value);
      if (!this.closed) this.onState(this.pending ? "waiting" : "saved");
    } catch (error) {
      if (this.closed) return;
      if (error instanceof ApiError && error.code && CLOSED_CODES.has(error.code)) {
        this.closed = true;
        this.onState("closed");
        return;
      }
      // Keep the newest text and try again shortly.
      this.pending ??= next;
      this.onState("retrying");
      this.clearTimer();
      this.timer = window.setTimeout(() => void this.flush(), RETRY_MS);
    }
  }

  /** Stop saving: the attempt is being submitted, or the screen is going away. */
  stop() {
    this.closed = true;
    this.pending = null;
    this.clearTimer();
  }
}

/**
 * Saves the latest value a short while after the last change, one request at
 * a time. A failed save is tried again; a save the server refuses because the
 * attempt is over stops the saving for good.
 */
export function useAutosave<T>(save: (value: T) => Promise<unknown>) {
  const [state, setState] = useState<SaveState>("idle");
  const saver = useRef<Autosaver<T> | null>(null);
  const get = useCallback(() => (saver.current ??= new Autosaver<T>(setState)), []);
  useEffect(() => {
    get().save = save;
  });
  useEffect(() => () => saver.current?.stop(), []);

  const schedule = useCallback((value: T) => get().schedule(value), [get]);
  const flush = useCallback(() => get().flush(), [get]);
  const stop = useCallback(() => get().stop(), [get]);
  return { state, schedule, flush, stop };
}

export const SAVE_TEXT: Record<SaveState, string> = {
  idle: "",
  waiting: "Saving soon…",
  saving: "Saving…",
  saved: "Saved",
  retrying: "Not saved yet. Trying again…",
  closed: "",
};
