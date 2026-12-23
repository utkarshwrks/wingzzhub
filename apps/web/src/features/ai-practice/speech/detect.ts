import type { RecognitionCtor, SynthesisLike, UtteranceCtor } from "./types";

/**
 * Feature detection for the browser's own speech tools. Every function here
 * is safe to call while rendering on the server, and never throws: a browser
 * that blocks or lacks the feature simply gets the typed option.
 */

interface SpeechWindow {
  SpeechRecognition?: unknown;
  webkitSpeechRecognition?: unknown;
  speechSynthesis?: unknown;
  SpeechSynthesisUtterance?: unknown;
}

function speechWindow(): SpeechWindow | null {
  return typeof window === "undefined" ? null : (window as unknown as SpeechWindow);
}

/** The browser's speech-to-text constructor, or null when there is none. */
export function getRecognitionCtor(): RecognitionCtor | null {
  try {
    const w = speechWindow();
    const ctor = w?.SpeechRecognition ?? w?.webkitSpeechRecognition;
    return typeof ctor === "function" ? (ctor as RecognitionCtor) : null;
  } catch {
    return null;
  }
}

/** The browser's text-to-speech tools, or null when there are none. */
export function getSynthesis(): { synth: SynthesisLike; Utterance: UtteranceCtor } | null {
  try {
    const w = speechWindow();
    const synth = w?.speechSynthesis as SynthesisLike | undefined;
    const Utterance = w?.SpeechSynthesisUtterance;
    if (!synth || typeof synth.speak !== "function" || typeof Utterance !== "function") return null;
    return { synth, Utterance: Utterance as UtteranceCtor };
  } catch {
    return null;
  }
}

export const isRecognitionSupported = (): boolean => getRecognitionCtor() !== null;
export const isSynthesisSupported = (): boolean => getSynthesis() !== null;
