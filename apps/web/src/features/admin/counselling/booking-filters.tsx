"use client";

import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { BOOKING_STATUS, BOOKING_STATUSES } from "@/features/counselling/lib/status";
import { isCalendarDate } from "@/features/counselling/lib/time";

import { FilterSelect } from "../filter-select";

import { hasFilters, rangeIsBackwards, type BookingFilters } from "./filters";

export const RANGE_ERROR = "From must be on or before To. Change one of the dates.";

function DateFilter({
  id,
  label,
  value,
  onChange,
  errorId,
}: {
  id: string;
  label: string;
  value: string | null;
  onChange: (value: string | null) => void;
  /** The id of the message that says what is wrong with this date, when something is. */
  errorId?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-muted text-xs font-medium">
        {label}
      </label>
      <Input
        id={id}
        type="date"
        value={value ?? ""}
        aria-invalid={errorId ? true : undefined}
        aria-describedby={errorId}
        onChange={(event) => {
          const next = event.target.value;
          // A half-typed date is not a filter yet.
          if (next === "" || isCalendarDate(next)) onChange(next || null);
        }}
      />
    </div>
  );
}

/** Status and India-date filters for a list of bookings, with room for one more (trainer). */
export function BookingFilterBar({
  idPrefix,
  filters,
  onChange,
  children,
}: {
  idPrefix: string;
  filters: BookingFilters;
  onChange: (patch: Partial<BookingFilters>) => void;
  children?: ReactNode;
}) {
  // Both dates stay exactly as typed, and the pair says what is wrong with it.
  const rangeError = rangeIsBackwards(filters) ? `${idPrefix}-range-error` : undefined;
  return (
    <section aria-label="Filters" className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:max-w-4xl">
        {children}
        <FilterSelect
          id={`${idPrefix}-status`}
          label="Status"
          value={filters.status ?? ""}
          onChange={(value) => onChange({ status: (value || null) as BookingFilters["status"] })}
        >
          <option value="">Any</option>
          {BOOKING_STATUSES.map((status) => (
            <option key={status} value={status}>
              {BOOKING_STATUS[status].label}
            </option>
          ))}
        </FilterSelect>
        <DateFilter
          id={`${idPrefix}-from`}
          label="From (India date)"
          value={filters.from}
          errorId={rangeError}
          onChange={(from) => onChange({ from })}
        />
        <DateFilter
          id={`${idPrefix}-to`}
          label="To (India date)"
          value={filters.to}
          errorId={rangeError}
          onChange={(to) => onChange({ to })}
        />
      </div>
      {rangeError ? (
        <p id={rangeError} className="text-danger text-sm font-medium" role="alert">
          {RANGE_ERROR}
        </p>
      ) : null}
      {hasFilters(filters) ? (
        <div>
          <Button
            variant="link"
            className="h-auto min-h-11 p-0"
            onClick={() => onChange({ status: null, from: null, to: null, trainer: null })}
          >
            Clear filters
          </Button>
        </div>
      ) : null}
    </section>
  );
}
