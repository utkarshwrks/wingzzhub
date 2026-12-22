import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/table";

import { formatInr, plural } from "../format";
import type { Schemas } from "../queries";

type CourseFee = Schemas["CourseFee"];

const COURSE_COLUMNS: Column<CourseFee>[] = [
  { id: "course", header: "Course", primary: true, cell: (c) => c.course_title },
  { id: "count", header: "Enrolments", align: "right", cell: (c) => c.enrollments },
  { id: "fee", header: "Fee", align: "right", cell: (c) => formatInr(c.fee_total) },
  { id: "paid", header: "Collected", align: "right", cell: (c) => formatInr(c.paid_total) },
  {
    id: "due",
    header: "Due",
    align: "right",
    cell: (c) => <span className="font-semibold">{formatInr(c.due_total)}</span>,
  },
];

/** Fees, payments and dues for each course. Also shown on the dashboard. */
export function CourseFeeTable({ rows }: { rows: CourseFee[] }) {
  return (
    <DataTable
      caption="Fees by course"
      columns={COURSE_COLUMNS}
      rows={rows}
      rowKey={(c) => c.course_id}
      actions={(c) => (
        <Button asChild size="sm" variant="secondary">
          <Link href={`/admin/fees?state=due&course=${c.course_id}`}>
            Who owes<span className="sr-only"> for {c.course_title}</span>
          </Link>
        </Button>
      )}
    />
  );
}

export function DaysLeft({ days }: { days: number }) {
  if (days <= 0) return <Badge tone="danger">Ends today</Badge>;
  return <Badge tone={days <= 3 ? "danger" : "warning"}>{plural(days, "day")} left</Badge>;
}
