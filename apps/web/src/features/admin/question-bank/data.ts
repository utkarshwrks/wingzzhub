import type { QueryClient, QueryKey } from "@tanstack/react-query";

import type { BadgeProps } from "@/components/ui/badge";
import { ApiError } from "@/lib/api/errors";

import type { Schemas } from "../queries";

export type StaffQuestion = Schemas["StaffQuestion"];
export type StaffCompany = Schemas["StaffCompany"];
export type StaffCompanyDetail = Schemas["StaffCompanyDetail"];
export type StaffRound = Schemas["StaffRound"];
export type Counts = Schemas["QuestionBankCounts"];
export type ReviewResult = Schemas["ReviewResult"];
export type ReviewStatus = StaffQuestion["status"];
export type ImportResult = Schemas["ImportResult"];

export type ReviewKind = "question" | "company" | "round";
export type BankTab = "questions" | "companies" | "rounds";

export const BANK_TABS: readonly BankTab[] = ["questions", "companies", "rounds"];

export const STATUSES: readonly ReviewStatus[] = ["draft", "approved", "rejected"];

export const STATUS_LABEL: Record<ReviewStatus, string> = {
  draft: "Draft",
  approved: "Approved",
  rejected: "Rejected",
};

export const STATUS_TONE: Record<ReviewStatus, BadgeProps["tone"]> = {
  draft: "warning",
  approved: "success",
  rejected: "danger",
};

/** The most ids one review call may carry. */
export const MAX_REVIEW_IDS = 200;

/** Limits the API applies; the forms say so before anything is sent. */
export const LIMITS = {
  name: 120,
  about: 5000,
  hiringProcess: 10000,
  tips: 5000,
  tipLines: 60,
  tipLine: 1000,
  roundDescription: 5000,
  roundFormat: 200,
  durationMinutes: 1440,
  sections: 20,
  sectionNumber: 1000,
  rounds: 50,
  topic: 120,
  sourceName: 200,
  url: 1000,
  prompt: 6000,
  answer: 10000,
  note: 1000,
  option: 1000,
  minOptions: 2,
  maxOptions: 8,
  minYear: 1990,
  maxYear: 2100,
} as const;

export const bankHref = (tab: BankTab = "questions") =>
  tab === "questions" ? "/admin/question-bank" : `/admin/question-bank?tab=${tab}`;

export const staffBankKeys = {
  all: ["staff", "question-bank"] as const,
  counts: ["staff", "question-bank", "counts"] as const,
  questions: ["staff", "question-bank", "questions"] as const,
  question: (id: string) => ["staff", "question-bank", "question", id] as const,
  companies: ["staff", "question-bank", "companies"] as const,
  companyOptions: ["staff", "question-bank", "companies", "options"] as const,
  company: (id: string) => ["staff", "question-bank", "company", id] as const,
  rounds: ["staff", "question-bank", "rounds"] as const,
  roundsOf: (companyId: string) => ["staff", "question-bank", "rounds", "of", companyId] as const,
};

const sameKey = (a: QueryKey, b: QueryKey) =>
  a.length === b.length && a.every((part, index) => part === b[index]);

/**
 * After a question or a company was deleted: refresh every list and count,
 * but never ask for the deleted record again. Its page is still on screen for
 * a moment, and asking would only fetch a 404. What is cached for it is
 * dropped as soon as that page has gone.
 */
export function refreshAfterDelete(client: QueryClient, detailKey: QueryKey): void {
  const isDetail = (key: QueryKey) => sameKey(key, detailKey);
  void client.cancelQueries({ queryKey: detailKey, exact: true });
  void client.invalidateQueries({
    queryKey: staffBankKeys.all,
    predicate: (query) => !isDetail(query.queryKey),
  });
  const cache = client.getQueryCache();
  const drop = () => client.removeQueries({ queryKey: detailKey, exact: true });
  const unused = () =>
    (cache.find({ queryKey: detailKey, exact: true })?.getObserversCount() ?? 0) === 0;
  if (unused()) {
    drop();
    return;
  }
  const stop = cache.subscribe((event) => {
    if (event.type !== "observerRemoved" || !isDetail(event.query.queryKey) || !unused()) return;
    stop();
    drop();
  });
}

const NOUN: Record<ReviewKind, [string, string]> = {
  question: ["question", "questions"],
  company: ["company", "companies"],
  round: ["round", "rounds"],
};

export function countOf(kind: ReviewKind, count: number): string {
  return `${count} ${NOUN[kind][count === 1 ? 0 : 1]}`;
}

/** What to say after a review call worked. */
export function reviewDoneMessage(kind: ReviewKind, result: ReviewResult): string {
  const what = countOf(kind, result.updated);
  if (result.status === "approved") return `${what} approved.`;
  if (result.status === "rejected") return `${what} rejected.`;
  return `${what} sent back to draft.`;
}

/**
 * The warning after approving rows whose company is still not approved, or
 * null when students can see everything that was just approved.
 */
export function hiddenWarning(result: ReviewResult): string | null {
  if (result.status !== "approved" || result.hidden_by_company <= 0) return null;
  const n = result.hidden_by_company;
  return n === 1
    ? "Approved, but 1 is still hidden: its company is not approved yet."
    : `Approved, but ${n} are still hidden: their company is not approved yet.`;
}

/** What to say when a review call failed. A review is all or nothing. */
export function reviewFailedMessage(kind: ReviewKind, error: unknown): string {
  if (error instanceof ApiError && error.kind === "not_found") {
    return `One of the selected ${NOUN[kind][1]} no longer exists, so nothing was changed. The list has been refreshed.`;
  }
  return error instanceof ApiError ? error.message : "Something went wrong. Please try again.";
}

/** A long text cut to one readable line. */
export function excerpt(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max).trimEnd()}…`;
}
