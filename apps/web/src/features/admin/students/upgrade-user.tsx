"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { UserRoundPlus } from "lucide-react";
import Link from "next/link";
import { useCallback, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/card";
import { Pagination } from "@/components/ui/pagination";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState, Skeleton } from "@/components/ui/state";
import { DataTable, type Column } from "@/components/ui/table";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { discountLabel } from "@/lib/referral";
import { formatDate } from "@/lib/utils";

import { errorMessage, formatInr, otherErrors, todayInIndia } from "../format";
import { adminKeys, useAdminCourses, type Schemas } from "../queries";
import { SearchBox } from "../search-box";

import { EnrolmentRows } from "./enrolment-rows";
import { apiRowErrors, newEnrolments, validateRows, type EnrolmentRow } from "./enrolments";

type GeneralUser = Schemas["GeneralUser"];
type EnrollmentIn = Schemas["EnrollmentIn"];

const PAGE_SIZE = 10;

const COLUMNS: Column<GeneralUser>[] = [
  {
    id: "name",
    header: "Name",
    primary: true,
    cell: (u) => (
      <span className="flex flex-wrap items-center gap-2">
        {u.full_name || "No name given"}
        {u.status === "blocked" ? <Badge tone="danger">Blocked</Badge> : null}
      </span>
    ),
  },
  { id: "email", header: "Email", cell: (u) => <span className="break-words">{u.email}</span> },
  { id: "phone", header: "Phone", cell: (u) => u.phone ?? "—" },
  { id: "joined", header: "Signed up", cell: (u) => formatDate(u.created_at) },
  {
    id: "referral",
    header: "Referral code",
    cell: (u) =>
      u.referral ? (
        <span className="font-mono">
          {u.referral.code}{" "}
          <span className="text-muted font-sans">
            ({discountLabel(u.referral.discount_type, u.referral.discount_value)})
          </span>
        </span>
      ) : (
        "—"
      ),
  },
];

