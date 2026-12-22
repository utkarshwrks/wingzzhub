import type { components } from "@/lib/api/schema";

type Schemas = components["schemas"];

export type Quiz = Schemas["QuizAdmin"];
export type QuizState = Quiz["state"];
export type Question = Schemas["QuestionAdmin"];
export type QuestionBody = Schemas["QuestionIn"];
export type PasteResult = Schemas["BulkPasteOut"];
export type ResultRow = Schemas["ResultRow"];
export type Review = Schemas["QuizReview"];

export const QUIZ_STATES: Record<
  QuizState,
  { label: string; tone: "neutral" | "info" | "success" | "warning" }
> = {
  draft: { label: "Draft", tone: "neutral" },
  scheduled: { label: "Scheduled", tone: "info" },
  live: { label: "Live", tone: "success" },
  closed: { label: "Closed", tone: "warning" },
};

export function isQuizState(value: string | undefined): value is QuizState {
  return value !== undefined && value in QUIZ_STATES;
}

/** The state a quiz is in, by the same rule the server uses: a draft until published, then by its window. */
export function quizStateOf(
  quiz: { is_published: boolean; starts_at: string; ends_at: string },
  now: Date = new Date(),
): QuizState {
  if (!quiz.is_published) return "draft";
  const time = now.getTime();
  if (time < new Date(quiz.starts_at).getTime()) return "scheduled";
  return time < new Date(quiz.ends_at).getTime() ? "live" : "closed";
}

export const LETTERS = ["A", "B", "C", "D", "E", "F"] as const;

export function letter(index: number | null | undefined): string {
  return index == null ? "—" : (LETTERS[index] ?? String(index + 1));
}

export const quizKeys = {
  lists: ["admin", "quizzes"] as const,
  list: (filters: Record<string, string | number | undefined>) =>
    ["admin", "quizzes", filters] as const,
  quiz: (quizId: string) => ["admin", "quiz", quizId] as const,
  questions: (quizId: string) => ["admin", "quiz", quizId, "questions"] as const,
  results: (quizId: string) => ["admin", "quiz", quizId, "results"] as const,
  resultsPage: (quizId: string, page: number) =>
    ["admin", "quiz", quizId, "results", page] as const,
};
