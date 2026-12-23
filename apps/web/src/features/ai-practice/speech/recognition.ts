"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { getRecognitionCtor, isRecognitionSupported } from "./detect";
import type { RecognitionCtor, RecognitionLike } from "./types";

/** Why listening failed, in the cases the screen explains differently. */
export type RecognitionErrorCode =
  "not-allowed" | "no-speech" | "network" | "audio-capture" | "unknown";

export type RecognitionStatus = "idle" | "starting" | "listening";

export interface RecognitionProblem {
  code: RecognitionErrorCode;
  /** True when listening has stopped and will not restart by itself. */
  fatal: boolean;
}

/** Maps the browser's error names onto ours. Null = nothing to report. */
export function mapRecognitionError(name: string): RecognitionErrorCode | null {
  switch (name) {
    case "not-allowed":
    case "service-not-allowed":
      return "not-allowed";
    case "no-speech":
      return "no-speech";
    case "network":
      return "network";
    case "audio-capture":
      return "audio-capture";
    case "aborted":
      // We stopped it ourselves.
      return null;
    default:
      return "unknown";
  }
}

export const RECOGNITION_MESSAGES: Record<RecognitionErrorCode, string> = {
  "not-allowed":
    "The microphone is blocked for this site, so type your answer instead. To use your voice, allow the microphone in your browser's site settings.",
  "no-speech": "We did not hear anything. Check your microphone, or type your answer instead.",
  network:
    "Your browser's speech service could not be reached. Type your answer instead, or try your voice again later.",
  "audio-capture": "No microphone was found. Type your answer instead.",
  unknown: "Voice input stopped working. Type your answer instead.",
};

export interface RecognizerEvents {
  onStatus?: (status: RecognitionStatus) => void;
  /** A finished piece of speech, trimmed. */
  onFinal?: (text: string) => void;
  /** Words still being worked out; replaces the previous interim text. */
  onInterim?: (text: string) => void;
  onError?: (problem: RecognitionProblem) => void;
}

export interface RecognizerOptions {
  lang?: string;
  now?: () => number;
  /** How long `stop()` waits for the browser to hand over the last words. */
  stopTimeoutMs?: number;
}

/** A restart that ends again this quickly counts as a failed restart. */
const QUICK_END_MS = 1000;
const MAX_QUICK_ENDS = 3;

/**
 * Speech to text with the browser's own SpeechRecognition.
 *
 * Chrome ends a "continuous" session by itself after a pause, without any
 * error. While the student still wants to speak, this starts it again, so one
 * answer can span several of the browser's sessions.
 */
export class Recognizer {
  private active: RecognitionLike | null = null;
  private wanted = false;
  private interim = "";
  private status: RecognitionStatus = "idle";
  private startedAt = 0;
  private quickEnds = 0;
  private listenedMs = 0;
  private listeningSince: number | null = null;
  private stopWaiters: (() => void)[] = [];
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly lang: string;
  private readonly now: () => number;
  private readonly stopTimeoutMs: number;

  constructor(
    private readonly Ctor: RecognitionCtor,
    private readonly events: RecognizerEvents = {},
    options: RecognizerOptions = {},
  ) {
    this.lang = options.lang ?? "en-IN";
    this.now = options.now ?? (() => performance.now());
    this.stopTimeoutMs = options.stopTimeoutMs ?? 1500;
  }

  get currentStatus(): RecognitionStatus {
    return this.status;
  }

  /** Seconds spent listening since the last `resetListened()`. */
  listenedSeconds(): number {
    const running = this.listeningSince === null ? 0 : this.now() - this.listeningSince;
    return Math.round((this.listenedMs + running) / 1000);
  }

  resetListened(): void {
    this.listenedMs = 0;
    this.listeningSince = this.status === "listening" ? this.now() : null;
  }

  start(): void {
    if (this.wanted || this.active) return;
    this.wanted = true;
    this.quickEnds = 0;
    this.begin();
  }

