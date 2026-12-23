"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CalendarClock, Download, IndianRupee, Receipt } from "lucide-react";
import Link from "next/link";
import { useCallback, useState, type MouseEvent } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox, Input } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { DataTable, type Column } from "@/components/ui/table";
import { LinkTabs } from "@/components/ui/tabs";
import { api, unwrap } from "@/lib/api/client";
import { formatDate } from "@/lib/utils";

import { FilterSelect } from "../filter-select";
import { formatInr, plural, todayInIndia } from "../format";
import { adminKeys, useAdminCourses, type Schemas } from "../queries";
import { SearchBox } from "../search-box";
import { useUrlFilters } from "../url-state";

import { CourseFeeTable, DaysLeft } from "./course-fee-table";
import {
  EXPIRING_DAYS,
  FEES_EXPORT_PATH,
  FEES_PAGE_SIZE,
  MODE_LABEL,
  RECORDABLE_MODES,
  PAYMENTS_EXPORT_PATH,
  feeTableQuery,
  feesExportHref,
  parseFeeFilters,
  paymentsExportHref,
  paymentsQuery,
  serializeFeeFilters,
  type FeeFilters,
} from "./filters";
import { RecordPaymentButton } from "./payment-form";
import { PaymentsTable } from "./payments-table";

type FeeRow = Schemas["FeeRow"];
type Expiring = Schemas["ExpiringAccess"];

type SetFilters = (patch: Partial<FeeFilters>, options?: { replace?: boolean }) => void;

const TABS = [
  { href: "/admin/fees", label: "Students", view: "students" },
  { href: "/admin/fees?view=payments", label: "Payments", view: "payments" },
  { href: "/admin/fees?view=courses", label: "By course", view: "courses" },
  { href: "/admin/fees?view=expiring", label: "Access ending", view: "expiring" },
] as const;

const STATE: Record<
  FeeRow["state"],
  { label: string; tone: "neutral" | "danger" | "warning" | "success" }
> = {
  no_fee: { label: "No fee set", tone: "neutral" },
  not_paid: { label: "Not paid", tone: "danger" },
  partly_paid: { label: "Partly paid", tone: "warning" },
  cleared: { label: "Cleared", tone: "success" },
};

const studentLink = (id: string, name: string) => (
  <Link href={`/admin/students/${id}`} className="underline-offset-4 hover:underline">
    {name}
  </Link>
);

/**
 * A plain same-origin link: the browser downloads the file the API builds.
 *
 * The rendered link carries no filters. The real address, which can include
 * the search text (a name, phone or email), is built at the moment of the
 * click and taken off again straight after, so it is never in the page, in a
 * bookmark or in "copy link address".
 */
export function ExportLink({
  path,
  build,
  label,
}: {
  /** The export address without any filters. */
  path: string;
  /** The address with the filters on screen, worked out when clicked. */
  build: () => string;
  label: string;
}) {
  const arm = (event: MouseEvent<HTMLAnchorElement>) => {
    const link = event.currentTarget;
    link.setAttribute("href", build());
    window.setTimeout(() => link.setAttribute("href", path), 0);
  };
  return (
    <Button asChild variant="secondary">
      <a href={path} download onClick={arm} onAuxClick={arm}>
        <Download aria-hidden="true" />
        {label}
      </a>
    </Button>
  );
}

function CourseFilter({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (course: string | null) => void;
}) {
  const courses = useAdminCourses();
  return (
    <FilterSelect
      id="fee-course"
      label="Course"
      value={value ?? ""}
      onChange={(v) => onChange(v || null)}
    >
      <option value="">Any course</option>
      {(courses.data ?? []).map((c) => (
        <option key={c.id} value={c.id}>
          {c.title}
          {c.draft ? " (draft)" : ""}
        </option>
      ))}
    </FilterSelect>
  );
}

