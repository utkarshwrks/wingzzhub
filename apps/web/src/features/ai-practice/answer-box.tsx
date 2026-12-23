"use client";

import { Mic, Square } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/field";

import { RECOGNITION_MESSAGES, type SpeechRecognitionHook } from "./speech/recognition";

/** Adds a spoken phrase to what is already written, within the length limit. */
export function appendSpeech(current: string, spoken: string, maxChars: number): string {
  const gap = current && !/\s$/.test(current) ? " " : "";
  return `${current}${gap}${spoken}`.slice(0, maxChars);
}

export const VOICE_UNSUPPORTED =
  "Voice input is not available in this browser, so type your answer. Chrome on Android or a computer supports speaking.";

/**
 * Where the student writes or speaks an answer. Typing is always possible;
 * the microphone is an extra. Spoken words are added to the text, which can
 * be corrected before it is sent.
 */
export function AnswerBox({
  id,
  label,
  value,
  onChange,
  maxChars,
  voice,
  disabled = false,
  readOnly = false,
  error,
  onStartSpeaking,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  maxChars: number;
  voice: SpeechRecognitionHook;
  disabled?: boolean;
  readOnly?: boolean;
  error?: string | null;
  onStartSpeaking?: () => void;
}) {
  const active = voice.status !== "idle";
  const listening = voice.status === "listening";
  const blocked = voice.problem?.fatal ? voice.problem.code : null;
  // Once the microphone is refused, the button would only fail again.
  const canSpeak = voice.supported && blocked !== "not-allowed" && blocked !== "audio-capture";
  const describedBy = [error ? `${id}-error` : null, `${id}-count`].filter(Boolean).join(" ");

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <Textarea
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value.slice(0, maxChars))}
        maxLength={maxChars}
        // A fixed height with its own scrolling: the page does not jump as the answer grows.
        className="h-44 resize-none overflow-y-auto"
        placeholder={canSpeak ? "Type here, or press Start speaking" : "Type your answer here"}
        disabled={disabled}
        readOnly={readOnly || active}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
      />
      {/* Words still being recognised. The space is always reserved. */}
      <p className="text-muted h-10 overflow-hidden text-sm break-words" aria-hidden="true">
        {listening ? voice.interim || "Listening…" : active ? "Starting the microphone…" : ""}
      </p>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {canSpeak ? (
          active ? (
            <Button variant="danger" size="lg" onClick={() => void voice.stop()}>
              <Square aria-hidden="true" />
              Stop speaking
            </Button>
          ) : (
            <Button
              variant="secondary"
              size="lg"
              disabled={disabled || readOnly || value.length >= maxChars}
              onClick={() => {
                onStartSpeaking?.();
                voice.start();
              }}
            >
              <Mic aria-hidden="true" />
              Start speaking
            </Button>
          )
        ) : (
          <span />
        )}
        <p id={`${id}-count`} className="text-muted text-sm tabular-nums">
          {value.length} / {maxChars} characters
        </p>
      </div>
      <p className="sr-only" role="status">
        {listening ? "Listening. Speak your answer." : ""}
      </p>
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-danger text-sm font-medium">
          {error}
        </p>
      ) : null}
      {!voice.supported ? (
        <p className="text-muted text-sm">{VOICE_UNSUPPORTED}</p>
      ) : voice.problem?.fatal ? (
        <Alert tone="warning">{RECOGNITION_MESSAGES[voice.problem.code]}</Alert>
      ) : voice.problem && !active ? (
        <p className="text-muted text-sm">{RECOGNITION_MESSAGES[voice.problem.code]}</p>
      ) : null}
    </div>
  );
}
