import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AiError, aiCall, aiRetry, parseRetryAfter } from "@/features/ai-practice/api";
import { isComingSoon, MESSAGES, toProblem } from "@/features/ai-practice/errors";
import {
  getRecognitionCtor,
  getSynthesis,
  isRecognitionSupported,
  isSynthesisSupported,
} from "@/features/ai-practice/speech/detect";
import {
  mapRecognitionError,
  Recognizer,
  useSpeechRecognition,
  type RecognitionProblem,
  type RecognitionStatus,
} from "@/features/ai-practice/speech/recognition";
import { pickVoice, Speaker, useSpeaker } from "@/features/ai-practice/speech/synthesis";
import type {
  RecognitionLike,
  UtteranceLike,
  VoiceLike,
} from "@/features/ai-practice/speech/types";
import {
  countdownAnnouncement,
  elapsedSeconds,
  secondsLeft,
  useCountdown,
} from "@/features/ai-practice/timing";
import { ApiError, NetworkError } from "@/lib/api/errors";

/** A stand-in for the browser's SpeechRecognition that tests drive by hand. */
class FakeRecognition implements RecognitionLike {
  static instances: FakeRecognition[] = [];
  static throwOnStart = false;
  lang = "";
  continuous = false;
  interimResults = false;
  maxAlternatives = 0;
  onstart: RecognitionLike["onstart"] = null;
  onresult: RecognitionLike["onresult"] = null;
  onerror: RecognitionLike["onerror"] = null;
  onend: RecognitionLike["onend"] = null;
  started = 0;
  stopped = 0;
  aborted = 0;

  constructor() {
    FakeRecognition.instances.push(this);
  }
  start() {
    if (FakeRecognition.throwOnStart) throw new Error("InvalidStateError");
    this.started += 1;
  }
  stop() {
    this.stopped += 1;
  }
  abort() {
    this.aborted += 1;
  }
  /** One result event: each part is [text, isFinal]. */
  say(parts: [string, boolean][], resultIndex = 0) {
    const results = parts.map(([transcript, isFinal]) => ({
      isFinal,
      length: 1,
      0: { transcript },
    }));
    this.onresult?.({ resultIndex, results: { ...results, length: results.length } });
  }
  static get last(): FakeRecognition {
    const last = FakeRecognition.instances.at(-1);
    if (!last) throw new Error("no recognition was created");
    return last;
  }
}

function recorder() {
  const seen = {
    statuses: [] as RecognitionStatus[],
    finals: [] as string[],
    interims: [] as string[],
    errors: [] as RecognitionProblem[],
  };
  return {
    seen,
    events: {
      onStatus: (s: RecognitionStatus) => seen.statuses.push(s),
      onFinal: (t: string) => seen.finals.push(t),
      onInterim: (t: string) => seen.interims.push(t),
      onError: (p: RecognitionProblem) => seen.errors.push(p),
    },
  };
}

