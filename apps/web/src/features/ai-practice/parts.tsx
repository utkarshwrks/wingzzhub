"use client";

import { RotateCw } from "lucide-react";
import type { ReactNode } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

import type { AiKind, AiStatus, UsageToday } from "./api";
import type { Problem } from "./errors";

export const KIND_LABEL: Record<AiKind, string> = {
  mock_interview: "Mock interview",
  extempore: "Extempore",
};

export const PRIVACY_NOTICE =
  "Do not share personal details such as your phone number or address. Personal details are removed before your answer is sent to the AI coach, so you may see [name] or [number] in your history.";
export const VOICE_NOTICE =
  "Your voice is turned into text by your browser. Depending on your browser, that may use its speech service.";
export const VOICE_DETAIL =
  "Chrome, for example, sends the audio to Google's speech service to do this. Your audio is never uploaded to WINGZHub or kept by it; only the text is sent. If you would rather not use your microphone, type instead.";

/** What a student is told once, before a session starts. */
export function PrivacyNotice() {
  return (
    <Alert tone="info" live={false} title="Before you start">
      <div className="flex flex-col gap-2">
        <p>{PRIVACY_NOTICE}</p>
        <p>{VOICE_NOTICE}</p>
        <p>{VOICE_DETAIL}</p>
      </div>
    </Alert>
  );
}

export function usageFor(status: AiStatus, kind: AiKind): UsageToday | null {
  return status.usage_today.find((usage) => usage.kind === kind) ?? null;
}

/** "2 of 3 left today", "No limit today" for staff, "None left today". */
export function usageText(usage: UsageToday | null): string {
  if (!usage) return "";
  if (usage.remaining === null) return "No daily limit";
  if (usage.remaining <= 0) return `None left today (${usage.used} of ${usage.daily_limit} used)`;
  return `${usage.remaining} of ${usage.daily_limit} left today`;
}

export function usedText(usage: UsageToday | null): string {
  if (!usage || usage.remaining === null) return "";
  return `You have used ${usage.used} of ${usage.daily_limit} today.`;
}

/**
 * An error from the AI coach, announced to screen readers, with a retry
 * button that stays disabled until the server's wait is over.
 */
export function ProblemAlert({
  problem,
  waitSeconds,
  onRetry,
  retrying = false,
  message,
  children,
}: {
  problem: Problem;
  waitSeconds: number;
  onRetry?: () => void;
  retrying?: boolean;
  /** Wording for this place, when the general wording for the problem would be wrong here. */
  message?: string;
  /** Extra plain-text detail under the message. */
  children?: ReactNode;
}) {
  const waiting = waitSeconds > 0;
  return (
    <Alert tone={problem.kind === "in_progress" ? "info" : "danger"}>
      <div className="flex flex-col gap-2">
        <p>{message ?? problem.message}</p>
        {children}
        {problem.retryable && onRetry && problem.kind !== "in_progress" ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="secondary"
              onClick={onRetry}
              disabled={waiting}
              loading={retrying}
              // The label changes every second; the wait is said once, below.
              aria-label={waiting ? "Try again (not available yet)" : "Try again"}
            >
              <RotateCw aria-hidden="true" />
              <span className="tabular-nums">
                {waiting ? `Try again in ${waitSeconds} s` : "Try again"}
              </span>
            </Button>
          </div>
        ) : null}
        {problem.retryable && problem.retryAfter && problem.kind !== "in_progress" ? (
          <p className="sr-only">You can try again in about {problem.retryAfter} seconds.</p>
        ) : null}
      </div>
    </Alert>
  );
}

/** Text from the model or the student: always a text node, line breaks kept. */
export function PlainText({ children, className }: { children: string; className?: string }) {
  return <p className={`break-words whitespace-pre-wrap ${className ?? ""}`.trim()}>{children}</p>;
}
