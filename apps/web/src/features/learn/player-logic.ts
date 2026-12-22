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

/** Playback speeds offered by the player. */
export const PLAYBACK_SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;

/** Seconds moved by one press of an arrow key. */
export const SEEK_STEP_SECONDS = 5;

const unit = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** A time as a screen reader should say it: "2 minutes 10 seconds", "1 hour 5 minutes". */
export function spokenTime(totalSeconds: number): string {
  const whole = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const seconds = whole % 60;
  const parts = [
    hours > 0 ? unit(hours, "hour") : null,
    minutes > 0 ? unit(minutes, "minute") : null,
    seconds > 0 || whole === 0 ? unit(seconds, "second") : null,
  ].filter(Boolean);
  return parts.join(" ");
}

/** What the seek slider announces: "2 minutes 10 seconds of 14 minutes". */
export function seekValueText(current: number, duration: number): string {
  if (!Number.isFinite(duration) || duration <= 0) return spokenTime(current);
  return `${spokenTime(Math.min(current, duration))} of ${spokenTime(duration)}`;
}

/** A position moved by `delta` seconds, kept inside the file. */
export function seekTarget(current: number, delta: number, duration: number): number {
  const from = Number.isFinite(current) ? current : 0;
  const end = Number.isFinite(duration) && duration > 0 ? duration : Number.POSITIVE_INFINITY;
  return Math.min(end, Math.max(0, from + delta));
}

/** Keeps a volume between silent and full. */
export function clampVolume(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1;
}

/** A speed the player offers; anything else falls back to normal speed. */
export function validSpeed(value: number): number {
  return (PLAYBACK_SPEEDS as readonly number[]).includes(value) ? value : 1;
}

export type PlayerAction =
  | { type: "toggle" }
  | { type: "seekBy"; seconds: number }
  | { type: "seekTo"; edge: "start" | "end" }
  | { type: "mute" }
  | { type: "fullscreen" };

/**
 * Where in the player a key was pressed:
 * - "player": the player box itself
 * - "button": one of its buttons (Space and Enter already press it)
 * - "seek": the seek slider
 * - "volume": the volume slider (arrows belong to it)
 * - "select": the speed menu (every key belongs to it)
 */
export type KeyPlace = "player" | "button" | "seek" | "volume" | "select";

/**
 * Keyboard shortcuts: Space or K play/pause, Left/Right 5 seconds back/forward,
 * M mute, F full screen; on the seek slider also Up/Down and Home/End.
 * Returns null when the key should be left to the browser.
 */
export function playerKeyAction(key: string, place: KeyPlace): PlayerAction | null {
  if (place === "select") return null;
  switch (key) {
    case " ":
    case "Spacebar":
      return place === "button" ? null : { type: "toggle" };
    case "k":
    case "K":
      return { type: "toggle" };
    case "m":
    case "M":
      return { type: "mute" };
    case "f":
    case "F":
      return { type: "fullscreen" };
    case "ArrowLeft":
      return place === "volume" ? null : { type: "seekBy", seconds: -SEEK_STEP_SECONDS };
    case "ArrowRight":
      return place === "volume" ? null : { type: "seekBy", seconds: SEEK_STEP_SECONDS };
    case "ArrowDown":
      return place === "seek" ? { type: "seekBy", seconds: -SEEK_STEP_SECONDS } : null;
    case "ArrowUp":
      return place === "seek" ? { type: "seekBy", seconds: SEEK_STEP_SECONDS } : null;
    case "Home":
      return place === "seek" ? { type: "seekTo", edge: "start" } : null;
    case "End":
      return place === "seek" ? { type: "seekTo", edge: "end" } : null;
    default:
      return null;
  }
}
