import {
  DIFFICULTIES,
  QUESTION_KINDS,
  type Difficulty,
  type QuestionKind,
} from "@/features/question-bank/format";

import { UUID_PATTERN } from "../format";
import { cleanSearch, readChoice, readPage } from "../url-params";

import { STATUSES, type ReviewStatus } from "./data";

export const PAGE_SIZES = [25, 50, 100] as const;
export type PageSize = (typeof PAGE_SIZES)[number];

/** The value of the "General" choice in the company filter. */
export const GENERAL = "general";

export interface StaffQuestionFilters {
  /** "all" shows every state. The queue opens on drafts: that is the work to do. */
  status: ReviewStatus | "all";
  /** A company id, or "general" for questions that belong to no company. */
  company: string | null;
  kind: QuestionKind | null;
  difficulty: Difficulty | null;
  verified: "yes" | "no" | null;
  q: string;
  page: number;
  size: PageSize;
}

export function parseQuestionFilters(params: URLSearchParams): StaffQuestionFilters {
  const company = params.get("company");
  const size = Number.parseInt(params.get("size") ?? "", 10);
  return {
    status: readChoice(params, "status", [...STATUSES, "all"] as const) ?? "draft",
    company: company && (company === GENERAL || UUID_PATTERN.test(company)) ? company : null,
    kind: readChoice(params, "kind", QUESTION_KINDS),
    difficulty: readChoice(params, "difficulty", DIFFICULTIES),
    verified: readChoice(params, "verified", ["yes", "no"] as const),
    q: cleanSearch(params.get("q") ?? ""),
    page: readPage(params),
    size: PAGE_SIZES.find((s) => s === size) ?? 25,
  };
}

export function serializeQuestionFilters(filters: StaffQuestionFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.status !== "draft") params.set("status", filters.status);
  if (filters.company) params.set("company", filters.company);
  if (filters.kind) params.set("kind", filters.kind);
  if (filters.difficulty) params.set("difficulty", filters.difficulty);
  if (filters.verified) params.set("verified", filters.verified);
  if (filters.q) params.set("q", filters.q);
  if (filters.size !== 25) params.set("size", String(filters.size));
  if (filters.page > 1) params.set("page", String(filters.page));
  return params;
}

export function questionQuery(filters: StaffQuestionFilters) {
  return {
    status: filters.status === "all" ? undefined : filters.status,
    company_id: filters.company && filters.company !== GENERAL ? filters.company : undefined,
    general_only: filters.company === GENERAL ? true : undefined,
    kind: filters.kind ?? undefined,
    difficulty: filters.difficulty ?? undefined,
    verified: filters.verified === null ? undefined : filters.verified === "yes",
    q: filters.q || undefined,
    limit: filters.size,
    offset: (filters.page - 1) * filters.size,
  };
}

/** True when something other than the opening view (drafts, first page) is chosen. */
export function questionsFiltered(filters: StaffQuestionFilters): boolean {
  return Boolean(
    filters.status !== "draft" ||
    filters.company ||
    filters.kind ||
    filters.difficulty ||
    filters.verified ||
    filters.q,
  );
}
