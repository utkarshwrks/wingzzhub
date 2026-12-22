import { isTransientError } from "../home/access";

/**
 * Saves quiz answers one at a time, in the background, and never drops one.
 *
 * Each choice goes into a queue keyed by question, so choosing again before
 * the first save finished simply replaces what will be sent. If the network
 * fails, the answer stays queued and is retried with growing pauses (and at
 * once when the student presses "Retry now"). Errors that retrying cannot fix
 * (time over, already submitted, signed out) stop the queue and are handed to
 * the screen.
 */

export interface SaveSnapshot {
  /** Answers chosen but not yet confirmed by the server. */
  unsaved: number;
  /** The last try failed; the queue is waiting to retry. */
  failing: boolean;
  /** Ids of the questions whose answers are not confirmed. */
  questionIds: readonly string[];
}

export interface AnswerSaverOptions {
  save: (
    questionId: string,
    selectedIndex: number | null,
  ) => Promise<{ remaining_seconds: number }>;
  onChange: (snapshot: SaveSnapshot) => void;
  /** Every confirmed save carries the server's seconds left. */
  onSynced?: (remainingSeconds: number) => void;
  /** An error retrying cannot fix. The queue has stopped. */
  onFatal?: (error: unknown) => void;
  /** Pause before retry number `attempt` (1, 2, 3...). */
  retryDelayMs?: (attempt: number) => number;
}

export const defaultRetryDelayMs = (attempt: number): number =>
  Math.min(1000 * 2 ** (attempt - 1), 15_000);

export class AnswerSaver {
  private readonly pending = new Map<string, number | null>();
  private readonly waiters = new Set<() => void>();
  private running = false;
  private stopped = false;
  private failing = false;
  private wake: (() => void) | null = null;

  constructor(private readonly options: AnswerSaverOptions) {}

  /** Queue the latest answer for a question (`null` clears it). */
  set(questionId: string, selectedIndex: number | null): void {
    if (this.stopped) return;
    // Re-insert so the newest choice goes to the back of the queue.
    this.pending.delete(questionId);
    this.pending.set(questionId, selectedIndex);
    this.emit();
    void this.run();
  }

  /** Skip the current pause and try again now. */
  retryNow(): void {
    this.wake?.();
    void this.run();
  }

  get unsaved(): number {
    return this.pending.size;
  }

  /**
   * Waits until every answer is confirmed. Resolves false if that has not
   * happened within `timeoutMs`.
   */
  settle(timeoutMs: number): Promise<boolean> {
    if (this.pending.size === 0) return Promise.resolve(true);
    if (this.stopped) return Promise.resolve(false);
    this.retryNow();
    return new Promise((resolve) => {
      const check = () => {
        if (this.pending.size > 0 && !this.stopped) return;
        clearTimeout(timer);
        this.waiters.delete(check);
        resolve(this.pending.size === 0);
      };
      const timer = setTimeout(() => {
        this.waiters.delete(check);
        resolve(this.pending.size === 0);
      }, timeoutMs);
      this.waiters.add(check);
    });
  }

  /** Stop for good (the attempt is over, or the screen went away). */
  stop(): void {
    this.stopped = true;
    this.wake?.();
    for (const waiter of [...this.waiters]) waiter();
  }

  private emit(): void {
    this.options.onChange({
      unsaved: this.pending.size,
      failing: this.failing && this.pending.size > 0,
      questionIds: [...this.pending.keys()],
    });
    for (const waiter of [...this.waiters]) waiter();
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.wake = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.wake = done;
    });
  }

  private async run(): Promise<void> {
    if (this.running || this.stopped) return;
    this.running = true;
    let attempt = 0;
    try {
      while (!this.stopped && this.pending.size > 0) {
        const [questionId, value] = this.pending.entries().next().value as [string, number | null];
        try {
          const saved = await this.options.save(questionId, value);
          if (this.stopped) return;
          // Only done if the student has not chosen again in the meantime.
          if (this.pending.get(questionId) === value) this.pending.delete(questionId);
          attempt = 0;
          this.failing = false;
          this.options.onSynced?.(saved.remaining_seconds);
          this.emit();
        } catch (error) {
          if (this.stopped) return;
          if (!isTransientError(error)) {
            this.stopped = true;
            this.failing = true;
            this.emit();
            this.options.onFatal?.(error);
            return;
          }
          attempt += 1;
          this.failing = true;
          this.emit();
          await this.pause((this.options.retryDelayMs ?? defaultRetryDelayMs)(attempt));
        }
      }
    } finally {
      this.running = false;
    }
  }
}
