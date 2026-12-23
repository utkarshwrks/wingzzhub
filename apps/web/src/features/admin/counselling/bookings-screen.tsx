"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CalendarClock, Download } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Pagination } from "@/components/ui/pagination";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { DataTable, type Column } from "@/components/ui/table";
import { formatIndiaTimeRange, formatSessionTimeWithYear } from "@/features/counselling/lib/time";
import { useNow } from "@/features/counselling/lib/use-now";
import { api, unwrap } from "@/lib/api/client";

import { FilterSelect } from "../filter-select";
import { plural } from "../format";
import { useUrlFilters } from "../url-state";

import { counsellingKeys, type AdminBooking } from "./api";
import { BookingActions } from "./booking-actions";
import { BookingFilterBar } from "./booking-filters";
import {
  bookingPageQuery,
  BOOKINGS_PAGE_SIZE,
  exportHref,
  hasFilters,
  parseBookingFilters,
  serializeBookingFilters,
  type BookingFilters,
} from "./filters";
import { StatusCell } from "./sessions-screen";

export const BOOKING_COLUMNS: Column<AdminBooking>[] = [
  {
    id: "when",
    header: "When",
    primary: true,
    cell: (b) => (
      <>
        {formatSessionTimeWithYear(b.starts_at)}
        <span className="text-muted block text-xs font-normal">
          {formatIndiaTimeRange(b.starts_at, b.ends_at)}
        </span>
      </>
    ),
  },
  {
    id: "student",
    header: "Student",
    cell: (b) => (
      <Link href={`/admin/students/${b.student_id}`} className="underline-offset-4 hover:underline">
        {b.student_name}
      </Link>
    ),
  },
  {
    id: "email",
    header: "Email",
    cell: (b) => <span className="break-words">{b.student_email}</span>,
  },
  { id: "phone", header: "Phone", cell: (b) => b.student_phone ?? "—" },
  { id: "trainer", header: "Trainer", cell: (b) => b.trainer_name },
  {
    id: "topic",
    header: "Topic",
    className: "max-w-xs",
    cell: (b) =>
      b.topic ? <span className="break-words whitespace-pre-wrap">{b.topic}</span> : "—",
  },
  { id: "status", header: "Status", cell: (b) => <StatusCell booking={b} /> },
];

/** Every counselling booking, for admins: filters, CSV export and cancelling. */
export function BookingsScreen() {
  const now = useNow();
  const [filters, setFilters] = useUrlFilters(parseBookingFilters, serializeBookingFilters);
  const trainers = useQuery({
    queryKey: counsellingKeys.trainers,
    queryFn: () => unwrap(api.GET("/api/v1/admin/counselling/trainers")),
    staleTime: 60_000,
  });
  const bookings = useQuery({
    queryKey: [...counsellingKeys.bookings, filters],
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/admin/counselling/bookings", {
          params: {
            query: { ...bookingPageQuery(filters), trainer_id: filters.trainer ?? undefined },
          },
        }),
      ),
    placeholderData: keepPreviousData,
  });
  const choose = (patch: Partial<BookingFilters>) => setFilters({ ...patch, page: 1 });
  const filtered = hasFilters(filters);
  const trainerList = trainers.data?.items ?? [];

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="text-muted max-w-2xl text-sm">
          Every booking, latest first. Times are in India time (IST). The export has the bookings
          that match the filters.
        </p>
        <Button asChild variant="secondary">
          <a href={exportHref(filters)} download>
            <Download aria-hidden="true" />
            Export CSV
          </a>
        </Button>
      </div>
      <BookingFilterBar idPrefix="bookings" filters={filters} onChange={choose}>
        <FilterSelect
          id="bookings-trainer"
          label="Trainer"
          value={filters.trainer ?? ""}
          onChange={(value) => choose({ trainer: value || null })}
        >
          <option value="">Any trainer</option>
          {filters.trainer && !trainerList.some((t) => t.user_id === filters.trainer) ? (
            <option value={filters.trainer}>Selected trainer</option>
          ) : null}
          {trainerList.map((trainer) => (
            <option key={trainer.user_id} value={trainer.user_id}>
              {trainer.full_name}
            </option>
          ))}
        </FilterSelect>
      </BookingFilterBar>
      <QueryState
        query={bookings}
        what="list of bookings"
        isEmpty={(data) => data.items.length === 0}
        empty={
          <EmptyState
            icon={<CalendarClock aria-hidden="true" />}
            title={filtered ? "Nothing matches these filters" : "No bookings yet"}
            description={
              filtered
                ? "Try another trainer, status or other dates."
                : "When a student books a session, it appears here."
            }
          />
        }
      >
        {(data) => (
          <div className="flex flex-col gap-4" aria-busy={bookings.isPlaceholderData || undefined}>
            <p className="text-muted text-sm" role="status">
              {plural(data.page.total, "booking")}
            </p>
            <DataTable
              caption="Counselling bookings"
              columns={BOOKING_COLUMNS}
              rows={data.items}
              rowKey={(b) => b.id}
              actions={(b) => <BookingActions booking={b} now={now} outcomes={false} />}
            />
            <Pagination
              page={filters.page}
              pageSize={BOOKINGS_PAGE_SIZE}
              total={data.page.total}
              onPage={(page) => setFilters({ page })}
            />
          </div>
        )}
      </QueryState>
    </div>
  );
}
