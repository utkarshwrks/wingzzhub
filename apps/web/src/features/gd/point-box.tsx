"use client";

import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

import { AnswerBox, appendSpeech } from "../ai-practice/answer-box";
import { useSpeechRecognition } from "../ai-practice/speech/recognition";

import { POINT_MAX, pointProblem } from "./logic";

/** Where a point of view is typed or spoken, then sent. */
export function PointBox({
  id,
  label,
  sendLabel,
  onSend,
  problem,
}: {
  id: string;
  label: string;
  sendLabel: string;
  /** Resolves when the bot has answered; rejects when it could not. */
  onSend: (point: string) => Promise<void>;
  problem: string | null;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const voice = useSpeechRecognition({
    onFinal: (spoken) => setText((current) => appendSpeech(current, spoken, POINT_MAX)),
  });

  async function send() {
    const refused = pointProblem(text);
    setError(refused);
    if (refused) return;
    if (voice.status !== "idle") void voice.stop();
    setBusy(true);
    try {
      await onSend(text.trim());
    } catch {
      // The caller shows what went wrong; the text stays so it can be sent again.
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <AnswerBox
        id={id}
        label={label}
        value={text}
        onChange={(value) => {
          setText(value);
          if (error) setError(null);
        }}
        maxChars={POINT_MAX}
        voice={voice}
        readOnly={busy}
        error={error}
      />
      {problem ? <Alert tone="warning">{problem}</Alert> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button loading={busy} onClick={() => void send()}>
          {sendLabel}
        </Button>
        {busy ? (
          <p className="text-muted text-sm" role="status">
            The bot is reading. This takes a few seconds.
          </p>
        ) : null}
      </div>
    </div>
  );
}
