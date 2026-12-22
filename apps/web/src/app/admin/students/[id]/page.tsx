import { ArrowLeft } from "lucide-react";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadProblem } from "@/components/ui/state";
import { StudentActions } from "@/features/admin/student-actions";
import { ApiError } from "@/lib/api/errors";
import { call, serverApi } from "@/lib/api/server";
import { formatDate, formatRupees } from "@/lib/utils";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function StudentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const back = (
    <Button asChild variant="secondary">
      <Link href="/admin/students">
        <ArrowLeft aria-hidden="true" />
        All students
      </Link>
    </Button>
  );
  if (!UUID.test(id)) return <LoadProblem kind="not_found" what="student" action={back} />;

  const api = await serverApi();
  let student;
  try {
    student = await call(() =>
      api.GET("/api/v1/admin/students/{student_id}", { params: { path: { student_id: id } } }),
    );
  } catch (error) {
    if (error instanceof ApiError && error.kind === "not_found") {
      return <LoadProblem kind="not_found" what="student" action={back} />;
    }
    throw error; // failed to load: the error screen offers a retry
  }

  return (
    <div className="flex flex-col gap-5">
      <Link
        href="/admin/students"
        className="text-muted hover:text-text inline-flex min-h-11 items-center gap-1.5 self-start text-sm font-semibold"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        All students
      </Link>
      <header>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-bold sm:text-3xl">{student.full_name}</h1>
          {student.status === "blocked" ? (
            <Badge tone="danger">Blocked</Badge>
          ) : (
            <Badge tone="success">Active</Badge>
          )}
          {student.must_change_password ? <Badge tone="info">Not logged in yet</Badge> : null}
        </div>
        <p className="text-muted mt-1">
          {student.email}
          {student.phone ? ` · ${student.phone}` : ""} · Joined {formatDate(student.created_at)}
        </p>
      </header>

      <Card>
        <CardHeader>
          <CardTitle>Fees</CardTitle>
        </CardHeader>
        <CardBody>
          <dl className="grid grid-cols-3 gap-3">
            <div>
              <dt className="text-muted text-sm">Total</dt>
              <dd className="text-lg font-bold tabular-nums">{formatRupees(student.total_fee)}</dd>
            </div>
            <div>
              <dt className="text-muted text-sm">Paid</dt>
              <dd className="text-success text-lg font-bold tabular-nums">
                {formatRupees(student.total_paid)}
              </dd>
            </div>
            <div>
              <dt className="text-muted text-sm">Due</dt>
              <dd className="text-lg font-bold tabular-nums">{formatRupees(student.total_due)}</dd>
            </div>
          </dl>
        </CardBody>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Courses</CardTitle>
        </CardHeader>
        <ul className="divide-border mt-2 divide-y">
          {student.enrollments.map((e) => (
            <li key={e.id} className="flex items-center gap-3 px-4 py-3 sm:px-5">
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{e.course_title}</span>
                <span className="text-muted block text-sm">
                  {e.access_until ? `Access until ${formatDate(e.access_until)}` : "No end date"}
                </span>
              </span>
              <span className="text-right text-sm">
                <span className="block font-semibold tabular-nums">
                  {formatRupees(e.paid_amount)}
                </span>
                <span className="text-muted block tabular-nums">
                  of {formatRupees(e.fee_amount)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      </Card>

      <StudentActions
        id={student.id}
        name={student.full_name}
        blocked={student.status === "blocked"}
      />
    </div>
  );
}
