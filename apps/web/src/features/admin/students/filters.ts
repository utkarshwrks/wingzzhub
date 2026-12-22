import { UUID_PATTERN } from "../format";
import { cleanSearch, readChoice, readPage } from "../url-params";

export const STUDENT_PAGE_SIZE = 25;

const STATUSES = ["active", "blocked"] as const;
const FEE_STATES = ["due", "cleared", "no_fee"] as const;
const SIGNED_IN = ["no", "yes"] as const;
const SORTS = ["newest", "oldest", "name", "due"] as const;
export const EXPIRING_CHOICES = [7, 14, 30, 60, 90] as const;

/**
 * The filters kept in the address bar. The search text (a name, phone or
 * email) is deliberately not one of them: it stays in the screen's own state
 * so it never reaches browser history, bookmarks or shared links.
 */
export interface StudentFilters {
  status: (typeof STATUSES)[number] | null;
  course: string | null;
  fee: (typeof FEE_STATES)[number] | null;
  /** "no": has not signed in yet. */
  signedIn: (typeof SIGNED_IN)[number] | null;
  /** Course access ends within this many days. */
  expiring: number | null;
  sort: (typeof SORTS)[number];
  page: number;
}

export function parseStudentFilters(params: URLSearchParams): StudentFilters {
  const course = params.get("course");
  const expiring = Number.parseInt(params.get("expiring") ?? "", 10);
  return {
    status: readChoice(params, "status", STATUSES),
    course: course && UUID_PATTERN.test(course) ? course : null,
    fee: readChoice(params, "fee", FEE_STATES),
    signedIn: readChoice(params, "signed_in", SIGNED_IN),
    expiring: Number.isInteger(expiring) && expiring >= 0 && expiring <= 365 ? expiring : null,
    sort: readChoice(params, "sort", SORTS) ?? "newest",
    page: readPage(params),
  };
}

export function serializeStudentFilters(filters: StudentFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.status) params.set("status", filters.status);
  if (filters.course) params.set("course", filters.course);
  if (filters.fee) params.set("fee", filters.fee);
  if (filters.signedIn) params.set("signed_in", filters.signedIn);
  if (filters.expiring !== null) params.set("expiring", String(filters.expiring));
  if (filters.sort !== "newest") params.set("sort", filters.sort);
  if (filters.page > 1) params.set("page", String(filters.page));
  return params;
}

/** The query the API expects for these filters. */
export function studentListQuery(filters: StudentFilters, search = "") {
  return {
    q: cleanSearch(search) || undefined,
    status: filters.status ?? undefined,
    course_id: filters.course ?? undefined,
    fee_state: filters.fee ?? undefined,
    signed_in: filters.signedIn === null ? undefined : filters.signedIn === "yes",
    expiring_within_days: filters.expiring ?? undefined,
    sort: filters.sort,
    limit: STUDENT_PAGE_SIZE,
    offset: (filters.page - 1) * STUDENT_PAGE_SIZE,
  };
}

export function hasStudentFilters(filters: StudentFilters, search = ""): boolean {
  return Boolean(
    cleanSearch(search) ||
    filters.status ||
    filters.course ||
    filters.fee ||
    filters.signedIn ||
    filters.expiring !== null,
  );
}
