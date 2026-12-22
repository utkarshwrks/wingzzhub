import { UUID_PATTERN } from "../format";
import { readChoice, readPage } from "../url-params";

export const QUEUE_PAGE_SIZE = 25;

const KINDS = ["resume", "linkedin"] as const;
const STATUSES = ["pending", "in_review", "reviewed"] as const;

export interface QueueFilters {
  kind: (typeof KINDS)[number] | null;
  status: (typeof STATUSES)[number] | null;
  course: string | null;
  /** Only one student's submissions (linked from the student page). */
  student: string | null;
  page: number;
}

function readUuid(params: URLSearchParams, name: string): string | null {
  const value = params.get(name);
  return value && UUID_PATTERN.test(value) ? value : null;
}

export function parseQueueFilters(params: URLSearchParams): QueueFilters {
  return {
    kind: readChoice(params, "kind", KINDS),
    status: readChoice(params, "status", STATUSES),
    course: readUuid(params, "course"),
    student: readUuid(params, "student"),
    page: readPage(params),
  };
}

export function serializeQueueFilters(filters: QueueFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.kind) params.set("kind", filters.kind);
  if (filters.status) params.set("status", filters.status);
  if (filters.course) params.set("course", filters.course);
  if (filters.student) params.set("student", filters.student);
  if (filters.page > 1) params.set("page", String(filters.page));
  return params;
}

export function queueQuery(filters: QueueFilters) {
  return {
    kind: filters.kind ?? undefined,
    status: filters.status ?? undefined,
    course_id: filters.course ?? undefined,
    student_id: filters.student ?? undefined,
    limit: QUEUE_PAGE_SIZE,
    offset: (filters.page - 1) * QUEUE_PAGE_SIZE,
  };
}

/**
 * A web address a student typed, if it is safe to make clickable: it must be
 * a well-formed `https:` address. Anything else (http, javascript:, data:,
 * plain text) is shown as text only.
 */
export function safeHttpsUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && url.hostname ? url.href : null;
  } catch {
    return null;
  }
}

/** The file link must be a path on our own site, under the API. */
export function safeFilePath(value: string): string | null {
  return /^\/api\/v1\/[A-Za-z0-9/_-]+\?token=[A-Za-z0-9._~%=-]+$/.test(value) ? value : null;
}

export const KIND_LABEL = { resume: "Resume", linkedin: "LinkedIn profile" } as const;
export const STATUS_LABEL = {
  pending: "Waiting",
  in_review: "In review",
  reviewed: "Reviewed",
} as const;
export const STATUS_TONE = {
  pending: "warning",
  in_review: "info",
  reviewed: "success",
} as const;
