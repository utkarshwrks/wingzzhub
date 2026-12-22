"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Receipt } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/card";
import { Pagination } from "@/components/ui/pagination";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState, Skeleton } from "@/components/ui/state";
import { api, unwrap } from "@/lib/api/client";

import { formatInr, isPositiveAmount } from "../format";
import { adminKeys, type Schemas } from "../queries";

import { RecordPaymentButton } from "./payment-form";
import { PaymentsTable } from "./payments-table";

type StudentDetail = Schemas["StudentDetail"];

const PAGE_SIZE = 20;

/** The fees part of a student's page: what is owed, and every payment. */
export function StudentPayments({ student }: { student: StudentDetail }) {
  const [page, setPage] = useState(1);
  const payments = useQuery({
    // Under the student's key, so recording or cancelling a payment refreshes it.
    queryKey: [...adminKeys.studentPayments(student.id), page],
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/admin/students/{student_id}/payments", {
          params: {
            path: { student_id: student.id },
            query: { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE },
          },
        }),
      ),
    placeholderData: keepPreviousData,
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Fees and payments</CardTitle>
        <RecordPaymentButton
          size="sm"
          studentId={student.id}
          studentName={student.full_name}
          enrollments={student.enrollments}
        />
      </CardHeader>
      <CardBody className="flex flex-col gap-4">
        <dl className="grid grid-cols-3 gap-3">
          <div>
            <dt className="text-muted text-sm">Total fee</dt>
            <dd className="text-lg font-bold tabular-nums">{formatInr(student.total_fee)}</dd>
          </div>
          <div>
            <dt className="text-muted text-sm">Paid</dt>
            <dd className="text-success text-lg font-bold tabular-nums">
              {formatInr(student.total_paid)}
            </dd>
          </div>
          <div>
            <dt className="text-muted text-sm">Due</dt>
            <dd className="text-lg font-bold tabular-nums">
              {isPositiveAmount(student.total_due) ? formatInr(student.total_due) : "Nothing due"}
            </dd>
          </div>
        </dl>
        <p className="text-muted text-sm">
          Payments cannot be edited or deleted. If one was recorded by mistake, cancel it with a
          reason and record the right one. Cancelled payments stay in this list and do not count.{" "}
          <Link
            href={`/admin/fees?view=payments&student=${student.id}`}
            className="text-accent underline underline-offset-4"
          >
            Open in the payments list
          </Link>
        </p>
        <QueryState
          query={payments}
          what="list of payments"
          loading={<Skeleton className="h-20 w-full" />}
          isEmpty={(data) => data.items.length === 0}
          empty={
            <EmptyState
              icon={<Receipt aria-hidden="true" />}
              title="No payments yet"
              description="Record a payment when the student pays by UPI, bank transfer or cash."
              className="py-6"
            />
          }
        >
          {(data) => (
            <div className="flex flex-col gap-3">
              <PaymentsTable
                payments={data.items}
                caption={`Payments from ${student.full_name}`}
                showStudent={false}
              />
              <Pagination
                page={page}
                pageSize={PAGE_SIZE}
                total={data.page.total}
                onPage={setPage}
              />
            </div>
          )}
        </QueryState>
      </CardBody>
    </Card>
  );
}
