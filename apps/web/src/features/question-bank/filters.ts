import {
  DIFFICULTIES,
  QUESTION_KINDS,
  SLUG_PATTERN,
  type Difficulty,
  type QuestionKind,
} from "./format";

export const QUESTION_PAGE_SIZE = 20;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the question list is narrowed by. All of it lives in the address bar. */
export interface BankFilters {
  /** A company's slug. */
  company: string | null;
  /** Only questions that belong to no company. Never together with `company`. */
  general: boolean;
  /** A round of the chosen company. */
  round: string | null;
  topic: string | null;
  kind: QuestionKind | null;
  difficulty: Difficulty | null;
  bookmarked: boolean;
}

export const NO_FILTERS: BankFilters = {
  company: null,
  general: false,
  round: null,
  topic: null,
  kind: null,
  difficulty: null,
  bookmarked: false,
};

function choice<T extends string>(value: string | null, allowed: readonly T[]): T | null {
  return value !== null && (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

/** Reads the filters from the address. Anything can be typed there, so each value is checked. */
export function parseBankFilters(params: URLSearchParams): BankFilters {
  const slug = params.get("company");
  const company = slug && slug.length <= 60 && SLUG_PATTERN.test(slug) ? slug : null;
  const round = params.get("round");
  const topic = (params.get("topic") ?? "").trim();
  return {
    company,
    general: company === null && params.get("general") === "1",
    // A round belongs to a company: without one it means nothing.
    round: company !== null && round && UUID.test(round) ? round.toLowerCase() : null,
    topic: topic.length >= 1 && topic.length <= 120 ? topic : null,
    kind: choice(params.get("kind"), QUESTION_KINDS),
    difficulty: choice(params.get("difficulty"), DIFFICULTIES),
    bookmarked: params.get("bookmarked") === "1",
  };
}

/** Writes the filters to the address, leaving defaults out so a plain list has a plain address. */
export function serializeBankFilters(filters: BankFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.company) params.set("company", filters.company);
  else if (filters.general) params.set("general", "1");
  if (filters.company && filters.round) params.set("round", filters.round);
  if (filters.topic) params.set("topic", filters.topic);
  if (filters.kind) params.set("kind", filters.kind);
  if (filters.difficulty) params.set("difficulty", filters.difficulty);
  if (filters.bookmarked) params.set("bookmarked", "1");
  return params;
}

export function hasBankFilters(filters: BankFilters): boolean {
  return serializeBankFilters(filters).toString() !== "";
}

/** The query the API takes for one page of questions. */
export function bankQuery(filters: BankFilters, after: string | null) {
  return {
    company: filters.company ?? undefined,
    general_only: !filters.company && filters.general ? true : undefined,
    round_id: filters.company && filters.round ? filters.round : undefined,
    topic: filters.topic ?? undefined,
    kind: filters.kind ?? undefined,
    difficulty: filters.difficulty ?? undefined,
    bookmarked_only: filters.bookmarked ? true : undefined,
    after: after ?? undefined,
    limit: QUESTION_PAGE_SIZE,
  };
}
