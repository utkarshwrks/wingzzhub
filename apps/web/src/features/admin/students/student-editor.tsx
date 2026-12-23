"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-dialog";
import { Field, Input, fieldDescribedBy } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/state";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { formatDate } from "@/lib/utils";

import { useUnsavedGuard } from "../content/shared/use-unsaved-guard";
import { errorMessage, fieldErrors, formatInr, otherErrors, plural, todayInIndia } from "../format";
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
type UpdateStudent = Schemas["UpdateStudent"];
type EnrollmentEdit = Schemas["EnrollmentEdit"];

const PHONE_HINT = "Shown in the watermark on course pages.";
const LEAVE_MESSAGE = "You have changes to this student that are not saved. Leave anyway?";

/** Shape and friendly messages only. The API validates everything again. */
export const profileSchema = z.object({
  full_name: z
    .string()
    .trim()
    .min(1, "Enter the student's full name.")
    .max(120, "Use 120 characters or fewer."),
  phone: z
    .string()
    .trim()
    .refine(
      (v) => v === "" || /^[0-9+ -]{7,20}$/.test(v),
      "Use 7 to 20 digits. Spaces, + and - are allowed.",
    ),
});

type Values = z.infer<typeof profileSchema>;

/** Changes only when something the courses card edits has changed on the server. */
export function enrolmentsVersion(student: StudentDetail): string {
  return student.enrollments
    .map((e) => [e.course_id, e.fee_amount, e.access_until, e.next_due_on, e.status].join(":"))
    .join("|");
}

/**
 * The one request that saves the page: the details when they were edited, and
 * only the courses that changed. Null when there is nothing to save.
 */
export function studentUpdateBody(
  details: Values | null,
  courses: EnrollmentEdit[],
): UpdateStudent | null {
  if (!details && courses.length === 0) return null;
  const body: UpdateStudent = {};
  if (details) {
    body.full_name = details.full_name;
    // An empty phone is sent as null, which clears it.
    body.phone = details.phone || null;
  }
  if (courses.length > 0) body.enrollments = courses;
  return body;
}

/** The page's one status line. It never says "no unsaved changes" while either card is edited. */
export function unsavedSummary(detailsEdited: boolean, coursesChanged: number): string {
  if (!detailsEdited && coursesChanged === 0) return "No unsaved changes.";
  const parts = [
    detailsEdited ? "details edited" : null,
    coursesChanged > 0 ? `${plural(coursesChanged, "course")} changed` : null,
  ].filter(Boolean);
  return `Not saved yet: ${parts.join(", ")}.`;
}

/**
 * A student's details and courses, as two cards with one "Save changes".
 * Everything is sent in one request, and the API saves all of it or none, so
 * a student is never left half-updated and no card's edits are lost because
 * the other card's button was pressed. Leaving the page with either card
 * edited asks first.
 */
