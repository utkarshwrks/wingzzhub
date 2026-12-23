"use client";

import { api } from "@/lib/api/client";
import { ApiError, NetworkError, type ApiErrorBody } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";

type Schemas = components["schemas"];

export type AiStatus = Schemas["AiStatus"];
export type UsageToday = Schemas["UsageToday"];
export type AiKind = UsageToday["kind"];
export type InterviewOptions = Schemas["InterviewOptions"];
export type StartInterview = Schemas["StartInterview"];
export type InterviewStarted = Schemas["InterviewStarted"];
export type AnswerIn = Schemas["AnswerIn"];
export type AnswerOut = Schemas["AnswerOut"];
export type InterviewFeedback = Schemas["InterviewFeedback"];
export type InterviewResult = Schemas["InterviewResult"];
export type Difficulty = Schemas["ExtemporeStarted"]["difficulty"];
export type ExtemporeStarted = Schemas["ExtemporeStarted"];
export type SpeechIn = Schemas["SpeechIn"];
export type ExtemporeFeedback = Schemas["ExtemporeFeedback"];
export type ExtemporeResult = Schemas["ExtemporeResult"];
export type Scored = Schemas["Scored"];
export type SessionItem = Schemas["SessionItem"];
export type SessionPage = Schemas["SessionPage"];
export type SessionDetail = Schemas["SessionDetail"];
export type Turn = Schemas["Turn"];
export type Abandoned = Schemas["Abandoned"];

/** An API error that also carries how long the server asked us to wait. */
export class AiError extends ApiError {
  /** Seconds from the `Retry-After` header, when there was one. */
  readonly retryAfter: number | null;

  constructor(status: number, body: Partial<ApiErrorBody> | null, retryAfter: number | null) {
    super(status, body);
    this.name = "AiError";
    this.retryAfter = retryAfter;
  }
}

const MAX_WAIT_SECONDS = 3600;

/** Reads a `Retry-After` header: a number of seconds, or a date. */
export function parseRetryAfter(
  value: string | null | undefined,
  nowMs = Date.now(),
): number | null {
  if (!value) return null;
  const text = value.trim();
  let seconds: number;
  if (/^\d+$/.test(text)) {
    seconds = Number(text);
  } else {
    const at = Date.parse(text);
    if (Number.isNaN(at)) return null;
    seconds = Math.ceil((at - nowMs) / 1000);
  }
  return Math.min(Math.max(seconds, 1), MAX_WAIT_SECONDS);
}

interface Result<T> {
  data?: T;
  error?: unknown;
  response: { ok: boolean; status: number; headers: { get(name: string): string | null } };
}

/**
 * Runs one AI call. Like the shared `unwrap`, but keeps the `Retry-After`
 * header, which the busy and rate-limit answers carry.
 */
export async function aiCall<T>(request: Promise<Result<T>>): Promise<T> {
  let result: Result<T>;
  try {
    result = await request;
  } catch {
    throw new NetworkError();
  }
  if (!result.response.ok) {
    const body = (result.error as { error?: ApiErrorBody } | undefined)?.error ?? null;
    throw new AiError(
      result.response.status,
      body,
      parseRetryAfter(result.response.headers.get("Retry-After")),
    );
  }
  return result.data as T;
}

/**
 * Which failed loads are worth trying again by themselves: trouble that may
 * pass, but never "coming soon" (503 `ai_not_configured`), which will not.
 */
export function aiRetry(count: number, error: Error): boolean {
  return (
    count < 2 &&
    error instanceof ApiError &&
    error.retryable &&
    error.code !== "ai_not_configured" &&
    error.code !== "ai_busy"
  );
}

export const aiKeys = {
  status: ["ai", "status"] as const,
  options: ["ai", "interview-options"] as const,
  sessions: (limit: number) => ["ai", "sessions", limit] as const,
  session: (id: string) => ["ai", "session", id] as const,
};

const session = (id: string) => ({ params: { path: { session_id: id } } });

export const getStatus = () => aiCall(api.GET("/api/v1/ai/status"));

export const getInterviewOptions = () => aiCall(api.GET("/api/v1/ai/interview/options"));

export const listSessions = (limit: number) =>
  aiCall(api.GET("/api/v1/ai/sessions", { params: { query: { limit, offset: 0 } } }));

export const getSession = (id: string) =>
  aiCall(api.GET("/api/v1/ai/sessions/{session_id}", session(id)));

export const startInterview = (body: StartInterview) =>
  aiCall(api.POST("/api/v1/ai/interview/sessions", { body }));

export const sendAnswer = (id: string, body: AnswerIn) =>
  aiCall(api.POST("/api/v1/ai/interview/sessions/{session_id}/answers", { ...session(id), body }));

export const finishInterview = (id: string) =>
  aiCall(
    api.POST("/api/v1/ai/interview/sessions/{session_id}/finish", { ...session(id), body: {} }),
  );

export const startExtempore = (difficulty: Difficulty | null) =>
  aiCall(api.POST("/api/v1/ai/extempore/sessions", { body: { difficulty } }));

export const submitSpeech = (id: string, body: SpeechIn) =>
  aiCall(api.POST("/api/v1/ai/extempore/sessions/{session_id}/speech", { ...session(id), body }));

export const abandonSession = (id: string) =>
  aiCall(api.POST("/api/v1/ai/sessions/{session_id}/abandon", { ...session(id), body: {} }));