/** Step 1: find the free account. */
function UserPicker({ onChoose }: { onChoose: (user: GeneralUser) => void }) {
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const users = useQuery({
    queryKey: [...adminKeys.users, q, page],
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/admin/users", {
          params: {
            query: { q: q || undefined, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE },
          },
        }),
      ),
    placeholderData: keepPreviousData,
  });
  const search = useCallback((text: string) => {
    setQ(text);
    setPage(1);
  }, []);

  return (
    <Card>
      <CardHeader>
        <CardTitle>1. Choose the account</CardTitle>
      </CardHeader>
      <CardBody className="flex flex-col gap-4">
        <p className="text-muted text-sm">
          These people signed up on their own and are not enrolled in any course yet.
        </p>
        <SearchBox
          id="user-search"
          label="Search free accounts by name, email or phone"
          placeholder="Name, email or phone"
          value={q}
          onSearch={search}
        />
        <QueryState
          query={users}
          what="list of accounts"
          isEmpty={(data) => data.items.length === 0}
          empty={
            <EmptyState
              icon={<UserRoundPlus aria-hidden="true" />}
              title={q ? "No free account matches" : "No free accounts"}
              description={
                q
                  ? "Check the spelling. If the person is already a student, find them under Students."
                  : "Nobody has signed up without a course. Add a new student instead."
              }
              className="py-6"
            />
          }
        >
          {(data) => (
            <div className="flex flex-col gap-3">
              <DataTable
                caption="Free accounts"
                columns={COLUMNS}
                rows={data.items}
                rowKey={(u) => u.id}
                actions={(u) => (
                  <Button size="sm" variant="secondary" onClick={() => onChoose(u)}>
                    Choose
                    <span className="sr-only"> {u.full_name || u.email}</span>
                  </Button>
                )}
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

/** Step 2: give the chosen account its courses. */
function EnrolForm({ user, onBack }: { user: GeneralUser; onBack: () => void }) {
  const client = useQueryClient();
  const courses = useAdminCourses();
  const [rows, setRows] = useState<EnrolmentRow[]>([]);
  const [showProblems, setShowProblems] = useState(false);
  const [sent, setSent] = useState<EnrollmentIn[]>([]);

  const enrol = useMutation({
    mutationFn: (enrollments: EnrollmentIn[]) =>
      unwrap(
        api.POST("/api/v1/admin/users/{user_id}/enrollments", {
          params: { path: { user_id: user.id } },
          body: { enrollments },
        }),
      ),
    onSuccess: (student) => {
      client.setQueryData(adminKeys.student(student.id), student);
      for (const queryKey of [adminKeys.users, adminKeys.students, adminKeys.overview]) {
        void client.invalidateQueries({ queryKey });
      }
    },
  });

  if (enrol.isSuccess) {
    return (
      <Card>
        <CardBody className="flex flex-col gap-4">
          <Alert tone="success" title={`${enrol.data.full_name} is now a student`}>
            They keep the password they already use. Their courses open the next time they load a
            page.
            {enrol.data.referral?.applied
              ? ` Referral code ${enrol.data.referral.code}: ${formatInr(enrol.data.referral.discount_amount)} was taken off the ${enrol.data.referral.course_title ?? "course"} fee.`
              : ""}
          </Alert>
          <div className="flex flex-wrap gap-2">
            <Button asChild>
              <Link href={`/admin/students/${enrol.data.id}`}>Open student</Link>
            </Button>
            <Button variant="secondary" onClick={onBack}>
              Upgrade another account
            </Button>
          </div>
        </CardBody>
      </Card>
    );
  }

  const problems = validateRows(rows, todayInIndia());
  const apiProblems =
    enrol.error instanceof ApiError ? apiRowErrors(enrol.error.details, sent) : {};
  const shown = showProblems ? { ...apiProblems, ...problems } : apiProblems;
  const rest = otherErrors(enrol.error, []).filter((text) => !text.startsWith("enrollments."));

  function submit() {
    setShowProblems(true);
    if (rows.length === 0 || Object.keys(problems).length > 0 || enrol.isPending) return;
    const body = newEnrolments(rows);
    setSent(body);
    enrol.mutate(body);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>2. Choose the courses</CardTitle>
        <Button variant="secondary" size="sm" onClick={onBack} disabled={enrol.isPending}>
          Choose someone else
        </Button>
      </CardHeader>
      <CardBody className="flex flex-col gap-4">
        <p>
          <span className="font-semibold">{user.full_name || "No name given"}</span>{" "}
          <span className="text-muted break-all">
            {user.email}
            {user.phone ? ` · ${user.phone}` : ""}
          </span>
        </p>
        {user.status === "blocked" ? (
          <Alert tone="warning" live={false}>
            This account is blocked. It can be enrolled, but the person cannot sign in until you
            unblock them on the student page.
          </Alert>
        ) : null}
        {user.referral && !user.referral.applied ? (
          <Alert tone="info" live={false} title={`Referral code ${user.referral.code}`}>
            This person signed up with a code for{" "}
            {discountLabel(user.referral.discount_type, user.referral.discount_value)}. Enter the
            full course fee: when you save, the discount is taken off the largest fee, once.
          </Alert>
        ) : null}
        {courses.isPending ? (
          <Skeleton className="h-24 w-full" />
        ) : courses.isError ? (
          <Alert tone="danger">
            The list of courses could not be loaded.{" "}
            <Button variant="link" className="h-auto p-0" onClick={() => void courses.refetch()}>
              Try again
            </Button>
          </Alert>
        ) : (
          <EnrolmentRows
            rows={rows}
            onChange={(next) => {
              setRows(next);
              enrol.reset();
            }}
            courses={courses.data}
            errors={shown}
          />
        )}
        {showProblems && rows.length === 0 ? (
          <Alert tone="danger">Add at least one course.</Alert>
        ) : null}
        {showProblems && Object.keys(problems).length > 0 ? (
          <Alert tone="danger">Fix the fields marked above, then save.</Alert>
        ) : null}
        {enrol.isError ? (
          <Alert tone="danger" title="Nothing was saved">
            {errorMessage(enrol.error)}
            {rest.length > 0 ? (
              <ul className="mt-1 list-disc pl-5">
                {rest.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            ) : null}
          </Alert>
        ) : null}
        <div>
          <Button loading={enrol.isPending} onClick={submit}>
            Make {user.full_name || "this person"} a student
          </Button>
        </div>
      </CardBody>
    </Card>
  );
}

/** Turns a free account into a student by enrolling it in one or more courses. */
export function UpgradeUser() {
  const [user, setUser] = useState<GeneralUser | null>(null);
  return user ? (
    <EnrolForm key={user.id} user={user} onBack={() => setUser(null)} />
  ) : (
    <UserPicker onChoose={setUser} />
  );
}
