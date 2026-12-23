"use client";

import { useQuery } from "@tanstack/react-query";
import { CalendarClock, Clock } from "lucide-react";

import { Card, CardBody } from "@/components/ui/card";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState, Skeleton } from "@/components/ui/state";
import { api, unwrap } from "@/lib/api/client";

import { BookSession } from "./book-session";
import { BookingCard } from "./booking-card";
import { useNow } from "./lib/use-now";
import type { BookingLimits } from "./problems";
import { BOOKINGS_LIMIT, counsellingKeys, type Booking } from "./queries";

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

/** The student's counselling page: sessions they have, and booking a new one. */
export function CounsellingScreen() {
  const now = useNow();
  const limits = useQuery({
    queryKey: counsellingKeys.limits,
    queryFn: () => unwrap(api.GET("/api/v1/counselling/limits")),
  });
  const bookings = useQuery({
    queryKey: counsellingKeys.bookings,
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/counselling/bookings", {
          params: { query: { limit: BOOKINGS_LIMIT, offset: 0 } },
        }),
      ),
  });
  const trainers = useQuery({
    queryKey: counsellingKeys.trainers,
    queryFn: () => unwrap(api.GET("/api/v1/counselling/trainers")),
    staleTime: 5 * 60_000,
  });
  const rules: BookingLimits | null = limits.data ?? null;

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
                  <BookingCard key={booking.id} booking={booking} limits={rules} upcoming />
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
                  {(list) => <BookSession limits={loadedLimits} trainers={list.items} />}
                </QueryState>
              )}
            </QueryState>
          </CardBody>
        </Card>
      </section>

      <section aria-labelledby="counselling-past" className="flex flex-col gap-3">
        <h2 id="counselling-past" className="text-lg font-semibold">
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
