import type { components } from "@/lib/api/schema";

type PracticeAttempt = components["schemas"]["PracticeAttempt"];

/** What the student has chosen so far: an option, or an order of sentences. */
export type Answers = Record<string, number | number[]>;

/** A parajumble starts in the order the server showed; nothing is chosen for a reading question. */
export function initialAnswers(attempt: PracticeAttempt): Answers {
  if (attempt.kind !== "parajumble") return {};
  return Object.fromEntries(
    attempt.questions.map((q) => [q.id, q.options.map((_, index) => index)]),
  );
}

/** The order after moving the sentence at `from` one place up (-1) or down (+1). */
export function moved(order: readonly number[], from: number, step: -1 | 1): number[] {
  const to = from + step;
  if (to < 0 || to >= order.length) return [...order];
  const next = [...order];
  [next[from], next[to]] = [next[to]!, next[from]!];
  return next;
}

export function answeredCount(attempt: PracticeAttempt, answers: Answers): number {
  return attempt.questions.filter((q) => answers[q.id] !== undefined).length;
}

export function percent(score: number, total: number): number {
  return total > 0 ? Math.round((score * 100) / total) : 0;
}