const FEE_COLUMNS: Column<FeeRow>[] = [
  {
    id: "student",
    header: "Student",
    primary: true,
    cell: (r) => (
      <span className="flex flex-wrap items-center gap-2">
        {studentLink(r.student_id, r.full_name)}
        {r.account_status === "blocked" ? <Badge tone="danger">Blocked</Badge> : null}
      </span>
    ),
  },
  {
    id: "contact",
    header: "Contact",
    desktopOnly: true,
    cell: (r) => (
      <span className="break-words">
        {r.email}
        {r.phone ? <span className="text-muted block">{r.phone}</span> : null}
      </span>
    ),
  },
  { id: "courses", header: "Courses", cell: (r) => r.courses.join(", ") || "—" },
  { id: "fee", header: "Fee", align: "right", cell: (r) => formatInr(r.total_fee) },
  { id: "paid", header: "Paid", align: "right", cell: (r) => formatInr(r.total_paid) },
  {
    id: "due",
    header: "Due",
    align: "right",
    cell: (r) => <span className="font-semibold">{formatInr(r.total_due)}</span>,
  },
  {
    id: "state",
    header: "Status",
    // The next due date sits under the status, so the row's action fits beside it.
    cell: (r) => (
      <span className="flex flex-col items-start gap-1">
        <Badge tone={STATE[r.state].tone}>{STATE[r.state].label}</Badge>
        {r.next_due_on ? (
          <span className="text-muted text-xs whitespace-nowrap">
            Next due {formatDate(r.next_due_on)}
          </span>
        ) : null}
      </span>
    ),
  },
];

function StudentsFees({
  filters,
  setFilters,
  q,
  setQ,
}: {
  filters: FeeFilters;
  setFilters: SetFilters;
  /** Search text: kept in the screen's state, never in the address bar. */
  q: string;
  setQ: (text: string) => void;
}) {
  const fees = useQuery({
    queryKey: [...adminKeys.fees, "table", feeTableQuery(filters, q), filters.page],
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/admin/fees", {
          params: {
            query: {
              ...feeTableQuery(filters, q),
              limit: FEES_PAGE_SIZE,
              offset: (filters.page - 1) * FEES_PAGE_SIZE,
            },
          },
        }),
      ),
    placeholderData: keepPreviousData,
  });
  const search = useCallback(
    (text: string) => {
      setQ(text);
      setFilters({ page: 1 }, { replace: true });
    },
    [setFilters, setQ],
  );
  const filtered = Boolean(q || filters.state || filters.course);

  return (
    <div className="flex flex-col gap-4">
      <section
        aria-label="Filters"
        className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_12rem_14rem] md:items-end"
      >
        <SearchBox
          id="fee-search"
          label="Search by name, email or phone"
          placeholder="Name, email or phone"
          value={q}
          onSearch={search}
        />
        <FilterSelect
          id="fee-state"
          label="Fees"
          value={filters.state ?? ""}
          onChange={(v) => setFilters({ state: (v || null) as FeeFilters["state"], page: 1 })}
        >
          <option value="">Any</option>
          <option value="due">Has dues</option>
          <option value="cleared">Cleared</option>
          <option value="no_fee">No fee set</option>
        </FilterSelect>
        <CourseFilter
          value={filters.course}
          onChange={(course) => setFilters({ course, page: 1 })}
        />
      </section>

      <QueryState
        query={fees}
        what="fees table"
        isEmpty={(data) => data.items.length === 0}
        empty={
          <EmptyState
            icon={<IndianRupee aria-hidden="true" />}
            title={filtered ? "No students match" : "No students yet"}
            description={
              filtered
                ? "Try a different search or filter."
                : "Fees appear here once a student is added."
            }
          />
        }
      >
        {(data) => (
          <div className="flex flex-col gap-4" aria-busy={fees.isPlaceholderData || undefined}>
            <section aria-label="Totals" className="border-border bg-surface rounded-lg border p-4">
              <dl className="grid grid-cols-3 gap-3">
                <div>
                  <dt className="text-muted text-sm">Total fee</dt>
                  <dd className="font-bold tabular-nums sm:text-xl">
                    {formatInr(data.totals.total_fee)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted text-sm">Collected</dt>
                  <dd className="text-success font-bold tabular-nums sm:text-xl">
                    {formatInr(data.totals.total_paid)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted text-sm">Due</dt>
                  <dd className="font-bold tabular-nums sm:text-xl">
                    {formatInr(data.totals.total_due)}
                  </dd>
                </div>
              </dl>
              <p className="text-muted mt-2 text-sm">
                For all {plural(data.page.total, "student")}
                {filtered ? " matching these filters" : ""}, not only this page.
              </p>
            </section>
            <DataTable
              caption="Fees by student"
              columns={FEE_COLUMNS}
              rows={data.items}
              rowKey={(r) => r.student_id}
              actions={(r) => (
                <RecordPaymentButton
                  size="sm"
                  variant="secondary"
                  studentId={r.student_id}
                  studentName={r.full_name}
                />
              )}
            />
            <Pagination
              page={filters.page}
              pageSize={FEES_PAGE_SIZE}
              total={data.page.total}
              onPage={(page) => setFilters({ page })}
            />
          </div>
        )}
      </QueryState>
    </div>
  );
}

