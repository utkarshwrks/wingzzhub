import { ReceiptText } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody } from "@/components/ui/card";
import { Pagination } from "@/components/ui/pagination";
import { EmptyState } from "@/components/ui/state";
import { DataTable, type Column } from "@/components/ui/table";
import type { components } from "@/lib/api/schema";
import { discountLabel } from "@/lib/referral";
import { formatDate } from "@/lib/utils";

import { FEE_STATE, formatInr, PAYMENT_MODE } from "./money";

type MyFees = components["schemas"]["MyFees"];
type MyCourseFee = components["schemas"]["MyCourseFee"];
type MyPayment = components["schemas"]["MyPayment"];
type PageMeta = components["schemas"]["PageMeta"];

const courseColumns: Column<MyCourseFee>[] = [
  { id: "course", header: "Course", primary: true, cell: (c) => c.course_title },
  { id: "fee", header: "Fee", align: "right", cell: (c) => formatInr(c.fee_amount) },
  { id: "paid", header: "Paid", align: "right", cell: (c) => formatInr(c.paid_amount) },
  { id: "due", header: "Due", align: "right", cell: (c) => formatInr(c.due_amount) },
  {
    id: "next",
    header: "Next due date",
    cell: (c) => (c.next_due_on ? formatDate(c.next_due_on) : "—"),
  },
  {
    id: "state",
    header: "Status",
    cell: (c) => <Badge tone={FEE_STATE[c.state].tone}>{FEE_STATE[c.state].label}</Badge>,
  },
];

const paymentColumns: Column<MyPayment>[] = [
  { id: "date", header: "Paid on", primary: true, cell: (p) => formatDate(p.paid_on) },
  { id: "amount", header: "Amount", align: "right", cell: (p) => formatInr(p.amount) },
  { id: "course", header: "For", cell: (p) => p.course_title ?? "General" },
  { id: "mode", header: "Paid by", cell: (p) => PAYMENT_MODE[p.mode] },
  { id: "reference", header: "Reference", cell: (p) => p.reference ?? "—" },
];

function Figure({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div>
      <dt className="text-muted text-sm">{label}</dt>
      <dd className={`tabular-nums ${strong ? "text-2xl font-bold" : "text-lg font-semibold"}`}>
        {value}
      </dd>
    </div>
  );
}

/**
 * The student's fees. Every figure and status label is the API's; this only
 * lays them out.
 */
export function FeesView({
  fees,
  payments,
  paymentsPage,
  page,
  pageSize,
}: {
  fees: MyFees;
  payments: MyPayment[];
  paymentsPage: PageMeta;
  page: number;
  pageSize: number;
}) {
  const state = FEE_STATE[fees.state];
  return (
    <div className="flex flex-col gap-8">
      <Card>
        <CardBody className="flex flex-col gap-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">Summary</h2>
            <Badge tone={state.tone}>{state.label}</Badge>
          </div>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
            <Figure label="Amount due" value={formatInr(fees.total_due)} strong />
            <Figure label="Total fee" value={formatInr(fees.total_fee)} />
            <Figure label="Paid so far" value={formatInr(fees.total_paid)} />
            <Figure
              label="Next due date"
              value={fees.next_due_on ? formatDate(fees.next_due_on) : "—"}
            />
          </dl>
        </CardBody>
      </Card>

      {fees.referral ? (
        <Alert tone="success" live={false} title={`Referral code ${fees.referral.code}`}>
          {fees.referral.applied
            ? `${formatInr(fees.referral.discount_amount)} was taken off your ${fees.referral.course_title ?? "course"} fee. The fee shown below already includes this discount.`
            : `${discountLabel(fees.referral.discount_type, fees.referral.discount_value)} your first course fee. It is taken off when WINGZ Academy sets the fee.`}
        </Alert>
      ) : null}

      <Alert tone="info" live={false} title="How to pay">
        Fees are not paid on this site. Pay WINGZ Academy by UPI, bank transfer or cash and share
        the receipt; your payment appears here once the academy records it.
      </Alert>

      <section aria-labelledby="fees-courses" className="flex flex-col gap-3">
        <h2 id="fees-courses" className="text-lg font-semibold">
          By course
        </h2>
        {fees.courses.length === 0 ? (
          <p className="text-muted">You are not enrolled in a course yet, so no fee is set.</p>
        ) : (
          <DataTable
            caption="Fees by course"
            columns={courseColumns}
            rows={fees.courses}
            rowKey={(c) => c.enrollment_id}
          />
        )}
      </section>

      <section aria-labelledby="fees-payments" className="flex flex-col gap-3">
        <h2 id="fees-payments" className="text-lg font-semibold">
          Payment history
        </h2>
        {paymentsPage.total === 0 ? (
          <EmptyState
            icon={<ReceiptText aria-hidden="true" />}
            title="No payments recorded yet"
            description="Payments appear here after WINGZ Academy records them."
          />
        ) : (
          <>
            <DataTable
              caption="Payment history"
              columns={paymentColumns}
              rows={payments}
              rowKey={(p) => p.id}
            />
            <Pagination
              page={page}
              pageSize={pageSize}
              total={paymentsPage.total}
              href={(target) => (target === 1 ? "/fees" : `/fees?page=${target}`)}
            />
          </>
        )}
      </section>
    </div>
  );
}
