/**
 * The parts of the lesson player that are plain logic, kept apart from the
 * <video> element so they can be tested: when to save the position, and how
 * often a fresh media link may be asked for.
 */

export interface PositionSaver {
  /** Called as the media plays. Saves at most once per interval. */
  tick(position: number): void;
  /** Pause, page hidden, leaving: save now unless the position is already saved. */
  flush(position: number, options?: { leaving?: boolean }): void;
}

export interface PositionSaverOptions {
  /** Sends one position to the API. `leaving` asks for a request that outlives the page. */
  save: (positionSeconds: number, leaving: boolean) => Promise<unknown>;
  /** A clock in milliseconds that only moves forward. */
  now: () => number;
  /** The position the API already has, so it is not sent again. */
  initial?: number | null;
  intervalMs?: number;
  onError?: (error: unknown) => void;
}

/**
 * Remembers where the student stopped without flooding the API:
 * one save per ten seconds while playing, one on pause or page hide, never the
 * same second twice, and never two requests at once (the newest position
 * waits for the one in flight and replaces any older one waiting).
 */
export function createPositionSaver({
  save,
  now,
  initial = null,
  intervalMs = 10_000,
  onError,
}: PositionSaverOptions): PositionSaver {
  let lastSaved: number | null = initial === null ? null : Math.floor(initial);
  // Set by the first tick, so the first save comes one interval into playback.
  let lastSentAt: number | null = null;
  let inFlight = false;
  let waiting: number | null = null;

  const send = (position: number, leaving: boolean) => {
    inFlight = !leaving;
    lastSentAt = now();
    const previous = lastSaved;
    lastSaved = position;
    save(position, leaving)
      .catch((error: unknown) => {
        // Not saved after all: let a later tick send it again.
        if (lastSaved === position) lastSaved = previous;
        onError?.(error);
      })
      .finally(() => {
        if (leaving) return;
        inFlight = false;
        const next = waiting;
        waiting = null;
        if (next !== null && next !== lastSaved) send(next, false);
      });
  };

  const push = (raw: number, leaving: boolean) => {
    if (!Number.isFinite(raw)) return;
    const position = Math.max(0, Math.floor(raw));
    if (position === lastSaved) return;
    if (inFlight && !leaving) {
      waiting = position;
      return;
    }
    send(position, leaving);
  };

  return {
    tick(position) {
      if (lastSentAt === null) lastSentAt = now();
      else if (now() - lastSentAt >= intervalMs) push(position, false);
    },
    flush(position, options) {
      push(position, options?.leaving ?? false);
    },
  };
}

export class LinkRetriesExhausted extends Error {
  constructor() {
    super("The file could not be played after several tries.");
    this.name = "LinkRetriesExhausted";
  }
}

export interface LinkRefresher {
  /** A fresh link, or LinkRetriesExhausted when too many in a row did not play. */
  next(): Promise<string>;
  /** Playback is moving again: the next failure starts a new count. */
  succeeded(): void;
  /** The student pressed "Try again": start a new count. */
  reset(): void;
}

/**
 * Media links are short-lived on purpose, so a long pause or a seek can find
 * the link expired. The player then asks for a new one. This caps how many
 * links in a row may be requested without playback succeeding, so a file that
 * is really broken ends in a clear error instead of an endless loop.
 */
export function createLinkRefresher({
  fetchLink,
  maxAttempts = 4,
}: {
  fetchLink: () => Promise<string>;
  maxAttempts?: number;
}): LinkRefresher {
  let attempts = 0;
  return {
    async next() {
      if (attempts >= maxAttempts) throw new LinkRetriesExhausted();
      attempts += 1;
      return fetchLink();
    },
    succeeded() {
      attempts = 0;
    },
    reset() {
      attempts = 0;
    },
  };
}

/** Where to put the playhead after (re)loading: not past the end, not negative. */
export function resumePoint(saved: number | null | undefined, duration: number): number {
  if (!saved || saved <= 0 || !Number.isFinite(saved)) return 0;
  if (Number.isFinite(duration) && duration > 0 && saved >= duration - 3) return 0;
  return saved;
}
