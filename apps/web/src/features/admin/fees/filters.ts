import { UUID_PATTERN, isIsoDate } from "../format";
import { cleanSearch, readChoice, readPage } from "../url-params";

export const FEES_PAGE_SIZE = 25;

export const FEE_VIEWS = ["students", "payments", "courses", "expiring"] as const;
const FEE_STATES = ["due", "cleared", "no_fee"] as const;
/**
 * The ways a payment can be recorded. ONE list: the "Record payment" form
 * offers exactly these, and so does the "Paid by" filter on the payments
 * list, so the filter never offers a method nobody can record.
 */
export const RECORDABLE_MODES = ["upi", "bank_transfer", "cash", "other"] as const;
export type RecordableMode = (typeof RECORDABLE_MODES)[number];

/** Every method a stored payment can carry. "card" exists on old rows only; it has a label, no option. */
export const PAYMENT_MODES = [...RECORDABLE_MODES, "card"] as const;
export const EXPIRING_DAYS = [7, 14, 30, 60, 90] as const;

export type PaymentMode = (typeof PAYMENT_MODES)[number];

export const MODE_LABEL: Record<PaymentMode, string> = {
  upi: "UPI",
  bank_transfer: "Bank transfer",
  cash: "Cash",
  card: "Card",
  other: "Other",
};

export interface FeeFilters {
  view: (typeof FEE_VIEWS)[number];
  page: number;
  /** Shared by the students and payments views. */
  course: string | null;
  // Students view. The search text is not here: it is never kept in the address.
  state: (typeof FEE_STATES)[number] | null;
  // Payments view
  student: string | null;
  mode: RecordableMode | null;
  from: string;
  to: string;
  /** Show cancelled payments too. */
  cancelled: boolean;
  // Expiring view
  days: number;
}

function readUuid(params: URLSearchParams, name: string): string | null {
  const value = params.get(name);
  return value && UUID_PATTERN.test(value) ? value : null;
}

function readDate(params: URLSearchParams, name: string): string {
  const value = params.get(name) ?? "";
  return isIsoDate(value) ? value : "";
}

export function parseFeeFilters(params: URLSearchParams): FeeFilters {
  const days = Number.parseInt(params.get("days") ?? "", 10);
  return {
    view: readChoice(params, "view", FEE_VIEWS) ?? "students",
    page: readPage(params),
    course: readUuid(params, "course"),
    state: readChoice(params, "state", FEE_STATES),
    student: readUuid(params, "student"),
    mode: readChoice(params, "mode", RECORDABLE_MODES),
    from: readDate(params, "from"),
    to: readDate(params, "to"),
    cancelled: params.get("cancelled") !== "hide",
    days: Number.isInteger(days) && days >= 0 && days <= 365 ? days : 7,
  };
}

/** Only what belongs to the chosen view is kept, so the address stays short. */
export function serializeFeeFilters(filters: FeeFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.view !== "students") params.set("view", filters.view);
  if (filters.view === "students") {
    if (filters.state) params.set("state", filters.state);
    if (filters.course) params.set("course", filters.course);
  }
  if (filters.view === "payments") {
    if (filters.student) params.set("student", filters.student);
    if (filters.course) params.set("course", filters.course);
    if (filters.mode) params.set("mode", filters.mode);
    if (filters.from) params.set("from", filters.from);
    if (filters.to) params.set("to", filters.to);
    if (!filters.cancelled) params.set("cancelled", "hide");
  }
  if (filters.view === "expiring" && filters.days !== 7) params.set("days", String(filters.days));
  if ((filters.view === "students" || filters.view === "payments") && filters.page > 1) {
    params.set("page", String(filters.page));
  }
  return params;
}

/** Filters of the fees table, as the API names them (list and CSV export). */
export function feeTableQuery(filters: FeeFilters, search = "") {
  return {
    q: cleanSearch(search) || undefined,
    course_id: filters.course ?? undefined,
    state: filters.state ?? undefined,
  };
}

/** Filters of the payments list, as the API names them (list and CSV export). */
export function paymentsQuery(filters: FeeFilters) {
  return {
    student_id: filters.student ?? undefined,
    course_id: filters.course ?? undefined,
    mode: filters.mode ?? undefined,
    from: filters.from || undefined,
    to: filters.to || undefined,
    include_voided: filters.cancelled,
  };
}

export const FEES_EXPORT_PATH = "/api/v1/admin/fees/export.csv";
export const PAYMENTS_EXPORT_PATH = "/api/v1/admin/payments/export.csv";

function exportHref(path: string, query: Record<string, string | boolean | undefined>): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined) params.set(name, String(value));
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

/**
 * Same-origin link to the fees table as a CSV file, with the filters on
 * screen. With search text it must only be built at the moment of the click
 * (see ExportLink), never put in a page address or left in a rendered link.
 */
export function feesExportHref(filters: FeeFilters, search = ""): string {
  return exportHref(FEES_EXPORT_PATH, feeTableQuery(filters, search));
}

/** Same-origin link to the payments as a CSV file, with the filters on screen. */
export function paymentsExportHref(filters: FeeFilters): string {
  return exportHref(PAYMENTS_EXPORT_PATH, paymentsQuery(filters));
}