function Payments({ filters, setFilters }: { filters: FeeFilters; setFilters: SetFilters }) {
  const today = todayInIndia();
  const payments = useQuery({
    queryKey: [...adminKeys.payments, paymentsQuery(filters), filters.page],
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/admin/payments", {
          params: {
            query: {
              ...paymentsQuery(filters),
              limit: FEES_PAGE_SIZE,
              offset: (filters.page - 1) * FEES_PAGE_SIZE,
            },
          },
        }),
      ),
    placeholderData: keepPreviousData,
  });
  const filtered = Boolean(
    filters.student || filters.course || filters.mode || filters.from || filters.to,
  );

  return (
    <div className="flex flex-col gap-4">
      <section aria-label="Filters" className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <FilterSelect
            id="pay-mode-filter"
            label="Paid by"
            value={filters.mode ?? ""}
            onChange={(v) => setFilters({ mode: (v || null) as FeeFilters["mode"], page: 1 })}
          >
            <option value="">Any</option>
            {RECORDABLE_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {MODE_LABEL[mode]}
              </option>
            ))}
          </FilterSelect>
          <CourseFilter
            value={filters.course}
            onChange={(course) => setFilters({ course, page: 1 })}
          />
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor="pay-from" className="text-muted text-xs font-medium">
              Paid from
            </label>
            <Input
              id="pay-from"
              type="date"
              max={filters.to || today}
              value={filters.from}
              onChange={(e) => setFilters({ from: e.target.value, page: 1 }, { replace: true })}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor="pay-to" className="text-muted text-xs font-medium">
              Paid up to
            </label>
            <Input
              id="pay-to"
              type="date"
              min={filters.from || undefined}
              max={today}
              value={filters.to}
              onChange={(e) => setFilters({ to: e.target.value, page: 1 }, { replace: true })}
            />
          </div>
        </div>
        <Checkbox
          label="Show cancelled payments"
          description="Cancelled payments are kept for the record and do not count."
          checked={filters.cancelled}
          onChange={(e) => setFilters({ cancelled: e.target.checked, page: 1 })}
        />
        {filters.student ? (
          <p className="text-sm">
            Showing one student&apos;s payments.{" "}
            <Button
              variant="link"
              className="h-auto p-0"
              onClick={() => setFilters({ student: null, page: 1 })}
            >
              Show everyone
            </Button>
          </p>
        ) : null}
      </section>
      <p className="text-muted text-sm">
        Payments cannot be edited or deleted. To correct one, cancel it with a reason and record the
        right one from the student&apos;s page.
      </p>
      <QueryState
        query={payments}
        what="list of payments"
        isEmpty={(data) => data.items.length === 0}
        empty={
          <EmptyState
            icon={<Receipt aria-hidden="true" />}
            title={filtered ? "No payments match" : "No payments yet"}
            description={
              filtered
                ? "Try different dates or filters."
                : "Record a payment from a student's page or from the Students tab."
            }
          />
        }
      >
        {(data) => (
          <div className="flex flex-col gap-4" aria-busy={payments.isPlaceholderData || undefined}>
            <p className="text-muted text-sm" role="status">
              {plural(data.page.total, "payment")}, newest first.
            </p>
            <PaymentsTable payments={data.items} caption="Payments" showStudent />
            <Pagination
              page={filters.page}
              pageSize={FEES_PAGE_SIZE}
              total={data.page.total}
              onPage={(page) => setFilters({ page })}
            />
          </div>
        )}
      </QueryState>
    </div>
  );
}

