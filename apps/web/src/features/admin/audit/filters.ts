import { UUID_PATTERN, isIsoDate } from "../format";

export const AUDIT_PAGE_SIZE = 50;

/** Areas of the log. The value is the start of the action name the API filters on. */
export const AUDIT_AREAS = [
  { value: "student.", label: "Students" },
  { value: "payment.", label: "Payments" },
  { value: "team.", label: "Team" },
  { value: "submission.", label: "Reviews" },
  { value: "course.", label: "Courses" },
  { value: "lesson.", label: "Lessons" },
  { value: "quiz.", label: "Quizzes" },
  { value: "library.", label: "Library" },
  { value: "booking", label: "Counselling sessions" },
  { value: "availability", label: "Counselling hours" },
  { value: "question_bank.", label: "Question bank" },
  { value: "feature.", label: "Feature access" },
  { value: "setting.", label: "Settings" },
] as const;

export const AUDIT_ENTITIES = [
  { value: "profile", label: "Person" },
  { value: "payment", label: "Payment" },
  { value: "submission", label: "Submission" },
  { value: "course", label: "Course" },
  { value: "module", label: "Module" },
  { value: "lesson", label: "Lesson" },
  { value: "lesson_asset", label: "Lesson file" },
  { value: "quiz", label: "Quiz" },
  { value: "library_item", label: "Library item" },
  { value: "referral_code", label: "Referral code" },
  { value: "gd_topic", label: "GD topic" },
  { value: "word", label: "Word" },
  { value: "practice_set", label: "Practice set" },
  { value: "notice_board", label: "Notice board" },
  { value: "movie", label: "Film" },
  { value: "writing_prompt", label: "Writing prompt" },
  { value: "job_opening", label: "Academy opening" },
  { value: "job_listing", label: "Job listing" },
  { value: "ai_index_job", label: "Search index job" },
  { value: "mba_case_study", label: "Case study" },
  { value: "mba_presentation_topic", label: "Presentation topic" },
  { value: "mba_presentation", label: "Effective presentation" },
  { value: "upload", label: "Upload" },
  { value: "booking", label: "Counselling session" },
  { value: "trainer_profile", label: "Trainer profile" },
  { value: "trainer_availability", label: "Weekly hours" },
  { value: "trainer_availability_exception", label: "Time off or extra hours" },
  { value: "question", label: "Question" },
  { value: "company", label: "Company" },
  { value: "company_round", label: "Company round" },
] as const;

export interface AuditFilters {
  actor: string | null;
  /** An action name or the start of one, e.g. "payment." or "student.blocked". */
  action: string;
  entity: string;
  /** First and last day to show, as "YYYY-MM-DD" in Indian time. */
  from: string;
  to: string;
}

const ACTION = /^[a-z][a-z0-9_.]{0,59}$/;
const ENTITY = /^[a-z][a-z0-9_]{0,59}$/;

export function parseAuditFilters(params: URLSearchParams): AuditFilters {
  const actor = params.get("actor");
  const action = (params.get("action") ?? "").trim().toLowerCase();
  const entity = (params.get("entity") ?? "").trim().toLowerCase();
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  return {
    actor: actor && UUID_PATTERN.test(actor) ? actor : null,
    action: ACTION.test(action) ? action : "",
    entity: ENTITY.test(entity) ? entity : "",
    from: isIsoDate(from) ? from : "",
    to: isIsoDate(to) ? to : "",
  };
}

export function serializeAuditFilters(filters: AuditFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.actor) params.set("actor", filters.actor);
  if (filters.action) params.set("action", filters.action);
  if (filters.entity) params.set("entity", filters.entity);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  return params;
}

function nextDay(date: string): string {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

/**
 * The query for one page of the log. Days are Indian days: "from" starts at
 * midnight IST, and "to" includes that whole day (the API's `to` means
 * "before", so the next midnight is sent).
 */
export function auditQuery(filters: AuditFilters, cursor: string | null) {
  return {
    limit: AUDIT_PAGE_SIZE,
    cursor: cursor ?? undefined,
    actor_id: filters.actor ?? undefined,
    action: filters.action || undefined,
    entity_type: filters.entity || undefined,
    from: filters.from ? `${filters.from}T00:00:00+05:30` : undefined,
    to: filters.to ? `${nextDay(filters.to)}T00:00:00+05:30` : undefined,
  };
}

export function hasAuditFilters(filters: AuditFilters): boolean {
  return Boolean(filters.actor || filters.action || filters.entity || filters.from || filters.to);
}
