"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Inbox } from "lucide-react";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { DataTable, type Column } from "@/components/ui/table";
import { api, unwrap } from "@/lib/api/client";

import { FilterSelect } from "../filter-select";
import { formatDateTime, plural } from "../format";
import { adminKeys, type Schemas } from "../queries";
import { useUrlFilters } from "../url-state";

import {
  KIND_LABEL,
  QUEUE_PAGE_SIZE,
  STATUS_LABEL,
  STATUS_TONE,
  parseQueueFilters,
  queueQuery,
  serializeQueueFilters,
  type QueueFilters,
} from "./filters";

type QueueItem = Schemas["QueueItem"];

export const QUEUE_COLUMNS: Column<QueueItem>[] = [
  {
    id: "student",
    header: "Student",
    primary: true,
    cell: (item) => (
      <Link href={`/admin/reviews/${item.id}`} className="underline-offset-4 hover:underline">
        {item.student_name}
      </Link>
    ),
  },
  { id: "kind", header: "Sent", cell: (item) => KIND_LABEL[item.kind] },
  { id: "course", header: "Course", cell: (item) => item.course_title ?? "—" },
  {
    id: "status",
    header: "Status",
    cell: (item) => <Badge tone={STATUS_TONE[item.status]}>{STATUS_LABEL[item.status]}</Badge>,
  },
  { id: "when", header: "Received", cell: (item) => formatDateTime(item.created_at) },
  {
    id: "reviewer",
    header: "Reviewer",
    cell: (item) => item.reviewer_name ?? "—",
  },
];

/** The review queue for admins and trainers: waiting first, oldest at the top. */
export function QueueScreen() {
  const [filters, setFilters] = useUrlFilters(parseQueueFilters, serializeQueueFilters);
  // Published courses: this list is open to trainers as well as admins.
  const courses = useQuery({
    queryKey: ["courses", "published-options"],
    queryFn: async () => {
      const list = await unwrap(api.GET("/api/v1/courses"));
      return list.map((c) => ({ id: c.id, title: c.title }));
    },
    staleTime: 5 * 60_000,
  });
  const queue = useQuery({
    queryKey: [...adminKeys.queue, filters],
    queryFn: () =>
      unwrap(api.GET("/api/v1/staff/submissions", { params: { query: queueQuery(filters) } })),
    placeholderData: keepPreviousData,
  });
  const choose = (patch: Partial<QueueFilters>) => setFilters({ ...patch, page: 1 });
  const filtered = Boolean(filters.kind || filters.status || filters.course || filters.student);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Reviews"
        description="Resumes and LinkedIn profiles students sent for feedback. Waiting ones come first, oldest at the top."
      />
      <section aria-label="Filters" className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:max-w-3xl">
          <FilterSelect
            id="q-status"
            label="Status"
            value={filters.status ?? ""}
            onChange={(v) => choose({ status: (v || null) as QueueFilters["status"] })}
          >
            <option value="">Any</option>
            <option value="pending">Waiting</option>
            <option value="in_review">In review</option>
            <option value="reviewed">Reviewed</option>
          </FilterSelect>
          <FilterSelect
            id="q-kind"
            label="Type"
            value={filters.kind ?? ""}
            onChange={(v) => choose({ kind: (v || null) as QueueFilters["kind"] })}
          >
            <option value="">Any</option>
            <option value="resume">Resume</option>
            <option value="linkedin">LinkedIn profile</option>
          </FilterSelect>
          <FilterSelect
            id="q-course"
            label="Course"
            value={filters.course ?? ""}
            onChange={(v) => choose({ course: v || null })}
          >
            <option value="">Any course</option>
            {filters.course && !(courses.data ?? []).some((c) => c.id === filters.course) ? (
              <option value={filters.course}>Selected course</option>
            ) : null}
            {(courses.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </FilterSelect>
        </div>
        {filters.student ? (
          <p className="text-sm">
            Showing one student&apos;s submissions.{" "}
            <Button variant="link" className="h-auto p-0" onClick={() => choose({ student: null })}>
              Show everyone
            </Button>
          </p>
        ) : null}
      </section>

      <QueryState
        query={queue}
        what="review queue"
        isEmpty={(data) => data.items.length === 0}
        empty={
          <EmptyState
            icon={<Inbox aria-hidden="true" />}
            title={filtered ? "Nothing matches these filters" : "Nothing to review"}
            description={
              filtered
                ? "Try a different status, type or course."
                : "When a student sends a resume or a LinkedIn profile, it appears here."
            }
          />
        }
      >
        {(data) => (
          <div className="flex flex-col gap-4" aria-busy={queue.isPlaceholderData || undefined}>
            <p className="text-muted text-sm" role="status">
              {plural(data.page.total, "submission")}
            </p>
            <DataTable
              caption="Submissions to review"
              columns={QUEUE_COLUMNS}
              rows={data.items}
              rowKey={(item) => item.id}
              actions={(item) => (
                <Button asChild size="sm" variant="secondary">
                  <Link href={`/admin/reviews/${item.id}`}>
                    {item.status === "reviewed" ? "Open" : "Review"}
                    <span className="sr-only"> submission from {item.student_name}</span>
                  </Link>
                </Button>
              )}
            />
            <Pagination
              page={filters.page}
              pageSize={QUEUE_PAGE_SIZE}
              total={data.page.total}
              onPage={(page) => setFilters({ page })}
            />
          </div>
        )}
      </QueryState>
    </div>
  );
}
