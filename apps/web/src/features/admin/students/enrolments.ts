import { AMOUNT_PATTERN, isIsoDate, normalizeAmount, sameAmount } from "../format";
import type { Schemas } from "../queries";

type StudentEnrollment = Schemas["StudentEnrollment"];
type EnrollmentEdit = Schemas["EnrollmentEdit"];
type EnrollmentIn = Schemas["EnrollmentIn"];

export type EnrolmentStatus = StudentEnrollment["status"];

/** One course in the editor. Text fields hold exactly what the inputs hold. */
export interface EnrolmentRow {
  course_id: string;
  course_title: string;
  fee: string;
  access_until: string;
  next_due_on: string;
  status: EnrolmentStatus;
  /** False for a course added in the editor and not saved yet. */
  existing: boolean;
}

export interface RowErrors {
  fee?: string;
  access_until?: string;
  next_due_on?: string;
}

export function rowsFromEnrollments(enrollments: StudentEnrollment[]): EnrolmentRow[] {
  return enrollments.map((e) => ({
    course_id: e.course_id,
    course_title: e.course_title,
    fee: e.fee_amount,
    access_until: e.access_until ?? "",
    next_due_on: e.next_due_on ?? "",
    status: e.status,
    existing: true,
  }));
}

export function blankRow(course: { id: string; title: string }): EnrolmentRow {
  return {
    course_id: course.id,
    course_title: course.title,
    fee: "",
    access_until: "",
    next_due_on: "",
    status: "active",
    existing: false,
  };
}

/**
 * What to send to `PATCH /admin/students/{id}` so the saved courses match the
 * editor: one entry per course that was added or changed, carrying only the
 * fields that changed. Courses left alone are not sent, and the API leaves
 * them alone. Removing a course is `status: "cancelled"`.
 */
export function enrolmentChanges(
  original: StudentEnrollment[],
  rows: EnrolmentRow[],
): EnrollmentEdit[] {
  const before = new Map(original.map((e) => [e.course_id, e]));
  const changes: EnrollmentEdit[] = [];
  for (const row of rows) {
    const was = before.get(row.course_id);
    if (!was) {
      const added: EnrollmentEdit = {
        course_id: row.course_id,
        fee_amount: normalizeAmount(row.fee),
        access_until: row.access_until || null,
        next_due_on: row.next_due_on || null,
      };
      if (row.status === "paused") added.status = "paused";
      changes.push(added);
      continue;
    }
    const change: EnrollmentEdit = { course_id: row.course_id };
    if (!sameAmount(row.fee, was.fee_amount)) change.fee_amount = normalizeAmount(row.fee);
    if (row.access_until !== (was.access_until ?? "")) {
      change.access_until = row.access_until || null;
    }
    if (row.next_due_on !== (was.next_due_on ?? "")) change.next_due_on = row.next_due_on || null;
    if (row.status !== was.status) change.status = row.status;
    if (Object.keys(change).length > 1) changes.push(change);
  }
  return changes;
}

/** The body for enrolling a user who has no courses yet. */
export function newEnrolments(rows: EnrolmentRow[]): EnrollmentIn[] {
  return rows.map((row) => ({
    course_id: row.course_id,
    fee_amount: normalizeAmount(row.fee),
    access_until: row.access_until || null,
    next_due_on: row.next_due_on || null,
  }));
}

/** Problems a person can fix before saving, keyed by course id. The API checks again. */
export function validateRows(rows: EnrolmentRow[], today: string): Record<string, RowErrors> {
  const problems: Record<string, RowErrors> = {};
  for (const row of rows) {
    if (row.existing && row.status === "cancelled") continue;
    const errors: RowErrors = {};
    if (!AMOUNT_PATTERN.test(row.fee.trim())) {
      errors.fee = "Enter the fee in rupees, for example 12000. Use 0 for no fee.";
    }
    if (row.access_until && !isIsoDate(row.access_until)) {
      errors.access_until = "Enter a valid date.";
    } else if (!row.existing && row.access_until && row.access_until < today) {
      errors.access_until = "The access date cannot be in the past.";
    }
    if (row.next_due_on && !isIsoDate(row.next_due_on)) {
      errors.next_due_on = "Enter a valid date.";
    }
    if (Object.keys(errors).length > 0) problems[row.course_id] = errors;
  }
  return problems;
}

/**
 * Puts the API's field messages ("enrollments.1.fee_amount") beside the course
 * they belong to. `sent` is the list that was sent, in the order it was sent.
 */
export function apiRowErrors(
  details: { field?: string | null; message: string }[],
  sent: { course_id: string }[],
): Record<string, RowErrors> {
  const out: Record<string, RowErrors> = {};
  for (const detail of details) {
    const match = /^enrollments\.(\d+)\.(fee_amount|access_until|next_due_on)$/.exec(
      detail.field ?? "",
    );
    const course = match ? sent[Number(match[1])]?.course_id : undefined;
    if (!match || !course) continue;
    const key = match[2] === "fee_amount" ? "fee" : (match[2] as "access_until" | "next_due_on");
    out[course] = { ...out[course], [key]: detail.message };
  }
  return out;
}
