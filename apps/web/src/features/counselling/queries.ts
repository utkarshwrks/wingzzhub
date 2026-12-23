"use client";

import { api, unwrap } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";

import { slotRanges } from "./lib/time";

export type Booking = components["schemas"]["Booking"];
export type Slot = components["schemas"]["Slot"];
export type Trainer = components["schemas"]["Trainer"];
export type BookingLimits = components["schemas"]["BookingLimits"];

/** How many sessions the list loads: the API's largest page. */
export const BOOKINGS_LIMIT = 100;

export const counsellingKeys = {
  all: ["counselling"] as const,
  limits: ["counselling", "limits"] as const,
  bookings: ["counselling", "bookings"] as const,
  trainers: ["counselling", "trainers"] as const,
  slots: ["counselling", "slots"] as const,
  slotsFor: (trainerId: string | null, today: string, horizonDays: number) =>
    ["counselling", "slots", trainerId ?? "any", today, horizonDays] as const,
};

/** The booking rules and the student's own count, as the API has them now. */
export const fetchLimits = (): Promise<BookingLimits> =>
  unwrap(api.GET("/api/v1/counselling/limits"));

/**
 * Every open slot from today to the booking horizon. The API searches a month
 * at most per request, so a longer horizon is asked for in pieces.
 */
export async function fetchSlots(
  trainerId: string | null,
  today: string,
  horizonDays: number,
): Promise<Slot[]> {
  const pages = await Promise.all(
    slotRanges(today, horizonDays).map((range) =>
      unwrap(
        api.GET("/api/v1/counselling/slots", {
          params: {
            query: { from: range.from, to: range.to, trainer_id: trainerId ?? undefined },
          },
        }),
      ),
    ),
  );
  return pages.flatMap((page) => page.slots);
}