function CourseReport() {
  const report = useQuery({
    queryKey: [...adminKeys.fees, "courses"],
    queryFn: () => unwrap(api.GET("/api/v1/admin/fees/courses")),
  });
  return (
    <QueryState
      query={report}
      what="course fee report"
      isEmpty={(rows) => rows.length === 0}
      empty={<EmptyState title="No courses yet" description="Fees per course appear here." />}
    >
      {(rows) => <CourseFeeTable rows={rows} />}
    </QueryState>
  );
}

const EXPIRING_COLUMNS: Column<Expiring>[] = [
  {
    id: "student",
    header: "Student",
    primary: true,
    cell: (e) => studentLink(e.student_id, e.full_name),
  },
  { id: "course", header: "Course", cell: (e) => e.course_title },
  { id: "until", header: "Access until", cell: (e) => formatDate(e.access_until) },
  {
    id: "left",
    header: "Time left",
    cell: (e) => <DaysLeft days={e.days_left} />,
  },
  {
    id: "contact",
    header: "Contact",
    cell: (e) => (
      <span className="break-words">
        {e.phone ?? e.email}
        {e.phone ? <span className="text-muted block">{e.email}</span> : null}
      </span>
    ),
  },
];

function ExpiringAccess({ filters, setFilters }: { filters: FeeFilters; setFilters: SetFilters }) {
  const expiring = useQuery({
    queryKey: [...adminKeys.fees, "expiring", filters.days],
    queryFn: () =>
      unwrap(api.GET("/api/v1/admin/fees/expiring", { params: { query: { days: filters.days } } })),
    placeholderData: keepPreviousData,
  });
  return (
    <div className="flex flex-col gap-4">
      <div className="sm:w-56">
        <FilterSelect
          id="expiring-days"
          label="Access ends within"
          value={String(filters.days)}
          onChange={(v) => setFilters({ days: Number(v) })}
        >
          {(EXPIRING_DAYS as readonly number[]).includes(filters.days) ? null : (
            <option value={filters.days}>{plural(filters.days, "day")}</option>
          )}
          {EXPIRING_DAYS.map((days) => (
            <option key={days} value={days}>
              {days} days
            </option>
          ))}
        </FilterSelect>
      </div>
      <QueryState
        query={expiring}
        what="list of students whose access is ending"
        isEmpty={(rows) => rows.length === 0}
        empty={
          <EmptyState
            icon={<CalendarClock aria-hidden="true" />}
            title="Nobody's access ends in this time"
            description="Students whose course access is about to end appear here, so you can extend it or follow up."
          />
        }
      >
        {(rows) => (
          <DataTable
            caption="Students whose access is ending"
            columns={EXPIRING_COLUMNS}
            rows={rows}
            rowKey={(e) => e.enrollment_id}
          />
        )}
      </QueryState>
    </div>
  );
}

/** Fees across all students: the fees table, every payment, per-course totals, access ending. */
export function FeesScreen() {
  const [filters, setFilters] = useUrlFilters(parseFeeFilters, serializeFeeFilters);
  const current = TABS.find((tab) => tab.view === filters.view) ?? TABS[0];
  const [q, setQ] = useState("");

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Fees"
        description="Totals are worked out by the server from enrolments and payments."
        actions={
          filters.view === "students" ? (
            <ExportLink
              path={FEES_EXPORT_PATH}
              build={() => feesExportHref(filters, q)}
              label="Export fees (CSV)"
            />
          ) : filters.view === "payments" ? (
            <ExportLink
              path={PAYMENTS_EXPORT_PATH}
              build={() => paymentsExportHref(filters)}
              label="Export payments (CSV)"
            />
          ) : undefined
        }
      />
      <LinkTabs
        label="Fee views"
        tabs={TABS.map(({ href, label }) => ({ href, label }))}
        current={current.href}
      />
      {filters.view === "students" ? (
        <StudentsFees filters={filters} setFilters={setFilters} q={q} setQ={setQ} />
      ) : filters.view === "payments" ? (
        <Payments filters={filters} setFilters={setFilters} />
      ) : filters.view === "courses" ? (
        <CourseReport />
      ) : (
        <ExpiringAccess filters={filters} setFilters={setFilters} />
      )}
    </div>
  );
}
