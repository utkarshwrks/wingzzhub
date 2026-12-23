import { BOOKING_STATUSES, type BookingStatus } from "@/features/counselling/lib/status";
import { isCalendarDate } from "@/features/counselling/lib/time";

import { UUID_PATTERN } from "../format";
import { readChoice, readPage } from "../url-params";

export const BOOKINGS_PAGE_SIZE = 25;

export interface BookingFilters {
  status: BookingStatus | null;
  /** India dates, both included. */
  from: string | null;
  to: string | null;
  /** Admin list only. */
  trainer: string | null;
  page: number;
}

function readDate(params: URLSearchParams, name: string): string | null {
  const value = params.get(name);
  return value && isCalendarDate(value) ? value : null;
}

export function parseBookingFilters(params: URLSearchParams): BookingFilters {
  const trainer = params.get("trainer");
  return {
    status: readChoice(params, "status", BOOKING_STATUSES),
    from: readDate(params, "from"),
    to: readDate(params, "to"),
    trainer: trainer && UUID_PATTERN.test(trainer) ? trainer : null,
    page: readPage(params),
  };
}

export function serializeBookingFilters(filters: BookingFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.status) params.set("status", filters.status);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (filters.trainer) params.set("trainer", filters.trainer);
  if (filters.page > 1) params.set("page", String(filters.page));
  return params;
}

/** The filters as the API takes them, without paging. */
export function bookingFilterQuery(filters: BookingFilters) {
  return {
    status: filters.status ?? undefined,
    from: filters.from ?? undefined,
    to: filters.to ?? undefined,
  };
}

export function bookingPageQuery(filters: BookingFilters) {
  return {
    ...bookingFilterQuery(filters),
    limit: BOOKINGS_PAGE_SIZE,
    offset: (filters.page - 1) * BOOKINGS_PAGE_SIZE,
  };
}

/** True when the date range cannot match anything. */
export function rangeIsBackwards(filters: BookingFilters): boolean {
  return Boolean(filters.from && filters.to && filters.from > filters.to);
}

export function hasFilters(filters: BookingFilters): boolean {
  return Boolean(filters.status || filters.from || filters.to || filters.trainer);
}

/** The CSV export address for the filters on screen. They hold no personal details. */
export function exportHref(filters: BookingFilters): string {
  const params = new URLSearchParams();
  if (filters.trainer) params.set("trainer_id", filters.trainer);
  if (filters.status) params.set("status", filters.status);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  const query = params.toString();
  const path = "/api/v1/admin/counselling/bookings/export.csv";
  return query ? `${path}?${query}` : path;
}
