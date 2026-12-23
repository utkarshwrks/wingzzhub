"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CalendarClock } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Pagination } from "@/components/ui/pagination";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { DataTable, type Column } from "@/components/ui/table";
import { BOOKING_STATUS, cancelledByLabel } from "@/features/counselling/lib/status";
import { formatIndiaTimeRange, formatSessionTimeWithYear } from "@/features/counselling/lib/time";
import { useNow } from "@/features/counselling/lib/use-now";
import { api, unwrap } from "@/lib/api/client";

import { plural } from "../format";
import { useUrlFilters } from "../url-state";

import { counsellingKeys, type TrainerBooking } from "./api";
import { BookingActions } from "./booking-actions";
import { BookingFilterBar } from "./booking-filters";
import {
  bookingPageQuery,
  BOOKINGS_PAGE_SIZE,
  hasFilters,
  parseBookingFilters,
  serializeBookingFilters,
  type BookingFilters,
} from "./filters";

export function StatusCell({
  booking,
}: {
  booking: Pick<TrainerBooking, "status" | "cancelled_by" | "cancel_reason">;
}) {
  const status = BOOKING_STATUS[booking.status];
  return (
    <span className="inline-flex max-w-xs flex-col items-end gap-1 md:items-start">
      <Badge tone={status.tone}>{status.label}</Badge>
      {booking.status === "cancelled" ? (
        <span className="text-muted text-xs break-words whitespace-pre-wrap">
          {cancelledByLabel(booking.cancelled_by, "staff")}
          {booking.cancel_reason ? `: ${booking.cancel_reason}` : ""}
        </span>
      ) : null}
    </span>
  );
}

export const SESSION_COLUMNS: Column<TrainerBooking>[] = [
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
  { id: "student", header: "Student", cell: (b) => b.student_name },
  {
    id: "topic",
    header: "Topic",
    className: "max-w-xs",
    cell: (b) =>
      b.topic ? <span className="break-words whitespace-pre-wrap">{b.topic}</span> : "—",
  },
  { id: "status", header: "Status", cell: (b) => <StatusCell booking={b} /> },
];

/** Sessions booked with the signed-in trainer (or admin, for their own sessions). */
export function SessionsScreen() {
  const now = useNow();
  const [filters, setFilters] = useUrlFilters(parseBookingFilters, serializeBookingFilters);
  const sessions = useQuery({
    queryKey: [...counsellingKeys.sessions, filters],
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/staff/counselling/bookings", {
          params: { query: bookingPageQuery(filters) },
        }),
      ),
    placeholderData: keepPreviousData,
  });
  const choose = (patch: Partial<BookingFilters>) => setFilters({ ...patch, page: 1 });
  const filtered = hasFilters(filters);

  return (
    <div className="flex flex-col gap-5">
      <p className="text-muted text-sm">
        Sessions students booked with you, latest first. Times are in India time (IST). Once a
        session has started, mark it as completed or as a no-show.
      </p>
      <BookingFilterBar idPrefix="sessions" filters={filters} onChange={choose} />
      <QueryState
        query={sessions}
        what="list of sessions"
        isEmpty={(data) => data.items.length === 0}
        empty={
          <EmptyState
            icon={<CalendarClock aria-hidden="true" />}
            title={filtered ? "Nothing matches these filters" : "No sessions yet"}
            description={
              filtered
                ? "Try another status or other dates."
                : "When a student books a time with you, it appears here. Check My availability to open times."
            }
          />
        }
      >
        {(data) => (
          <div className="flex flex-col gap-4" aria-busy={sessions.isPlaceholderData || undefined}>
            <p className="text-muted text-sm" role="status">
              {plural(data.page.total, "session")}
            </p>
            <DataTable
              caption="Sessions booked with me"
              columns={SESSION_COLUMNS}
              rows={data.items}
              rowKey={(b) => b.id}
              actions={(b) => <BookingActions booking={b} now={now} />}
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
