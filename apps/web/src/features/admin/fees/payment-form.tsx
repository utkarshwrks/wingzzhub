"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IndianRupee } from "lucide-react";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { Alert } from "@/components/ui/alert";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea, fieldDescribedBy } from "@/components/ui/field";
import { QueryState } from "@/components/ui/query-state";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";

import {
  AMOUNT_PATTERN,
  errorMessage,
  fieldErrors,
  formatInr,
  isIsoDate,
  isPositiveAmount,
  normalizeAmount,
  otherErrors,
  todayInIndia,
} from "../format";
import { adminKeys, type Schemas } from "../queries";

import { MODE_LABEL, RECORDABLE_MODES } from "./filters";

type Enrollment = Schemas["StudentEnrollment"];
type Payment = Schemas["Payment"];

/** Shape and friendly messages only. The API validates everything again. */
export function paymentSchema(today: string) {
  return z.object({
    amount: z
      .string()
      .trim()
      .regex(AMOUNT_PATTERN, "Enter the amount in rupees, for example 5000 or 5000.50.")
      .refine(isPositiveAmount, "The amount must be more than zero."),
    mode: z.enum(RECORDABLE_MODES, "Choose how it was paid."),
    enrollment_id: z.string(),
    paid_on: z
      .string()
      .refine(isIsoDate, "Enter the date it was paid.")
      .refine((value) => value <= today, "The payment date cannot be in the future."),
    reference: z.string().trim().max(120, "Use 120 characters or fewer."),
    note: z.string().trim().max(500, "Use 500 characters or fewer."),
  });
}

type Values = z.infer<ReturnType<typeof paymentSchema>>;

const FIELDS = ["amount", "mode", "enrollment_id", "paid_on", "reference", "note"] as const;
const REFERENCE_HINT = "UPI or bank reference number, or receipt number.";

function failureText(error: unknown): string {
  if (error instanceof ApiError && error.code === "request_in_progress") {
    return "This payment is already being saved. Wait a few seconds, then check the payments list before trying again.";
  }
  if (error instanceof ApiError && error.code === "idempotency_key_reused") {
    return "A payment was already saved from this form, so this one was not recorded. Close the form and check the payments list. To record a different payment, open the form again.";
  }
  return errorMessage(error);
}

/**
 * Records one payment.
 *
 * The form makes one Idempotency-Key when it opens and sends it with every
 * attempt, so a double tap, or a retry after a lost connection, can never
 * record the payment twice: the API answers a repeat with the first payment.
 */
