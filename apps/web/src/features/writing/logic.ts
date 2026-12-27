import { ApiError, NetworkError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";

export type Kind = components["schemas"]["WritingPromptCard"]["kind"];
export type PromptPage = components["schemas"]["WritingPromptPage"];
export type PromptCard = components["schemas"]["WritingPromptCard"];
export type AttemptDetail = components["schemas"]["WritingAttemptDetail"];
export type Attempt = components["schemas"]["WritingAttempt"];
export type Review = components["schemas"]["WritingReview"];
export type Clock = components["schemas"]["PpdtClock"];
export type MyWritingPage = components["schemas"]["MyWritingPage"];
export type Character = components["schemas"]["Character"];

export const KINDS = ["essay", "story", "ppdt"] as const;
export const TABS = [...KINDS, "mine"] as const;
export type Tab = (typeof TABS)[number];

export const KIND_LABEL: Record<Kind, string> = { essay: "Essay", story: "Story", ppdt: "PPDT" };
export const LEVEL_LABEL: Record<PromptCard["level"], string> = {
  basic: "Basic",
  intermediate: "Intermediate",
  advanced: "Advanced",
};

/** The same limits the API enforces; here only so the box can show a count. */
export function charLimit(kind: Kind): number {
  return kind === "ppdt" ? 2000 : 6000;
}

export const ACTION_MAX = 300;
export const MAX_CHARACTERS = 6;
export const AUTOSAVE_MS = 2500;

/** Words as the server counts them: runs of non-space characters. */
export function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

export function tabOf(value: string | string[] | undefined): Tab {
  return (TABS as readonly string[]).includes(String(value)) ? (value as Tab) : "essay";
}

/** "2:05" for a countdown. Never negative. */
export function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/**
 * How far this device's clock is from the server's, in milliseconds. Deadlines
 * are the server's; the offset only makes the countdown on screen honest when
 * the phone's clock is wrong.
 */
export function clockOffset(serverNow: string, deviceNow: number): number {
  const server = Date.parse(serverNow);
  return Number.isFinite(server) ? server - deviceNow : 0;
}

export type PpdtPhase = "waiting" | "viewing" | "notes" | "story" | "over";

/** Where a PPDT attempt is at a moment of server time, and the seconds left in that step. */
export function ppdtPhase(clock: Clock, serverMs: number): { phase: PpdtPhase; left: number } {
  const steps: [PpdtPhase, string][] = [
    ["waiting", clock.starts_at],
    ["viewing", clock.view_ends_at],
    ["notes", clock.notes_end_at],
    ["story", clock.story_ends_at],
  ];
  for (const [phase, until] of steps) {
    const end = Date.parse(until);
    if (serverMs < end) return { phase, left: (end - serverMs) / 1000 };
  }
  return { phase: "over", left: 0 };
}

export const SCORE_LABEL: Record<string, string> = {
  content: "Content and relevance",
  structure: "Structure",
  grammar: "Grammar",
  vocabulary: "Vocabulary",
  perception: "Perception of the picture",
  story_logic: "Story logic and outlook",
};
export const SCORE_ORDER = Object.keys(SCORE_LABEL);

export const AI_REVIEW_NOTE =
  "This review was written by an AI, not a trainer. It can be wrong. Ask your trainer when something does not look right.";

/** What to tell the student when a writing request is refused. */
export function writingProblem(error: unknown): string {
  if (error instanceof NetworkError) return "You seem to be offline. Check your connection.";
  if (error instanceof ApiError) {
    switch (error.code) {
      case "ai_not_configured":
        return "AI review is coming soon. Your writing is saved.";
      case "ai_busy":
      case "ai_in_progress":
        return "The reviewer is busy. Your writing is saved. Try again in a minute.";
      case "ai_rephrase":
        return "The reviewer could not read this text. Your writing is saved.";
      case "ai_daily_limit":
      case "ai_academy_limit":
      case "writing_too_short":
      case "writing_time_up":
      case "writing_already_submitted":
      case "writing_revision_used":
      case "writing_review_first":
      case "writing_not_submitted":
      case "ppdt_picture_already_shown":
      case "ppdt_picture_not_opened":
        return error.message;
      default:
    }
    if (error.kind === "not_found") return "This is no longer available.";
    if (error.kind === "forbidden") return "The Writing section is not open to you.";
    if (error.kind === "rate_limited") return "Slow down a little, then try again.";
    if (error.kind === "invalid") return "That text is too long or not in the right form.";
  }
  return "That did not go through. Check your connection and try again.";
}
