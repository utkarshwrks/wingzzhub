"use client";

import { useQuery } from "@tanstack/react-query";
import { CalendarClock, Clock } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Card, CardBody } from "@/components/ui/card";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState, Skeleton } from "@/components/ui/state";
import { api, unwrap } from "@/lib/api/client";

import { BookSession } from "./book-session";
import { BookingCard, PAST_HEADING_ID } from "./booking-card";
import { useNow } from "./lib/use-now";
import type { BookingLimits } from "./problems";
import { BOOKINGS_LIMIT, counsellingKeys, fetchLimits, type Booking } from "./queries";
import type { CounsellingSeed } from "./seed";

/** Booked and not over yet. Everything else is history. */
export function isUpcoming(booking: Booking, now: number): boolean {
  return booking.status === "booked" && new Date(booking.ends_at).getTime() > now;
}

/** Upcoming sessions soonest first; past ones latest first. */
export function splitBookings(bookings: readonly Booking[], now: number) {
  const time = (b: Booking) => new Date(b.starts_at).getTime();
  return {
    upcoming: bookings.filter((b) => isUpcoming(b, now)).sort((a, b) => time(a) - time(b)),
    past: bookings.filter((b) => !isUpcoming(b, now)).sort((a, b) => time(b) - time(a)),
  };
}

function CardsSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-3">
      <Skeleton className="h-28 w-full" />
      <Skeleton className="h-28 w-full" />
    </div>
  );
}

/**
 * The student's counselling page: sessions they have, and booking a new one.
 *
 * `initial` is what the server already had when it sent the page, so the
 * sessions and the open times are on screen before any script has run. From
 * then on everything is loaded and reloaded here, as it is without it.
 */
export function CounsellingScreen({ initial }: { initial?: CounsellingSeed }) {
  const now = useNow(30_000, initial?.now);
  // When this screen opened: what the server sent is that old, and no older.
  const [openedAt] = useState(() => Date.now());
  const limits = useQuery({
    queryKey: counsellingKeys.limits,
    queryFn: fetchLimits,
    initialData: initial?.limits,
    initialDataUpdatedAt: openedAt,
  });
  const bookings = useQuery({
    queryKey: counsellingKeys.bookings,
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/counselling/bookings", {
          params: { query: { limit: BOOKINGS_LIMIT, offset: 0 } },
        }),
      ),
    initialData: initial?.bookings,
    initialDataUpdatedAt: openedAt,
  });
  const trainers = useQuery({
    queryKey: counsellingKeys.trainers,
    queryFn: () => unwrap(api.GET("/api/v1/counselling/trainers")),
    staleTime: 5 * 60_000,
    initialData: initial?.trainers,
    initialDataUpdatedAt: openedAt,
  });
  const rules: BookingLimits | null = limits.data ?? null;

  // A cancelled session leaves the upcoming list, and its Cancel button, which
  // had the keyboard focus, goes with it. Once the list has reloaded, focus is
  // put on the "Past sessions" heading, where the session now is.
  const pastHeading = useRef<HTMLHeadingElement>(null);
  const focusPastNext = useRef(false);
  const cancelled = useCallback(() => {
    focusPastNext.current = true;
  }, []);
  const { data: loadedBookings, isFetching: bookingsLoading } = bookings;
  useEffect(() => {
    if (!focusPastNext.current || bookingsLoading) return;
    focusPastNext.current = false;
    pastHeading.current?.focus();
  }, [loadedBookings, bookingsLoading]);

  /** The session a moved (so cancelled) one was moved to, if it is loaded. */
  const movedTo = (booking: Booking) =>
    loadedBookings?.items.find((other) => other.rescheduled_from === booking.id) ?? null;

  return (
    <div className="flex flex-col gap-8">
      <p className="text-muted flex items-center gap-2 text-sm">
        <Clock className="size-4 shrink-0" aria-hidden="true" />
        All times on this page are in India time (IST).
      </p>

      <section aria-labelledby="counselling-upcoming" className="flex flex-col gap-3">
        <h2 id="counselling-upcoming" className="text-lg font-semibold">
          Upcoming sessions
        </h2>
        <QueryState
          query={bookings}
          what="list of sessions"
          loading={<CardsSkeleton label="Loading your sessions" />}
        >
          {(page) => {
            const { upcoming } = splitBookings(page.items, now);
            return upcoming.length === 0 ? (
              <EmptyState
                icon={<CalendarClock aria-hidden="true" />}
                title="No session booked"
                description="Pick a time below to book a one-to-one session with a trainer."
              />
            ) : (
              <ul className="flex flex-col gap-3">
                {upcoming.map((booking) => (
                  <BookingCard
                    key={booking.id}
                    booking={booking}
                    limits={rules}
                    upcoming
                    onCancelled={cancelled}
                  />
                ))}
              </ul>
            );
          }}
        </QueryState>
      </section>

      <section aria-labelledby="counselling-book" className="flex flex-col gap-3">
        <h2 id="counselling-book" className="text-lg font-semibold">
          Book a session
        </h2>
        <Card>
          <CardBody>
            <QueryState
              query={limits}
              what="booking page"
              loading={<CardsSkeleton label="Loading the booking rules" />}
            >
              {(loadedLimits) => (
                <QueryState
                  query={trainers}
                  what="list of trainers"
                  loading={<CardsSkeleton label="Loading trainers" />}
                >
                  {(list) => (
                    <BookSession
                      limits={loadedLimits}
                      trainers={list.items}
                      initialSlots={initial?.slots}
                    />
                  )}
                </QueryState>
              )}
            </QueryState>
          </CardBody>
        </Card>
      </section>

      <section aria-labelledby={PAST_HEADING_ID} className="flex flex-col gap-3">
        <h2 id={PAST_HEADING_ID} ref={pastHeading} tabIndex={-1} className="text-lg font-semibold">
          Past sessions
        </h2>
        <QueryState
          query={bookings}
          what="list of sessions"
          loading={<CardsSkeleton label="Loading your past sessions" />}
        >
          {(page) => {
            const { past } = splitBookings(page.items, now);
            return past.length === 0 ? (
              <p className="text-muted">Sessions you have had or cancelled appear here.</p>
            ) : (
              <>
                <ul className="flex flex-col gap-3">
                  {past.map((booking) => (
                    <BookingCard
                      key={booking.id}
                      booking={booking}
                      limits={rules}
                      upcoming={false}
                      movedTo={movedTo(booking)}
                    />
                  ))}
                </ul>
                {page.page.total > page.items.length ? (
                  <p className="text-muted text-sm">
                    Showing your latest {page.items.length} sessions of {page.page.total}.
                  </p>
                ) : null}
              </>
            );
          }}
        </QueryState>
      </section>
    </div>
  );
}
