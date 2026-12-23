"use client";

import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";

import { getSynthesis, isSynthesisSupported } from "./detect";
import type { SynthesisLike, UtteranceCtor, VoiceLike } from "./types";

/** Android reports "en_IN"; desktop browsers "en-IN". */
const normalise = (lang: string) => lang.replace("_", "-").toLowerCase();

/** An Indian English voice if the device has one, else any English voice. */
export function pickVoice(voices: readonly VoiceLike[]): VoiceLike | null {
  const english = voices.filter((voice) => normalise(voice.lang).startsWith("en"));
  return (
    english.find((voice) => normalise(voice.lang) === "en-in") ??
    english.find((voice) => voice.default) ??
    english[0] ??
    null
  );
}

/** Long text is not read out in full: a question is a few sentences. */
const MAX_SPOKEN_CHARS = 800;

/** Reads text aloud with the browser's own speechSynthesis. Nothing is sent to WINGZHub. */
export class Speaker {
  constructor(
    private readonly synth: SynthesisLike,
    private readonly Utterance: UtteranceCtor,
  ) {}

  /** Stops anything being said and says `text`. Never throws. */
  speak(text: string): void {
    const clean = text.trim().slice(0, MAX_SPOKEN_CHARS);
    try {
      this.synth.cancel();
      if (!clean) return;
      const utterance = new this.Utterance(clean);
      const voice = pickVoice(this.synth.getVoices());
      if (voice) utterance.voice = voice;
      utterance.lang = voice?.lang.replace("_", "-") ?? "en-IN";
      utterance.rate = 1;
      this.synth.speak(utterance);
    } catch {
      // Speech is an extra; the question is always on screen as text.
    }
  }

  cancel(): void {
    try {
      this.synth.cancel();
    } catch {
      // Nothing was being said.
    }
  }
}

const noSubscription = () => () => {};

export interface SpeakerHook {
  supported: boolean;
  speak: (text: string) => void;
  cancel: () => void;
}

/** Text to speech for a component. Anything being said stops when the component goes away. */
export function useSpeaker(): SpeakerHook {
  const supported = useSyncExternalStore(noSubscription, isSynthesisSupported, () => false);
  const speaker = useMemo(() => {
    if (!supported) return null;
    const tools = getSynthesis();
    return tools ? new Speaker(tools.synth, tools.Utterance) : null;
  }, [supported]);

  useEffect(() => () => speaker?.cancel(), [speaker]);

  const speak = useCallback((text: string) => speaker?.speak(text), [speaker]);
  const cancel = useCallback(() => speaker?.cancel(), [speaker]);
  return { supported, speak, cancel };
}
