import { ApiError, NetworkError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";

export type TopicPage = components["schemas"]["BrainstormTopicPage"];
export type Topic = components["schemas"]["BrainstormTopic"];
export type Session = components["schemas"]["GdSession"];
export type Turn = components["schemas"]["GdTurn"];
export type GdReview = components["schemas"]["GdReview"];
export type SessionPage = components["schemas"]["GdSessionPage"];

export const POINT_MIN = 50;
export const POINT_MAX = 2000;

export const GD_AI_NOTE =
  'The bot is an AI, not a trainer. It can be wrong, and it only knows your trainers\' notes on these topics. Anything marked "check this" is for you to verify.';

export const SIDE_LABEL: Record<components["schemas"]["MissedAngle"]["side"], string> = {
  for: "For",
  against: "Against",
  other: "Another angle",
};

/** What is wrong with a point of view before it is sent, or null. The API checks again. */
export function pointProblem(text: string): string | null {
  const length = text.trim().length;
  if (length < POINT_MIN) return `Write at least ${POINT_MIN} characters (${length} so far).`;
  if (length > POINT_MAX) return `Keep it under ${POINT_MAX.toLocaleString("en-IN")} characters.`;
  return null;
}

export function sessionsLeft(page: Pick<TopicPage, "sessions_this_week" | "weekly_limit">): number {
  return Math.max(0, page.weekly_limit - page.sessions_this_week);
}

export function gdProblem(error: unknown): string {
  if (error instanceof NetworkError) return "You seem to be offline. Check your connection.";
  if (error instanceof ApiError) {
    switch (error.code) {
      case "ai_not_configured":
        return "The bot is coming soon.";
      case "ai_busy":
      case "ai_in_progress":
        return "The bot is busy. Nothing was used. Try again in a minute.";
      case "ai_rephrase":
        return "The bot could not read that. Try saying it in a different way.";
      case "gd_weekly_limit":
      case "gd_session_complete":
      case "ai_daily_limit":
      case "ai_academy_limit":
        return error.message;
      default:
    }
    if (error.kind === "not_found") return "This topic is no longer available.";
    if (error.kind === "forbidden") return "GD brainstorming is not open to you.";
    if (error.kind === "rate_limited") return "Slow down a little, then try again.";
    if (error.kind === "invalid") return `Write ${POINT_MIN} to ${POINT_MAX} characters.`;
  }
  return "That did not go through. Check your connection and try again.";
}