beforeEach(() => {
  FakeRecognition.instances = [];
  FakeRecognition.throwOnStart = false;
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date"],
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("speech feature detection", () => {
  it("finds nothing in a browser without speech, without throwing", () => {
    expect(getRecognitionCtor()).toBeNull();
    expect(getSynthesis()).toBeNull();
    expect(isRecognitionSupported()).toBe(false);
    expect(isSynthesisSupported()).toBe(false);
  });

  it("never throws while rendering on the server, where there is no window", () => {
    vi.stubGlobal("window", undefined);
    expect(() => getRecognitionCtor()).not.toThrow();
    expect(getRecognitionCtor()).toBeNull();
    expect(getSynthesis()).toBeNull();
  });

  it("survives a browser that throws when the property is read", () => {
    Object.defineProperty(window, "webkitSpeechRecognition", {
      configurable: true,
      get() {
        throw new Error("blocked");
      },
    });
    expect(getRecognitionCtor()).toBeNull();
    delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
  });

  it("uses the standard name first and Chrome's prefixed name second", () => {
    class Standard extends FakeRecognition {}
    vi.stubGlobal("webkitSpeechRecognition", FakeRecognition);
    expect(getRecognitionCtor()).toBe(FakeRecognition);
    vi.stubGlobal("SpeechRecognition", Standard);
    expect(getRecognitionCtor()).toBe(Standard);
  });

  it("needs both the synthesiser and the utterance type for text to speech", () => {
    vi.stubGlobal("speechSynthesis", { speak() {}, cancel() {}, getVoices: () => [] });
    expect(getSynthesis()).toBeNull();
    vi.stubGlobal("SpeechSynthesisUtterance", class {});
    expect(getSynthesis()).not.toBeNull();
  });
});

describe("Recognizer", () => {
  it("listens in Indian English, continuously, with interim results", () => {
    const { events, seen } = recorder();
    new Recognizer(FakeRecognition, events).start();
    const rec = FakeRecognition.last;
    expect(rec).toMatchObject({ lang: "en-IN", continuous: true, interimResults: true });
    expect(rec.started).toBe(1);
    expect(seen.statuses).toEqual(["starting"]);
    rec.onstart?.();
    expect(seen.statuses).toEqual(["starting", "listening"]);
  });

  it("reports interim words as they change and final phrases once, trimmed", () => {
    const { events, seen } = recorder();
    new Recognizer(FakeRecognition, events).start();
    const rec = FakeRecognition.last;
    rec.onstart?.();
    rec.say([["hello", false]]);
    rec.say([["hello there", false]]);
    rec.say([[" hello there ", true]]);
    rec.say(
      [
        [" hello there ", true],
        ["my name", false],
      ],
      1,
    );
    expect(seen.finals).toEqual(["hello there"]);
    expect(seen.interims).toEqual(["hello", "hello there", "", "my name"]);
  });

  it("starts again when Chrome silently ends the session, without reporting a stop", () => {
    const { events, seen } = recorder();
    const recognizer = new Recognizer(FakeRecognition, events);
    recognizer.start();
    const first = FakeRecognition.last;
    first.onstart?.();
    vi.advanceTimersByTime(8_000);
    first.onend?.();
    expect(FakeRecognition.instances).toHaveLength(2);
    expect(FakeRecognition.last.started).toBe(1);
    expect(FakeRecognition.last.lang).toBe("en-IN");
    expect(seen.statuses).toEqual(["starting", "listening"]);
    expect(seen.errors).toEqual([]);
    expect(recognizer.currentStatus).toBe("listening");
  });

  it("keeps words that were still interim when a session ended", () => {
    const { events, seen } = recorder();
    new Recognizer(FakeRecognition, events).start();
    const rec = FakeRecognition.last;
    rec.onstart?.();
    rec.say([["almost said", false]]);
    vi.advanceTimersByTime(5_000);
    rec.onend?.();
    expect(seen.finals).toEqual(["almost said"]);
    expect(seen.interims.at(-1)).toBe("");
  });

  it("stops cleanly: no restart, and the promise resolves when the browser has finished", async () => {
    const { events, seen } = recorder();
    const recognizer = new Recognizer(FakeRecognition, events);
    recognizer.start();
    const rec = FakeRecognition.last;
    rec.onstart?.();
    let done = false;
    const stopping = recognizer.stop().then(() => (done = true));
    expect(rec.stopped).toBe(1);
    await Promise.resolve();
    expect(done).toBe(false);
    // The browser delivers the last words, then ends.
    rec.say([["last words", true]]);
    rec.onend?.();
    await stopping;
    expect(seen.finals).toEqual(["last words"]);
    expect(seen.statuses.at(-1)).toBe("idle");
    expect(FakeRecognition.instances).toHaveLength(1);
  });

  it("does not wait for ever when the browser never says it has ended", async () => {
    const { events, seen } = recorder();
    const recognizer = new Recognizer(FakeRecognition, events, { stopTimeoutMs: 1500 });
    recognizer.start();
    const rec = FakeRecognition.last;
    rec.onstart?.();
    rec.say([["half a thought", false]]);
    let done = false;
    void recognizer.stop().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(1400);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(done).toBe(true);
    expect(rec.aborted).toBe(1);
    expect(seen.finals).toEqual(["half a thought"]);
    expect(seen.statuses.at(-1)).toBe("idle");
  });

  it("stop() with nothing running resolves at once", async () => {
    await expect(new Recognizer(FakeRecognition).stop()).resolves.toBeUndefined();
  });

  it.each([
    ["not-allowed", "not-allowed"],
    ["service-not-allowed", "not-allowed"],
    ["network", "network"],
    ["audio-capture", "audio-capture"],
    ["language-not-supported", "unknown"],
  ] as const)("treats %s as the end of listening (%s)", (name, code) => {
    const { events, seen } = recorder();
    new Recognizer(FakeRecognition, events).start();
    const rec = FakeRecognition.last;
    rec.onerror?.({ error: name });
    rec.onend?.();
    expect(seen.errors).toEqual([{ code, fatal: true }]);
    expect(seen.statuses.at(-1)).toBe("idle");
    // No restart after a real failure.
    expect(FakeRecognition.instances).toHaveLength(1);
  });

  it("treats no-speech as a pause: it is reported, and listening carries on", () => {
    const { events, seen } = recorder();
    new Recognizer(FakeRecognition, events).start();
    const rec = FakeRecognition.last;
    rec.onstart?.();
    vi.advanceTimersByTime(7_000);
    rec.onerror?.({ error: "no-speech" });
    rec.onend?.();
    expect(seen.errors).toEqual([{ code: "no-speech", fatal: false }]);
    expect(FakeRecognition.instances).toHaveLength(2);
    expect(seen.statuses).not.toContain("idle");
  });

  it("maps the browser's error names", () => {
    expect(mapRecognitionError("not-allowed")).toBe("not-allowed");
    expect(mapRecognitionError("service-not-allowed")).toBe("not-allowed");
    expect(mapRecognitionError("no-speech")).toBe("no-speech");
    expect(mapRecognitionError("network")).toBe("network");
    expect(mapRecognitionError("audio-capture")).toBe("audio-capture");
    expect(mapRecognitionError("aborted")).toBeNull();
    expect(mapRecognitionError("bad-grammar")).toBe("unknown");
  });

  it("reports a failure when the browser refuses to start at all", () => {
    FakeRecognition.throwOnStart = true;
    const { events, seen } = recorder();
    new Recognizer(FakeRecognition, events).start();
    expect(seen.errors).toEqual([{ code: "unknown", fatal: true }]);
    expect(seen.statuses.at(-1)).toBe("idle");
  });

  it("gives up instead of looping when every restart ends straight away", () => {
    const { events, seen } = recorder();
    new Recognizer(FakeRecognition, events).start();
    for (let i = 0; i < 3; i += 1) FakeRecognition.last.onend?.();
    expect(FakeRecognition.instances).toHaveLength(3);
    expect(seen.errors).toEqual([{ code: "unknown", fatal: true }]);
    expect(seen.statuses.at(-1)).toBe("idle");
  });

  it("does not start twice", () => {
    const recognizer = new Recognizer(FakeRecognition);
    recognizer.start();
    recognizer.start();
    expect(FakeRecognition.instances).toHaveLength(1);
  });

  it("abort() drops the session and reports nothing more", () => {
    const { events, seen } = recorder();
    const recognizer = new Recognizer(FakeRecognition, events);
    recognizer.start();
    const rec = FakeRecognition.last;
    rec.onstart?.();
    recognizer.abort();
    expect(rec.aborted).toBe(1);
    expect(rec.onresult).toBeNull();
    expect(rec.onend).toBeNull();
    expect(seen.statuses).toEqual(["starting", "listening"]);
    expect(recognizer.currentStatus).toBe("idle");
  });

  it("measures listening time on the monotonic clock, across restarts", () => {
    const recognizer = new Recognizer(FakeRecognition);
    recognizer.start();
    FakeRecognition.last.onstart?.();
    vi.advanceTimersByTime(6_000);
    FakeRecognition.last.onend?.();
    FakeRecognition.last.onstart?.();
    vi.advanceTimersByTime(4_400);
    expect(recognizer.listenedSeconds()).toBe(10);
    void recognizer.stop();
    FakeRecognition.last.onend?.();
    vi.advanceTimersByTime(30_000);
    expect(recognizer.listenedSeconds()).toBe(10);
    recognizer.resetListened();
    expect(recognizer.listenedSeconds()).toBe(0);
  });
});

describe("useSpeechRecognition", () => {
  it("says speech is unsupported when the browser has none, and start() reports it", () => {
    const onError = vi.fn();
    const { result } = renderHook(() => useSpeechRecognition({ onFinal: vi.fn(), onError }));
    expect(result.current.supported).toBe(false);
    act(() => result.current.start());
    expect(result.current.problem).toEqual({ code: "unknown", fatal: true });
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("hands finished phrases to the latest handler and stops listening on unmount", () => {
    vi.stubGlobal("webkitSpeechRecognition", FakeRecognition);
    const onFinal = vi.fn();
    const onListening = vi.fn();
    const { result, unmount } = renderHook(() => useSpeechRecognition({ onFinal, onListening }));
    expect(result.current.supported).toBe(true);
    act(() => result.current.start());
    act(() => FakeRecognition.last.onstart?.());
    expect(result.current.status).toBe("listening");
    expect(onListening).toHaveBeenCalledTimes(1);
    act(() => FakeRecognition.last.say([["good morning", false]]));
    expect(result.current.interim).toBe("good morning");
    act(() => FakeRecognition.last.say([["good morning", true]]));
    expect(onFinal).toHaveBeenCalledWith("good morning");
    unmount();
    expect(FakeRecognition.last.aborted).toBe(1);
  });

  it("reports a refused microphone", () => {
    vi.stubGlobal("webkitSpeechRecognition", FakeRecognition);
    const { result } = renderHook(() => useSpeechRecognition({ onFinal: vi.fn() }));
    act(() => result.current.start());
    act(() => {
      FakeRecognition.last.onerror?.({ error: "not-allowed" });
      FakeRecognition.last.onend?.();
    });
    expect(result.current.problem).toEqual({ code: "not-allowed", fatal: true });
    expect(result.current.status).toBe("idle");
  });
});

describe("speech synthesis", () => {
  const voice = (lang: string, name = lang, isDefault = false): VoiceLike => ({
    lang,
    name,
    default: isDefault,
  });

  it("prefers an Indian English voice, however the device spells it", () => {
    expect(pickVoice([voice("hi-IN"), voice("en-US"), voice("en-IN")])?.lang).toBe("en-IN");
    expect(pickVoice([voice("en-GB"), voice("en_IN")])?.lang).toBe("en_IN");
  });

  it("falls back to any English voice, the default one first", () => {
    expect(pickVoice([voice("fr-FR"), voice("en-GB"), voice("en-US", "us", true)])?.name).toBe(
      "us",
    );
    expect(pickVoice([voice("hi-IN"), voice("en-AU")])?.lang).toBe("en-AU");
  });

  it("picks nothing when there is no English voice", () => {
    expect(pickVoice([voice("hi-IN"), voice("ta-IN")])).toBeNull();
    expect(pickVoice([])).toBeNull();
  });

  function fakeSynth(voices: VoiceLike[] = []) {
    const spoken: UtteranceLike[] = [];
    const synth = {
      speak: vi.fn((u: UtteranceLike) => void spoken.push(u)),
      cancel: vi.fn(),
      getVoices: () => voices,
    };
    class Utterance implements UtteranceLike {
      lang = "";
      voice: VoiceLike | null = null;
      rate = 0;
      onend = null;
      onerror = null;
      constructor(public text: string) {}
    }
    return { synth, Utterance, spoken };
  }

  it("stops what was being said, then speaks with the chosen voice", () => {
    const indian = voice("en_IN");
    const { synth, Utterance, spoken } = fakeSynth([voice("en-US"), indian]);
    new Speaker(synth, Utterance).speak("  Tell me about yourself.  ");
    expect(synth.cancel).toHaveBeenCalledTimes(1);
    expect(synth.cancel.mock.invocationCallOrder[0]).toBeLessThan(
      synth.speak.mock.invocationCallOrder[0]!,
    );
    expect(spoken[0]).toMatchObject({
      text: "Tell me about yourself.",
      voice: indian,
      lang: "en-IN",
      rate: 1,
    });
  });

  it("asks for Indian English when the voice list is empty, and says nothing for empty text", () => {
    const { synth, Utterance, spoken } = fakeSynth();
    const speaker = new Speaker(synth, Utterance);
    speaker.speak("Hello");
    expect(spoken[0]).toMatchObject({ voice: null, lang: "en-IN" });
    speaker.speak("   ");
    expect(spoken).toHaveLength(1);
  });

  it("never throws when the browser's speech fails", () => {
    const { Utterance } = fakeSynth();
    const broken = {
      speak: () => {
        throw new Error("no audio device");
      },
      cancel: () => {
        throw new Error("no audio device");
      },
      getVoices: () => [],
    };
    const speaker = new Speaker(broken, Utterance);
    expect(() => speaker.speak("Hello")).not.toThrow();
    expect(() => speaker.cancel()).not.toThrow();
  });

  it("the hook is silent without support and cancels speech when the screen goes away", () => {
    const none = renderHook(() => useSpeaker());
    expect(none.result.current.supported).toBe(false);
    expect(() => none.result.current.speak("Hello")).not.toThrow();
    none.unmount();

    const { synth, Utterance, spoken } = fakeSynth();
    vi.stubGlobal("speechSynthesis", synth);
    vi.stubGlobal("SpeechSynthesisUtterance", Utterance);
    const { result, unmount } = renderHook(() => useSpeaker());
    expect(result.current.supported).toBe(true);
    result.current.speak("First question");
    expect(spoken).toHaveLength(1);
    synth.cancel.mockClear();
    unmount();
    expect(synth.cancel).toHaveBeenCalledTimes(1);
  });
});

describe("timers", () => {
  it("counts whole seconds up, so 0 means the time is really over", () => {
    expect(secondsLeft(10_000, 0)).toBe(10);
    expect(secondsLeft(10_000, 9_001)).toBe(1);
    expect(secondsLeft(10_000, 10_000)).toBe(0);
    expect(secondsLeft(10_000, 99_000)).toBe(0);
    expect(elapsedSeconds(1_000, 43_400)).toBe(42);
    expect(elapsedSeconds(5_000, 1_000)).toBe(0);
  });

  it("is right after the tab slept: one late tick reads the clock, not a tick count", () => {
    let clock = 1_000;
    const onExpire = vi.fn();
    const { result } = renderHook(() => useCountdown(onExpire, { now: () => clock, tickMs: 250 }));
    expect(result.current.secondsLeft).toBeNull();
    act(() => result.current.start(60));
    expect(result.current.secondsLeft).toBe(60);
    // The browser held the timers back for 45 seconds, then ran a single tick.
    clock += 45_000;
    act(() => vi.advanceTimersByTime(250));
    expect(result.current.secondsLeft).toBe(15);
    expect(onExpire).not.toHaveBeenCalled();
    // Asleep past the end: the next tick ends it, once.
    clock += 600_000;
    act(() => vi.advanceTimersByTime(250));
    expect(result.current.secondsLeft).toBe(0);
    act(() => vi.advanceTimersByTime(5_000));
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it("catches up as soon as the tab is shown again", () => {
    let clock = 0;
    const { result } = renderHook(() =>
      useCountdown(undefined, { now: () => clock, tickMs: 60_000 }),
    );
    act(() => result.current.start(120));
    clock = 100_000;
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(result.current.secondsLeft).toBe(20);
  });

  it("can be stopped and started again", () => {
    const onExpire = vi.fn();
    const { result } = renderHook(() => useCountdown(onExpire));
    act(() => result.current.start(5));
    act(() => vi.advanceTimersByTime(2_000));
    expect(result.current.secondsLeft).toBe(3);
    act(() => result.current.stop());
    expect(result.current.running).toBe(false);
    act(() => vi.advanceTimersByTime(10_000));
    expect(onExpire).not.toHaveBeenCalled();
    act(() => result.current.start(2));
    act(() => vi.advanceTimersByTime(2_100));
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it("tells screen readers only at a few moments", () => {
    const said = new Set<string>();
    for (let left = 120; left >= 0; left -= 1)
      said.add(countdownAnnouncement(left, "speaking time"));
    expect([...said]).toEqual([
      "",
      "30 seconds of speaking time left.",
      "10 seconds of speaking time left.",
      "speaking time is over.",
    ]);
    expect(countdownAnnouncement(null, "speaking time")).toBe("");
  });
});

describe("AI call errors", () => {
  const response = (status: number, headers: Record<string, string> = {}) => ({
    ok: status < 400,
    status,
    headers: new Headers(headers),
  });

  it("reads Retry-After as seconds or as a date", () => {
    expect(parseRetryAfter("20")).toBe(20);
    expect(parseRetryAfter(" 7 ")).toBe(7);
    expect(parseRetryAfter("0")).toBe(1);
    expect(parseRetryAfter("999999")).toBe(3600);
    expect(parseRetryAfter(null)).toBeNull();
    expect(parseRetryAfter("soon")).toBeNull();
    const now = Date.parse("2026-12-23T10:00:00Z");
    expect(parseRetryAfter("Wed, 23 Dec 2026 10:00:30 GMT", now)).toBe(30);
  });

  it("keeps the Retry-After header on the error", async () => {
    const failed = aiCall(
      Promise.resolve({
        error: { error: { code: "ai_busy", message: "busy", details: [] } },
        response: response(503, { "Retry-After": "45" }),
      }),
    );
    await expect(failed).rejects.toMatchObject({ status: 503, code: "ai_busy", retryAfter: 45 });
    await expect(failed).rejects.toBeInstanceOf(ApiError);
    await expect(aiCall(Promise.reject(new TypeError("offline")))).rejects.toBeInstanceOf(
      NetworkError,
    );
    await expect(
      aiCall(Promise.resolve({ data: { a: 1 }, response: response(200) })),
    ).resolves.toEqual({
      a: 1,
    });
  });

  const error = (status: number, code: string, retryAfter: number | null = null, details = []) =>
    new AiError(status, { code, message: "from the server", details }, retryAfter);

  it("knows the two answers that mean coming soon", () => {
    expect(isComingSoon(error(403, "feature_not_available"))).toBe(true);
    expect(isComingSoon(error(503, "ai_not_configured"))).toBe(true);
    expect(isComingSoon(error(503, "ai_busy"))).toBe(false);
    expect(isComingSoon(error(403, "device_not_current"))).toBe(false);
    expect(toProblem(error(503, "ai_not_configured")).kind).toBe("coming_soon");
  });

  it.each([
    [429, "daily_limit", "daily_limit", MESSAGES.daily_limit, false],
    [422, "ai_rephrase", "rephrase", "Please rephrase your answer.", false],
    [409, "session_not_active", "session_ended", MESSAGES.session_ended, false],
    [409, "turn_limit", "turn_limit", MESSAGES.turn_limit, false],
    [409, "nothing_to_review", "nothing_to_review", MESSAGES.nothing_to_review, false],
    [409, "turn_out_of_order", "out_of_order", MESSAGES.out_of_order, false],
    [422, "speech_too_short", "too_short", MESSAGES.too_short, false],
    [404, "not_found", "not_found", MESSAGES.not_found, false],
  ] as const)("%i %s", (status, code, kind, message, retryable) => {
    expect(toProblem(error(status, code))).toMatchObject({
      kind,
      message,
      retryable,
      retryAfter: null,
    });
  });

  it("turns busy and rate-limit answers into a wait", () => {
    expect(toProblem(error(503, "ai_busy", 20))).toMatchObject({
      kind: "busy",
      message: "The AI coach is busy right now. Please try again in a little while.",
      retryAfter: 20,
      retryable: true,
    });
    expect(toProblem(error(503, "ai_busy")).retryAfter).toBe(30);
    expect(toProblem(error(429, "rate_limited", 4))).toMatchObject({
      kind: "rate_limited",
      retryAfter: 4,
      retryable: true,
    });
    expect(toProblem(error(409, "ai_in_progress"))).toMatchObject({
      kind: "in_progress",
      retryAfter: 3,
    });
  });

  it("puts validation problems on their fields", () => {
    const invalid = new AiError(
      422,
      {
        code: "validation_error",
        message: "Some fields are not valid.",
        details: [
          { field: "body.answer", message: "The answer is empty." },
          { field: "role_other", message: "Use letters and numbers only." },
        ],
      },
      null,
    );
    expect(toProblem(invalid)).toMatchObject({
      kind: "invalid",
      fields: { answer: "The answer is empty.", role_other: "Use letters and numbers only." },
    });
  });

  it("treats lost connections and surprises as things to try again", () => {
    expect(toProblem(new NetworkError())).toMatchObject({ kind: "offline", retryable: true });
    expect(toProblem(error(500, "internal_error"))).toMatchObject({
      kind: "unknown",
      retryable: true,
    });
    expect(toProblem(new Error("boom"))).toMatchObject({ kind: "unknown", retryable: true });
  });

  it("does not quietly retry loads that will not get better", () => {
    expect(aiRetry(0, error(500, "internal_error"))).toBe(true);
    expect(aiRetry(2, error(500, "internal_error"))).toBe(false);
    expect(aiRetry(0, error(503, "ai_not_configured"))).toBe(false);
    expect(aiRetry(0, error(403, "feature_not_available"))).toBe(false);
    expect(aiRetry(0, error(404, "not_found"))).toBe(false);
  });
});
