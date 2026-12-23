"use client";

import { Plus, Trash2, Undo2 } from "lucide-react";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, fieldDescribedBy } from "@/components/ui/field";

import type { CourseOption } from "../queries";

import { blankRow, type EnrolmentRow, type EnrolmentStatus, type RowErrors } from "./enrolments";

const STATUS_LABEL: Record<EnrolmentStatus, string> = {
  active: "Active",
  paused: "Paused (no access for now)",
  cancelled: "Cancelled",
};

/**
 * The list of a person's courses with fee, dates and status for each, plus a
 * way to add one. It only edits the rows it is given; the parent decides what
 * to send and when.
 */
export function EnrolmentRows({
  rows,
  onChange,
  courses,
  errors,
  wasCancelled,
  notes,
}: {
  rows: EnrolmentRow[];
  onChange: (rows: EnrolmentRow[]) => void;
  /** Every course that can be given. */
  courses: CourseOption[];
  errors: Record<string, RowErrors>;
  /** Course ids that are already cancelled on the server. */
  wasCancelled?: ReadonlySet<string>;
  /** Extra line under a course, e.g. what has been paid. */
  notes?: Record<string, string>;
}) {
  const [adding, setAdding] = useState("");
  const taken = new Set(rows.map((r) => r.course_id));
  const available = courses.filter((c) => !taken.has(c.id));

  const patch = (courseId: string, change: Partial<EnrolmentRow>) =>
    onChange(rows.map((r) => (r.course_id === courseId ? { ...r, ...change } : r)));

  return (
    <div className="flex flex-col gap-3">
      {rows.length === 0 ? (
        <p className="text-muted text-sm">No courses yet. Add one below.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((row) => {
            const id = `enrol-${row.course_id}`;
            const rowErrors = errors[row.course_id] ?? {};
            const removing =
              row.existing && row.status === "cancelled" && !wasCancelled?.has(row.course_id);
            return (
              <li key={row.course_id} className="border-border rounded-md border p-3">
                <fieldset className="flex flex-col gap-3">
                  <legend className="sr-only">{row.course_title}</legend>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="flex flex-wrap items-center gap-2 font-semibold">
                      {row.course_title}
                      {!row.existing ? <Badge tone="info">New, not saved yet</Badge> : null}
                      {removing ? <Badge tone="danger">Will be cancelled</Badge> : null}
                      {row.existing && !removing && row.status === "cancelled" ? (
                        <Badge>Cancelled</Badge>
                      ) : null}
                      {row.existing && row.status === "paused" ? (
                        <Badge tone="warning">Paused</Badge>
                      ) : null}
                    </p>
                    {removing ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => patch(row.course_id, { status: "active" })}
                      >
                        <Undo2 aria-hidden="true" />
                        Keep course
                      </Button>
                    ) : row.existing && row.status === "cancelled" ? null : (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Remove ${row.course_title}`}
                        onClick={() =>
                          row.existing
                            ? patch(row.course_id, { status: "cancelled" })
                            : onChange(rows.filter((r) => r.course_id !== row.course_id))
                        }
                      >
                        <Trash2 aria-hidden="true" />
                        Remove
                      </Button>
                    )}
                  </div>
                  {notes?.[row.course_id] ? (
                    <p className="text-muted -mt-1 text-sm">{notes[row.course_id]}</p>
                  ) : null}
                  {removing ? (
                    <p className="text-sm">
                      When you save, this enrolment is cancelled and access to the course ends at
                      once. The enrolment and its payments are kept.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      <Field id={`${id}-fee`} label="Fee (₹)" error={rowErrors.fee}>
                        <Input
                          id={`${id}-fee`}
                          inputMode="decimal"
                          autoComplete="off"
                          placeholder="12000"
                          value={row.fee}
                          aria-invalid={Boolean(rowErrors.fee)}
                          aria-describedby={fieldDescribedBy(`${id}-fee`, undefined, rowErrors.fee)}
                          onChange={(e) => patch(row.course_id, { fee: e.target.value })}
                        />
                      </Field>
                      <Field
                        id={`${id}-until`}
                        label="Access until"
                        optional
                        hint="Empty means no end date."
                        error={rowErrors.access_until}
                      >
                        <Input
                          id={`${id}-until`}
                          type="date"
                          value={row.access_until}
                          aria-invalid={Boolean(rowErrors.access_until)}
                          aria-describedby={fieldDescribedBy(
                            `${id}-until`,
                            "Empty means no end date.",
                            rowErrors.access_until,
                          )}
                          onChange={(e) => patch(row.course_id, { access_until: e.target.value })}
                        />
                      </Field>
                      <Field
                        id={`${id}-due`}
                        label="Next payment due"
                        optional
                        error={rowErrors.next_due_on}
                      >
                        <Input
                          id={`${id}-due`}
                          type="date"
                          value={row.next_due_on}
                          aria-invalid={Boolean(rowErrors.next_due_on)}
                          aria-describedby={fieldDescribedBy(
                            `${id}-due`,
                            undefined,
                            rowErrors.next_due_on,
                          )}
                          onChange={(e) => patch(row.course_id, { next_due_on: e.target.value })}
                        />
                      </Field>
                      <Field id={`${id}-status`} label="Status">
                        <Select
                          id={`${id}-status`}
                          value={row.status}
                          onChange={(e) =>
                            patch(row.course_id, { status: e.target.value as EnrolmentStatus })
                          }
                        >
                          <option value="active">{STATUS_LABEL.active}</option>
                          <option value="paused">{STATUS_LABEL.paused}</option>
                          {wasCancelled?.has(row.course_id) ? (
                            <option value="cancelled">{STATUS_LABEL.cancelled}</option>
                          ) : null}
                        </Select>
                      </Field>
                    </div>
                  )}
                </fieldset>
              </li>
            );
          })}
        </ul>
      )}

      {available.length > 0 ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <Field id="enrol-add" label="Add a course" className="sm:w-80">
            <Select id="enrol-add" value={adding} onChange={(e) => setAdding(e.target.value)}>
              <option value="">Choose a course</option>
              {available.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                  {c.draft ? " (draft)" : ""}
                </option>
              ))}
            </Select>
          </Field>
          <Button
            variant="secondary"
            disabled={!adding}
            onClick={() => {
              const course = available.find((c) => c.id === adding);
              if (!course) return;
              onChange([...rows, blankRow(course)]);
              setAdding("");
            }}
          >
            <Plus aria-hidden="true" />
            Add course
          </Button>
        </div>
      ) : null}
    </div>
  );
}