  /** Stops listening and resolves once the last words have been delivered. */
  stop(): Promise<void> {
    this.wanted = false;
    const active = this.active;
    if (!active) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.stopWaiters.push(resolve);
      try {
        active.stop();
      } catch {
        this.finish(active);
        return;
      }
      // Already over: the browser ended it while we asked.
      if (this.active !== active) return;
      // Some browsers never fire `end`; do not leave the screen waiting.
      this.stopTimer ??= setTimeout(() => {
        this.stopTimer = null;
        if (this.active !== active) return;
        try {
          active.abort();
        } catch {
          // Nothing more can be done with it.
        }
        this.finish(active);
      }, this.stopTimeoutMs);
    });
  }

  /** Drops everything at once (leaving the page). Nothing more is reported. */
  abort(): void {
    this.wanted = false;
    const active = this.active;
    if (!active) return;
    this.detach(active);
    this.active = null;
    try {
      active.abort();
    } catch {
      // Already stopped.
    }
    this.interim = "";
    this.clearStopTimer();
    this.setStatus("idle", false);
    this.releaseWaiters();
  }

  private begin(): void {
    let recognition: RecognitionLike;
    try {
      recognition = new this.Ctor();
      recognition.lang = this.lang;
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;
    } catch {
      this.fail("unknown");
      return;
    }
    recognition.onstart = () => {
      if (this.active === recognition) this.setStatus("listening");
    };
    recognition.onresult = (event) => {
      if (this.active !== recognition) return;
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const text = result?.[0]?.transcript ?? "";
        if (result?.isFinal) {
          const final = text.trim();
          if (final) this.events.onFinal?.(final);
        } else {
          interim += text;
        }
      }
      this.quickEnds = 0;
      this.setInterim(interim);
    };
    recognition.onerror = (event) => {
      if (this.active !== recognition) return;
      const code = mapRecognitionError(event.error);
      if (code === null) return;
      if (code === "no-speech") {
        // Not the end: the browser closes this session and we open the next.
        this.events.onError?.({ code, fatal: false });
        return;
      }
      this.wanted = false;
      this.events.onError?.({ code, fatal: true });
    };
    recognition.onend = () => {
      if (this.active === recognition) this.finish(recognition);
    };

    this.active = recognition;
    this.startedAt = this.now();
    if (this.status === "idle") this.setStatus("starting");
    try {
      recognition.start();
    } catch {
      this.detach(recognition);
      this.active = null;
      this.fail("unknown");
    }
  }

  /** One browser session is over: restart it, or settle down. */
  private finish(recognition: RecognitionLike): void {
    this.detach(recognition);
    this.active = null;
    this.clearStopTimer();
    // Words that never became "final" are still words the student said.
    const leftover = this.interim.trim();
    this.setInterim("");
    if (leftover) this.events.onFinal?.(leftover);

    if (this.wanted) {
      this.quickEnds = this.now() - this.startedAt < QUICK_END_MS ? this.quickEnds + 1 : 0;
      if (this.quickEnds >= MAX_QUICK_ENDS) {
        // It keeps ending straight away: stop trying instead of looping.
        this.fail("unknown");
        return;
      }
      this.begin();
      return;
    }
    this.setStatus("idle");
    this.releaseWaiters();
  }

  private fail(code: RecognitionErrorCode): void {
    this.wanted = false;
    this.events.onError?.({ code, fatal: true });
    this.setStatus("idle");
    this.releaseWaiters();
  }

  private detach(recognition: RecognitionLike): void {
    recognition.onstart = null;
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
  }

  private setInterim(text: string): void {
    if (text === this.interim) return;
    this.interim = text;
    this.events.onInterim?.(text);
  }

  private setStatus(status: RecognitionStatus, report = true): void {
    if (status === this.status) return;
    if (status === "listening") {
      this.listeningSince = this.now();
    } else if (this.listeningSince !== null) {
      this.listenedMs += this.now() - this.listeningSince;
      this.listeningSince = null;
    }
    this.status = status;
    if (report) this.events.onStatus?.(status);
  }

  private clearStopTimer(): void {
    if (this.stopTimer !== null) clearTimeout(this.stopTimer);
    this.stopTimer = null;
  }

  private releaseWaiters(): void {
    const waiters = this.stopWaiters;
    this.stopWaiters = [];
    for (const resolve of waiters) resolve();
  }
}

const noSubscription = () => () => {};

/** False on the server and on the first browser render, so both draw the same page. */
export function useRecognitionSupported(): boolean {
  return useSyncExternalStore(noSubscription, isRecognitionSupported, () => false);
}

export interface SpeechRecognitionHook {
  supported: boolean;
  status: RecognitionStatus;
  /** Words still being worked out. */
  interim: string;
  problem: RecognitionProblem | null;
  start: () => void;
  stop: () => Promise<void>;
  /** Seconds spent listening since the last reset. */
  listenedSeconds: () => number;
  resetListened: () => void;
}

export interface SpeechRecognitionHandlers {
  onFinal: (text: string) => void;
  /** Called each time the microphone actually starts listening. */
  onListening?: () => void;
  onError?: (problem: RecognitionProblem) => void;
}

/**
 * Speech to text for a component. Audio never reaches WINGZHub: the browser
 * turns it into text, and only the text is handed to `onFinal`.
 */
export function useSpeechRecognition(handlers: SpeechRecognitionHandlers): SpeechRecognitionHook {
  const supported = useRecognitionSupported();
  const [status, setStatus] = useState<RecognitionStatus>("idle");
  const [interim, setInterim] = useState("");
  const [problem, setProblem] = useState<RecognitionProblem | null>(null);
  const recognizer = useRef<Recognizer | null>(null);
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });

  useEffect(
    () => () => {
      recognizer.current?.abort();
      recognizer.current = null;
    },
    [],
  );

  const start = useCallback(() => {
    const Ctor = getRecognitionCtor();
    if (!Ctor) {
      const missing: RecognitionProblem = { code: "unknown", fatal: true };
      setProblem(missing);
      latest.current.onError?.(missing);
      return;
    }
    recognizer.current ??= new Recognizer(Ctor, {
      onStatus: (next) => {
        setStatus(next);
        if (next === "listening") latest.current.onListening?.();
      },
      onInterim: setInterim,
      onFinal: (text) => latest.current.onFinal(text),
      onError: (found) => {
        setProblem(found);
        latest.current.onError?.(found);
      },
    });
    setProblem(null);
    recognizer.current.start();
  }, []);

  const stop = useCallback(() => recognizer.current?.stop() ?? Promise.resolve(), []);
  const listenedSeconds = useCallback(() => recognizer.current?.listenedSeconds() ?? 0, []);
  const resetListened = useCallback(() => recognizer.current?.resetListened(), []);

  return { supported, status, interim, problem, start, stop, listenedSeconds, resetListened };
}