export function PaymentForm({
  studentId,
  studentName,
  enrollments,
  onRecorded,
  onCancel,
}: {
  studentId: string;
  studentName: string;
  enrollments: Enrollment[];
  onRecorded: (payment: Payment) => void;
  onCancel?: () => void;
}) {
  const toast = useToast();
  const client = useQueryClient();
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const today = todayInIndia();
  const schema = useMemo(() => paymentSchema(today), [today]);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      amount: "",
      mode: "upi",
      enrollment_id: "",
      paid_on: today,
      reference: "",
      note: "",
    },
  });

  const record = useMutation({
    mutationFn: (values: Values) =>
      unwrap(
        api.POST("/api/v1/admin/students/{student_id}/payments", {
          params: {
            path: { student_id: studentId },
            header: { "Idempotency-Key": idempotencyKey },
          },
          body: {
            amount: normalizeAmount(values.amount),
            mode: values.mode,
            enrollment_id: values.enrollment_id || null,
            paid_on: values.paid_on,
            reference: values.reference || null,
            note: values.note || null,
          },
        }),
      ),
    onSuccess: (payment) => {
      toast.success(
        payment.replayed
          ? "That payment was already saved. It was not recorded twice."
          : `Payment of ${formatInr(payment.amount)} recorded for ${studentName}.`,
      );
      for (const queryKey of [
        adminKeys.student(studentId),
        adminKeys.students,
        adminKeys.fees,
        adminKeys.payments,
        adminKeys.overview,
      ]) {
        void client.invalidateQueries({ queryKey });
      }
      onRecorded(payment);
    },
  });

  const fromApi = fieldErrors(record.error);
  const message = (name: (typeof FIELDS)[number]) =>
    errors[name]?.message ??
    fromApi[name] ??
    (name === "paid_on" &&
    record.error instanceof ApiError &&
    record.error.code === "paid_on_in_future"
      ? record.error.message
      : undefined);
  const rest = otherErrors(record.error, FIELDS);

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={handleSubmit((values) => {
        if (!record.isPending) record.mutate(values);
      })}
    >
      {record.isError ? (
        <Alert tone="danger" title="The payment was not recorded">
          {failureText(record.error)}
          {rest.length > 0 ? (
            <ul className="mt-1 list-disc pl-5">
              {rest.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ul>
          ) : null}
        </Alert>
      ) : null}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field id="pay-amount" label="Amount (₹)" error={message("amount")}>
          <Input
            id="pay-amount"
            inputMode="decimal"
            autoComplete="off"
            placeholder="5000"
            aria-invalid={Boolean(message("amount"))}
            aria-describedby={fieldDescribedBy("pay-amount", undefined, message("amount"))}
            {...register("amount")}
          />
        </Field>
        <Field id="pay-date" label="Paid on" error={message("paid_on")}>
          <Input
            id="pay-date"
            type="date"
            max={today}
            aria-invalid={Boolean(message("paid_on"))}
            aria-describedby={fieldDescribedBy("pay-date", undefined, message("paid_on"))}
            {...register("paid_on")}
          />
        </Field>
        <Field id="pay-mode" label="Paid by" error={message("mode")}>
          <Select
            id="pay-mode"
            aria-invalid={Boolean(message("mode"))}
            aria-describedby={fieldDescribedBy("pay-mode", undefined, message("mode"))}
            {...register("mode")}
          >
            {RECORDABLE_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {MODE_LABEL[mode]}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="pay-course" label="For course" optional error={message("enrollment_id")}>
          <Select
            id="pay-course"
            aria-invalid={Boolean(message("enrollment_id"))}
            aria-describedby={fieldDescribedBy("pay-course", undefined, message("enrollment_id"))}
            {...register("enrollment_id")}
          >
            <option value="">Not for one course</option>
            {enrollments.map((e) => (
              <option key={e.id} value={e.id}>
                {e.course_title}
                {e.status === "active" ? "" : ` (${e.status})`}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field
        id="pay-reference"
        label="Reference"
        optional
        hint={REFERENCE_HINT}
        error={message("reference")}
      >
        <Input
          id="pay-reference"
          autoComplete="off"
          maxLength={120}
          aria-invalid={Boolean(message("reference"))}
          aria-describedby={fieldDescribedBy("pay-reference", REFERENCE_HINT, message("reference"))}
          {...register("reference")}
        />
      </Field>
      <Field id="pay-note" label="Note" optional error={message("note")}>
        <Textarea
          id="pay-note"
          rows={2}
          maxLength={500}
          className="min-h-20"
          aria-invalid={Boolean(message("note"))}
          aria-describedby={fieldDescribedBy("pay-note", undefined, message("note"))}
          {...register("note")}
        />
      </Field>
      <p className="text-muted text-sm">
        A recorded payment cannot be edited or deleted. If you make a mistake, cancel the payment
        with a reason and record the right one.
      </p>
      <div className="flex justify-end gap-2">
        {onCancel ? (
          <Button variant="secondary" onClick={onCancel} disabled={record.isPending}>
            Close
          </Button>
        ) : null}
        <Button type="submit" loading={record.isPending}>
          Record payment
        </Button>
      </div>
    </form>
  );
}

/** Loads the student's courses, then shows the form. Used where only the id is known. */
function PaymentFormForStudent({
  studentId,
  studentName,
  onDone,
}: {
  studentId: string;
  studentName: string;
  onDone: () => void;
}) {
  const student = useQuery({
    queryKey: adminKeys.student(studentId),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/admin/students/{student_id}", {
          params: { path: { student_id: studentId } },
        }),
      ),
  });
  return (
    <QueryState query={student} what="student">
      {(data) => (
        <PaymentForm
          studentId={studentId}
          studentName={studentName}
          enrollments={data.enrollments}
          onRecorded={onDone}
          onCancel={onDone}
        />
      )}
    </QueryState>
  );
}

/**
 * A button that opens the payment form in a dialog. The form is created each
 * time the dialog opens, which is what gives each opening its own
 * Idempotency-Key.
 */
export function RecordPaymentButton({
  studentId,
  studentName,
  enrollments,
  ...button
}: {
  studentId: string;
  studentName: string;
  /** The student's courses, when the caller already has them. */
  enrollments?: Enrollment[];
} & Omit<ButtonProps, "onClick" | "children">) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button {...button}>
          <IndianRupee aria-hidden="true" />
          Record payment
        </Button>
      </DialogTrigger>
      {open ? (
        <DialogContent
          title="Record a payment"
          description={`From ${studentName}`}
          className="sm:max-w-xl"
        >
          {enrollments ? (
            <PaymentForm
              studentId={studentId}
              studentName={studentName}
              enrollments={enrollments}
              onRecorded={close}
              onCancel={close}
            />
          ) : (
            <PaymentFormForStudent studentId={studentId} studentName={studentName} onDone={close} />
          )}
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