export function StudentEditor({
  student,
  onSaved,
}: {
  student: StudentDetail;
  onSaved: (student: StudentDetail) => void;
}) {
  const toast = useToast();
  const courses = useAdminCourses();
  const {
    register,
    trigger,
    getValues,
    reset,
    formState: { errors, isDirty: detailsEdited },
  } = useForm<Values>({
    resolver: zodResolver(profileSchema),
    defaultValues: { full_name: student.full_name, phone: student.phone ?? "" },
  });

  const version = enrolmentsVersion(student);
  const [rowsVersion, setRowsVersion] = useState(version);
  const [rows, setRows] = useState(() => rowsFromEnrollments(student.enrollments));
  const [showProblems, setShowProblems] = useState(false);
  const [sent, setSent] = useState<EnrollmentEdit[]>([]);

  // The saved courses changed (this page saved them, or a payment moved a
  // date): start again from what the server holds.
  if (rowsVersion !== version) {
    setRowsVersion(version);
    setRows(rowsFromEnrollments(student.enrollments));
    setShowProblems(false);
  }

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
          `Paid ${formatInr(e.paid_amount)} of ${formatInr(e.fee_amount)} · started ${formatDate(e.starts_on)}`,
        ]),
      ),
    [student.enrollments],
  );

  const changes = enrolmentChanges(student.enrollments, rows);
  const problems = validateRows(rows, todayInIndia());
  const cancelling = changes
    .filter((c) => c.status === "cancelled")
    .map((c) => rows.find((r) => r.course_id === c.course_id)?.course_title ?? "a course");
  const dirty = detailsEdited || changes.length > 0;

  const save = useMutation({
    mutationFn: (body: UpdateStudent) =>
      unwrap(
        api.PATCH("/api/v1/admin/students/{student_id}", {
          params: { path: { student_id: student.id } },
          body,
        }),
      ),
    onSuccess: (saved) => {
      reset({ full_name: saved.full_name, phone: saved.phone ?? "" });
      setRows(rowsFromEnrollments(saved.enrollments));
      setRowsVersion(enrolmentsVersion(saved));
      setShowProblems(false);
      toast.success("Changes saved.");
      onSaved(saved);
    },
  });

  useUnsavedGuard(dirty && !save.isPending, LEAVE_MESSAGE);

  async function submit() {
    setShowProblems(true);
    // Only what was edited is checked, so an old value in one card never
    // stops a change to the other from being saved.
    const detailsOk = detailsEdited ? await trigger() : true;
    const coursesOk = changes.length === 0 || Object.keys(problems).length === 0;
    if (!detailsOk || !coursesOk) return;
    const body = studentUpdateBody(
      detailsEdited ? profileSchema.parse(getValues()) : null,
      changes,
    );
    if (!body) return;
    setSent(changes);
    // A failed save is shown beside the button; the page keeps what was typed.
    await save.mutateAsync(body).catch(() => undefined);
  }

  function discard() {
    reset({ full_name: student.full_name, phone: student.phone ?? "" });
    setRows(rowsFromEnrollments(student.enrollments));
    setShowProblems(false);
    save.reset();
  }

  const fromApi = fieldErrors(save.error);
  const nameError = errors.full_name?.message ?? fromApi.full_name;
  const phoneError = errors.phone?.message ?? fromApi.phone;
  const apiProblems: Record<string, RowErrors> =
    save.error instanceof ApiError ? apiRowErrors(save.error.details, sent) : {};
  const shown = showProblems ? { ...apiProblems, ...problems } : apiProblems;
  const rowFields = Object.keys(fromApi).filter((field) => field.startsWith("enrollments."));
  const rest = otherErrors(save.error, ["full_name", "phone", ...rowFields]);
  const blocked =
    showProblems &&
    ((changes.length > 0 && Object.keys(problems).length > 0) ||
      (detailsEdited && Object.keys(errors).length > 0));

  return (
    <form
      className="flex flex-col gap-5"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        // With a course being removed, Enter must not skip the confirmation.
        if (cancelling.length === 0) void submit();
      }}
    >
      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>Details</CardTitle>
          {detailsEdited ? <Badge tone="warning">Edited, not saved yet</Badge> : null}
        </CardHeader>
        <CardBody className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field id="profile-name" label="Full name" error={nameError}>
              <Input
                id="profile-name"
                autoComplete="off"
                aria-invalid={Boolean(nameError)}
                aria-describedby={fieldDescribedBy("profile-name", undefined, nameError)}
                {...register("full_name", { onChange: () => save.reset() })}
              />
            </Field>
            <Field id="profile-phone" label="Phone" optional hint={PHONE_HINT} error={phoneError}>
              <Input
                id="profile-phone"
                type="tel"
                inputMode="tel"
                autoComplete="off"
                aria-invalid={Boolean(phoneError)}
                aria-describedby={fieldDescribedBy("profile-phone", PHONE_HINT, phoneError)}
                {...register("phone", { onChange: () => save.reset() })}
              />
            </Field>
          </div>
          <p className="text-muted text-sm">
            Email: <span className="text-text break-all">{student.email}</span>. The email is the
            sign-in name and cannot be changed here.
          </p>
        </CardBody>
      </Card>

      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>Courses</CardTitle>
          {changes.length > 0 ? (
            <Badge tone="warning">{plural(changes.length, "course")} changed, not saved yet</Badge>
          ) : null}
        </CardHeader>
        <CardBody className="flex flex-col gap-4">
          <p className="text-muted text-sm">
            Removing a course cancels the enrolment, so access to that course ends at once; the
            enrolment and its payments are kept and you can make it active again later.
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
              The list of courses could not be loaded, so a course cannot be added right now. You
              can still change the courses above.{" "}
              <Button variant="link" className="h-auto p-0" onClick={() => void courses.refetch()}>
                Try again
              </Button>
            </Alert>
          ) : null}
        </CardBody>
      </Card>

      <section
        aria-label="Save changes"
        className="border-border bg-surface flex flex-col gap-3 rounded-lg border p-4"
      >
        <p className="text-muted text-sm">
          Details and courses are saved together: either every change is saved or none is.
        </p>
        {blocked ? <Alert tone="danger">Fix the fields marked above, then save.</Alert> : null}
        {save.isError ? (
          <Alert tone="danger" title="Nothing was saved">
            {errorMessage(save.error)}
            {rest.length > 0 ? (
              <ul className="mt-1 list-disc pl-5">
                {rest.map((message) => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            ) : null}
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
            <Button type="submit" loading={save.isPending} disabled={!dirty}>
              Save changes
            </Button>
          )}
          <Button variant="secondary" disabled={!dirty || save.isPending} onClick={discard}>
            Discard changes
          </Button>
          <span className="text-muted text-sm" role="status">
            {unsavedSummary(detailsEdited, changes.length)}
          </span>
        </div>
      </section>
    </form>
  );
}
