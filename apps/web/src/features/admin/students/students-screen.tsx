"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { UserPlus, Users } from "lucide-react";
import Link from "next/link";
import { useCallback, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { DataTable, type Column } from "@/components/ui/table";
import { api, unwrap } from "@/lib/api/client";
import { formatDate } from "@/lib/utils";

import { FilterSelect } from "../filter-select";
import { formatDateTime, formatInr, isPositiveAmount, plural } from "../format";
import { adminKeys, useAdminCourses, type Schemas } from "../queries";
import { SearchBox } from "../search-box";
import { useUrlFilters } from "../url-state";

import {
  EXPIRING_CHOICES,
  STUDENT_PAGE_SIZE,
  hasStudentFilters,
  parseStudentFilters,
  serializeStudentFilters,
  studentListQuery,
  type StudentFilters,
} from "./filters";

type Student = Schemas["StudentSummary"];

const COLUMNS: Column<Student>[] = [
  {
    id: "name",
    header: "Student",
    primary: true,
    cell: (s) => (
      <span className="flex flex-wrap items-center gap-2">
        <Link href={`/admin/students/${s.id}`} className="underline-offset-4 hover:underline">
          {s.full_name}
        </Link>
        {s.status === "blocked" ? <Badge tone="danger">Blocked</Badge> : null}
        {s.must_change_password ? <Badge tone="info">Not signed in yet</Badge> : null}
      </span>
    ),
  },
  {
    id: "contact",
    header: "Contact",
    cell: (s) => (
      <span className="break-words">
        {s.email}
        {s.phone ? <span className="text-muted block">{s.phone}</span> : null}
      </span>
    ),
  },
  { id: "fee", header: "Fee", align: "right", cell: (s) => formatInr(s.total_fee) },
  { id: "paid", header: "Paid", align: "right", cell: (s) => formatInr(s.total_paid) },
  {
    id: "due",
    header: "Due",
    align: "right",
    cell: (s) =>
      isPositiveAmount(s.total_due) ? (
        <span className="font-semibold">{formatInr(s.total_due)}</span>
      ) : (
        <span className="text-muted">Nothing due</span>
      ),
  },
  {
    id: "seen",
    header: "Last signed in",
    cell: (s) => (s.last_sign_in_at ? formatDateTime(s.last_sign_in_at) : "Never"),
  },
  { id: "joined", header: "Joined", desktopOnly: true, cell: (s) => formatDate(s.created_at) },
];

export function StudentsScreen() {
  const [filters, setFilters] = useUrlFilters(parseStudentFilters, serializeStudentFilters);
  const courses = useAdminCourses();

  // The search text is a name, phone or email: it stays here, never in the address bar.
  const [q, setQ] = useState("");

  const students = useQuery({
    queryKey: [...adminKeys.students, filters, q],
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/admin/students", { params: { query: studentListQuery(filters, q) } }),
      ),
    placeholderData: keepPreviousData,
  });

  const search = useCallback(
    (text: string) => {
      setQ(text);
      setFilters({ page: 1 }, { replace: true });
    },
    [setFilters],
  );
  const choose = (patch: Partial<StudentFilters>) => setFilters({ ...patch, page: 1 });
  const filtered = hasStudentFilters(filters, q);
  const total = students.data?.page.total;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Students"
        description={
          total === undefined
            ? "Everyone enrolled in a course."
            : `${plural(total, "student")}${filtered ? " match these filters" : ""}`
        }
        actions={
          <Button asChild>
            <Link href="/admin/students/new">
              <UserPlus aria-hidden="true" />
              Add student
            </Link>
          </Button>
        }
      />

      <section aria-label="Filters" className="flex flex-col gap-3">
        <SearchBox
          id="student-search"
          label="Search students by name, email or phone"
          placeholder="Name, email or phone"
          value={q}
          onSearch={search}
        />
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <FilterSelect
            id="f-status"
            label="Account"
            value={filters.status ?? ""}
            onChange={(v) => choose({ status: (v || null) as StudentFilters["status"] })}
          >
            <option value="">Any</option>
            <option value="active">Active</option>
            <option value="blocked">Blocked</option>
          </FilterSelect>
          <FilterSelect
            id="f-course"
            label="Course"
            value={filters.course ?? ""}
            onChange={(v) => choose({ course: v || null })}
          >
            <option value="">Any course</option>
            {(courses.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
                {c.draft ? " (draft)" : ""}
              </option>
            ))}
          </FilterSelect>
          <FilterSelect
            id="f-fee"
            label="Fees"
            value={filters.fee ?? ""}
            onChange={(v) => choose({ fee: (v || null) as StudentFilters["fee"] })}
          >
            <option value="">Any</option>
            <option value="due">Has dues</option>
            <option value="cleared">Fully paid</option>
            <option value="no_fee">No fee set</option>
          </FilterSelect>
          <FilterSelect
            id="f-signed"
            label="Sign-in"
            value={filters.signedIn ?? ""}
            onChange={(v) => choose({ signedIn: (v || null) as StudentFilters["signedIn"] })}
          >
            <option value="">Any</option>
            <option value="no">Not signed in yet</option>
            <option value="yes">Has signed in</option>
          </FilterSelect>
          <FilterSelect
            id="f-expiring"
            label="Access ends"
            value={filters.expiring === null ? "" : String(filters.expiring)}
            onChange={(v) => choose({ expiring: v === "" ? null : Number(v) })}
          >
            <option value="">Any time</option>
            {filters.expiring !== null &&
            !(EXPIRING_CHOICES as readonly number[]).includes(filters.expiring) ? (
              <option value={filters.expiring}>Within {plural(filters.expiring, "day")}</option>
            ) : null}
            {EXPIRING_CHOICES.map((days) => (
              <option key={days} value={days}>
                Within {days} days
              </option>
            ))}
          </FilterSelect>
          <FilterSelect
            id="f-sort"
            label="Sort by"
            value={filters.sort}
            onChange={(v) => choose({ sort: v as StudentFilters["sort"] })}
          >
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="name">Name</option>
            <option value="due">Highest due</option>
          </FilterSelect>
        </div>
        {filtered ? (
          <Button
            variant="link"
            className="h-auto self-start px-0 py-1"
            onClick={() => {
              setQ("");
              setFilters({
                status: null,
                course: null,
                fee: null,
                signedIn: null,
                expiring: null,
                page: 1,
              });
            }}
          >
            Clear filters
          </Button>
        ) : null}
      </section>

      <QueryState
        query={students}
        what="list of students"
        isEmpty={(data) => data.items.length === 0}
        empty={
          <EmptyState
            icon={<Users aria-hidden="true" />}
            title={filtered ? "No students match" : "No students yet"}
            description={
              filtered
                ? "Try a different search or clear the filters."
                : "Add your first student. They get a temporary password and choose their own when they first sign in."
            }
            action={
              filtered ? undefined : (
                <Button asChild>
                  <Link href="/admin/students/new">Add student</Link>
                </Button>
              )
            }
          />
        }
      >
        {(data) => (
          <div
            className="flex flex-col gap-4"
            aria-busy={students.isPlaceholderData || undefined}
            style={students.isPlaceholderData ? { opacity: 0.6 } : undefined}
          >
            <DataTable
              caption="Students"
              columns={COLUMNS}
              rows={data.items}
              rowKey={(s) => s.id}
            />
            <Pagination
              page={filters.page}
              pageSize={STUDENT_PAGE_SIZE}
              total={data.page.total}
              onPage={(page) => setFilters({ page })}
            />
          </div>
        )}
      </QueryState>
    </div>
  );
}
