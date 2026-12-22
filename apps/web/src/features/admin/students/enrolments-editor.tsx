"use client";

import { useMutation } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-dialog";
import { Skeleton } from "@/components/ui/state";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";

import { errorMessage, formatInr, todayInIndia } from "../format";
import { useAdminCourses, type Schemas } from "../queries";

import { EnrolmentRows } from "./enrolment-rows";
import {
  apiRowErrors,
  enrolmentChanges,
  rowsFromEnrollments,
  validateRows,
  type RowErrors,
} from "./enrolments";

type StudentDetail = Schemas["StudentDetail"];
type EnrollmentEdit = Schemas["EnrollmentEdit"];

/**
 * A student's courses. All changes are sent in one request, and the API saves
 * all of them or none, so a student is never left half-updated.
 */
export function EnrolmentsEditor({
  student,
  onSaved,
}: {
  student: StudentDetail;
  onSaved: (student: StudentDetail) => void;
}) {
  const toast = useToast();
  const courses = useAdminCourses();
  const [rows, setRows] = useState(() => rowsFromEnrollments(student.enrollments));
  const [showProblems, setShowProblems] = useState(false);
  const [sent, setSent] = useState<EnrollmentEdit[]>([]);

  const wasCancelled = useMemo(
    () =>
      new Set(student.enrollments.filter((e) => e.status === "cancelled").map((e) => e.course_id)),
    [student.enrollments],
  );
  const notes = useMemo(
    () =>
      Object.fromEntries(
        student.enrollments.map((e) => [
          e.course_id,
          `Paid ${formatInr(e.paid_amount)} of ${formatInr(e.fee_amount)} · started ${e.starts_on}`,
        ]),
      ),
    [student.enrollments],
  );

  const changes = enrolmentChanges(student.enrollments, rows);
  const problems = validateRows(rows, todayInIndia());
  const cancelling = changes
    .filter((c) => c.status === "cancelled")
    .map((c) => rows.find((r) => r.course_id === c.course_id)?.course_title ?? "a course");

  const save = useMutation({
    mutationFn: (enrollments: EnrollmentEdit[]) =>
      unwrap(
        api.PATCH("/api/v1/admin/students/{student_id}", {
          params: { path: { student_id: student.id } },
          body: { enrollments },
        }),
      ),
    onSuccess: (saved) => {
      toast.success("Courses saved.");
      onSaved(saved);
    },
  });

  async function submit() {
    setShowProblems(true);
    if (Object.keys(problems).length > 0 || changes.length === 0) return;
    setSent(changes);
    // A failed save is shown in this card; the form keeps what was typed.
    await save.mutateAsync(changes).catch(() => undefined);
  }

  const apiProblems: Record<string, RowErrors> =
    save.error instanceof ApiError ? apiRowErrors(save.error.details, sent) : {};
  const shown = showProblems ? { ...apiProblems, ...problems } : apiProblems;
  const blocked = showProblems && Object.keys(problems).length > 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Courses</CardTitle>
      </CardHeader>
      <CardBody className="flex flex-col gap-4">
        <p className="text-muted text-sm">
          All changes here are saved together: either every change is saved or none is. Removing a
          course cancels the enrolment, so access to that course ends at once; the enrolment and its
          payments are kept and you can make it active again later.
        </p>
        {courses.isPending ? (
          <Skeleton className="h-24 w-full" />
        ) : (
          <EnrolmentRows
            rows={rows}
            onChange={(next) => {
              setRows(next);
              save.reset();
            }}
            courses={courses.data ?? []}
            errors={shown}
            wasCancelled={wasCancelled}
            notes={notes}
          />
        )}
        {courses.isError ? (
          <Alert tone="warning">
            The list of courses could not be loaded, so a course cannot be added right now. You can
            still change the courses above.{" "}
            <Button variant="link" className="h-auto p-0" onClick={() => void courses.refetch()}>
              Try again
            </Button>
          </Alert>
        ) : null}
        {blocked ? <Alert tone="danger">Fix the fields marked above, then save.</Alert> : null}
        {save.isError ? (
          <Alert tone="danger" title="Nothing was saved">
            {errorMessage(save.error)}
          </Alert>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {cancelling.length > 0 && !blocked ? (
            <ConfirmButton
              title={`Remove ${cancelling.join(", ")}?`}
              description={`${student.full_name} loses access to ${
                cancelling.length === 1 ? "this course" : "these courses"
              } at once. The enrolment and its payments are kept, and you can make it active again later. Any other changes you made are saved at the same time.`}
              confirmLabel="Save and remove"
              onConfirm={submit}
            >
              Save changes
            </ConfirmButton>
          ) : (
            <Button
              loading={save.isPending}
              disabled={changes.length === 0}
              onClick={() => void submit()}
            >
              Save changes
            </Button>
          )}
          <Button
            variant="secondary"
            disabled={changes.length === 0 || save.isPending}
            onClick={() => {
              setRows(rowsFromEnrollments(student.enrollments));
              setShowProblems(false);
              save.reset();
            }}
          >
            Discard changes
          </Button>
          <span className="text-muted text-sm" role="status">
            {changes.length === 0
              ? "No unsaved changes."
              : `${changes.length} course${changes.length === 1 ? "" : "s"} changed, not saved yet.`}
          </span>
        </div>
      </CardBody>
    </Card>
  );
}
