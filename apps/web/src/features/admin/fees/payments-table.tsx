"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Field, Textarea, fieldDescribedBy } from "@/components/ui/field";
import { DataTable, type Column } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { formatDate } from "@/lib/utils";

import { errorMessage, formatDateTime, formatInr } from "../format";
import { adminKeys, type Schemas } from "../queries";

import { MODE_LABEL } from "./filters";

type Payment = Schemas["Payment"];

const REASON_HINT = "Kept with the payment and shown to other admins.";

/** Cancels a payment after asking why. The payment stays in the list, marked cancelled. */
function CancelPaymentButton({ payment }: { payment: Payment }) {
  const toast = useToast();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);

  const cancel = useMutation({
    mutationFn: () =>
      unwrap(
        api.POST("/api/v1/admin/payments/{payment_id}/void", {
          params: { path: { payment_id: payment.id } },
          body: { reason: reason.trim() },
        }),
      ),
    onSettled: () => {
      for (const queryKey of [
        adminKeys.student(payment.student_id),
        adminKeys.students,
        adminKeys.fees,
        adminKeys.payments,
        adminKeys.overview,
      ]) {
        void client.invalidateQueries({ queryKey });
      }
    },
    onSuccess: () => {
      toast.success(`Payment of ${formatInr(payment.amount)} cancelled. It no longer counts.`);
      setOpen(false);
    },
  });

  const missing = reason.trim().length === 0;
  const apiReason =
    cancel.error instanceof ApiError
      ? cancel.error.details.find((d) => d.field === "reason")?.message
      : undefined;
  const reasonError = touched && missing ? "Say why this payment is being cancelled." : apiReason;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setReason("");
          setTouched(false);
          cancel.reset();
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="secondary" size="sm">
          Cancel payment
        </Button>
      </DialogTrigger>
      <DialogContent
        title={`Cancel this payment of ${formatInr(payment.amount)}?`}
        description={`${payment.student_name}, paid on ${formatDate(payment.paid_on)}. The payment stays in the list marked as cancelled, with your name and reason, and stops counting towards what was paid. This cannot be undone: to put it back, record it again.`}
      >
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (!missing && !cancel.isPending) cancel.mutate();
          }}
        >
          {cancel.isError && !apiReason ? (
            <Alert tone="danger">{errorMessage(cancel.error)}</Alert>
          ) : null}
          <Field id={`void-${payment.id}`} label="Reason" hint={REASON_HINT} error={reasonError}>
            <Textarea
              id={`void-${payment.id}`}
              rows={3}
              maxLength={500}
              value={reason}
              aria-invalid={Boolean(reasonError)}
              aria-describedby={fieldDescribedBy(`void-${payment.id}`, REASON_HINT, reasonError)}
              onChange={(event) => setReason(event.target.value)}
            />
          </Field>
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button variant="secondary">Keep payment</Button>
            </DialogClose>
            <Button type="submit" variant="danger" loading={cancel.isPending}>
              Cancel payment
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function columns(showStudent: boolean): Column<Payment>[] {
  const list: Column<Payment>[] = [
    {
      id: "amount",
      header: "Amount",
      primary: true,
      cell: (p) => (
        <span className="flex flex-wrap items-center gap-2">
          <span className={p.voided ? "text-muted line-through" : undefined}>
            {formatInr(p.amount)}
          </span>
          {p.voided ? <Badge tone="danger">Cancelled</Badge> : null}
        </span>
      ),
    },
    { id: "date", header: "Paid on", cell: (p) => formatDate(p.paid_on) },
  ];
  if (showStudent) {
    list.push({
      id: "student",
      header: "Student",
      cell: (p) => (
        <Link
          href={`/admin/students/${p.student_id}`}
          className="underline underline-offset-4 hover:no-underline"
        >
          {p.student_name}
        </Link>
      ),
    });
  }
  list.push(
    { id: "mode", header: "Paid by", cell: (p) => MODE_LABEL[p.mode] },
    { id: "course", header: "Course", cell: (p) => p.course_title ?? "—" },
    {
      id: "reference",
      header: "Reference",
      cell: (p) => <span className="break-all">{p.reference ?? "—"}</span>,
    },
    {
      id: "details",
      header: "Details",
      cell: (p) => (
        <span className="flex flex-col gap-0.5">
          {p.note ? <span className="whitespace-pre-wrap">{p.note}</span> : null}
          <span className="text-muted">
            Recorded by {p.recorded_by_name ?? "a removed account"} on{" "}
            {formatDateTime(p.created_at)}
          </span>
          {p.voided ? (
            <span>
              Cancelled by {p.voided_by_name ?? "a removed account"}
              {p.voided_at ? ` on ${formatDateTime(p.voided_at)}` : ""}
              {p.void_reason ? `: ${p.void_reason}` : ""}
            </span>
          ) : null}
        </span>
      ),
    },
  );
  return list;
}

/** A list of payments. Cancelled ones stay in it, clearly marked, with who cancelled and why. */
export function PaymentsTable({
  payments,
  caption,
  showStudent,
}: {
  payments: Payment[];
  caption: string;
  showStudent: boolean;
}) {
  return (
    <DataTable
      caption={caption}
      columns={columns(showStudent)}
      rows={payments}
      rowKey={(p) => p.id}
      actions={(p) => (p.voided ? null : <CancelPaymentButton payment={p} />)}
    />
  );
}
