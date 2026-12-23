import type { components } from "@/lib/api/schema";

type Schemas = components["schemas"];

export type QuestionItem = Schemas["QuestionItem"];
export type QuestionAnswer = Schemas["QuestionAnswer"];
export type QuestionFilterOptions = Schemas["QuestionFilters"];
export type QuestionBankSummary = Schemas["QuestionBankSummary"];
export type CompanySummary = Schemas["CompanySummary"];
export type CompanyDetail = Schemas["CompanyDetail"];
export type CompanyRound = Schemas["CompanyRound"];
export type QuestionKind = QuestionItem["kind"];
export type Difficulty = QuestionItem["difficulty"];

export const QUESTION_KINDS: readonly QuestionKind[] = [
  "aptitude",
  "reasoning",
  "verbal",
  "technical",
  "coding",
  "hr",
  "managerial",
  "group_discussion",
  "essay",
  "other",
];

export const KIND_LABEL: Record<QuestionKind, string> = {
  aptitude: "Aptitude",
  reasoning: "Reasoning",
  verbal: "Verbal",
  technical: "Technical",
  coding: "Coding",
  hr: "HR",
  managerial: "Managerial",
  group_discussion: "Group discussion",
  essay: "Essay",
  other: "Other",
};

export const DIFFICULTIES: readonly Difficulty[] = ["easy", "medium", "hard"];

export const DIFFICULTY_LABEL: Record<Difficulty, string> = {
  easy: "Easy",
  medium: "Medium",
  hard: "Hard",
};

/** Company slugs as the API writes them: "tcs", "tech-mahindra". */
export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const dayFormat = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/** A calendar date from the API ("2026-12-23") as "23 Dec 2026". */
export function formatDay(value: string | null | undefined): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "—";
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? "—" : dayFormat.format(date);
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** "Company · Round · Topic · Difficulty · Reported 2024", leaving out what is not known. */
export function questionFacts(
  question: Pick<
    QuestionItem,
    "company_name" | "round_name" | "topic" | "difficulty" | "year_reported"
  >,
): string[] {
  const facts = [question.company_name ?? "General"];
  if (question.round_name) facts.push(question.round_name);
  if (question.topic) facts.push(question.topic);
  facts.push(DIFFICULTY_LABEL[question.difficulty] ?? question.difficulty);
  if (question.year_reported !== null) facts.push(`Reported ${question.year_reported}`);
  return facts;
}
