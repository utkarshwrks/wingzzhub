"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { QueryState } from "@/components/ui/query-state";
import { Skeleton } from "@/components/ui/state";
import { api, unwrap } from "@/lib/api/client";
import { formatDate } from "@/lib/utils";

import { StudentPayments } from "../fees/student-payments";
import { formatDateTime } from "../format";
import { adminKeys, type Schemas } from "../queries";
import { StudentActions } from "../student-actions";

import { DevicesCard } from "./devices-card";
import { EnrolmentsEditor } from "./enrolments-editor";
import { ProfileForm } from "./profile-form";

type StudentDetail = Schemas["StudentDetail"];

const BACK = { href: "/admin/students", label: "All students" };

/** Changes only when something the courses editor edits has changed on the server. */
function enrolmentsVersion(student: StudentDetail): string {
  return student.enrollments
    .map((e) => [e.course_id, e.fee_amount, e.access_until, e.next_due_on, e.status].join(":"))
    .join("|");
}

/** One student: details, courses, fees and payments, sign-in, devices. */
export function StudentScreen({ id }: { id: string }) {
  const client = useQueryClient();
  const student = useQuery({
    queryKey: adminKeys.student(id),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/admin/students/{student_id}", { params: { path: { student_id: id } } }),
      ),
  });

  const saved = (next: StudentDetail) => {
    client.setQueryData(adminKeys.student(id), next);
    for (const queryKey of [adminKeys.students, adminKeys.fees, adminKeys.overview]) {
      void client.invalidateQueries({ queryKey });
    }
  };

  return (
    <QueryState
      query={student}
      what="student"
      loading={
        <div role="status" aria-label="Loading student" className="flex flex-col gap-5">
          <PageHeader title="Student" back={BACK} />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-56 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      }
    >
      {(data) => (
        <div className="flex flex-col gap-5">
          <PageHeader
            title={data.full_name}
            back={BACK}
            description={`${data.email}${data.phone ? ` · ${data.phone}` : ""}`}
          />
          <div className="-mt-2 flex flex-wrap items-center gap-2 text-sm">
            {data.status === "blocked" ? (
              <Badge tone="danger">Blocked</Badge>
            ) : (
              <Badge tone="success">Active</Badge>
            )}
            {data.must_change_password ? <Badge tone="info">Not signed in yet</Badge> : null}
            <span className="text-muted">
              Joined {formatDate(data.created_at)} · Last signed in{" "}
              {data.last_sign_in_at ? formatDateTime(data.last_sign_in_at) : "never"}
            </span>
          </div>

          <ProfileForm student={data} onSaved={saved} />
          <EnrolmentsEditor key={enrolmentsVersion(data)} student={data} onSaved={saved} />
          <StudentPayments student={data} />
          <StudentActions
            id={data.id}
            name={data.full_name}
            email={data.email}
            blocked={data.status === "blocked"}
            onChanged={saved}
          />
          <DevicesCard studentId={data.id} name={data.full_name} />
          <Card>
            <CardHeader>
              <CardTitle>Resume and LinkedIn reviews</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-muted text-sm">
                Everything this student has sent for review, with the feedback given.
              </p>
              <Button asChild variant="secondary">
                <Link href={`/admin/reviews?student=${data.id}`}>
                  <FileText aria-hidden="true" />
                  See submissions
                </Link>
              </Button>
            </CardBody>
          </Card>
        </div>
      )}
    </QueryState>
  );
}
