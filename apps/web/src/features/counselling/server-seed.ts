import "server-only";

import { call, serverApi } from "@/lib/api/server";

import { seed } from "../home/server-load";

import { indiaToday, slotRanges } from "./lib/time";
import { BOOKINGS_LIMIT, type CounsellingSeed } from "./seed";

/**
 * Asks the API, once and all at the same time, for what the counselling page
 * first shows: the booking rules, the student's sessions, the trainers and
 * the open times. Only the open times wait for something else (the rules say
 * how many days ahead to look).
 *
 * Whatever cannot be had is left out, and the screen asks for it in the
 * browser, where its own "closed" and "try again" states are.
 */
export async function loadCounsellingSeed(): Promise<CounsellingSeed> {
  const api = await serverApi();
  const now = Date.now();
  const today = indiaToday(now);

  const limits = seed(() => call(() => api.GET("/api/v1/counselling/limits")));
  const slots = limits.then(async (rules) => {
    // No picker is shown to someone who cannot book another session.
    if (!rules || rules.upcoming >= rules.max_upcoming) return undefined;
    const pages = await seed(() =>
      Promise.all(
        slotRanges(today, rules.horizon_days).map((range) =>
          call(() =>
            api.GET("/api/v1/counselling/slots", {
              params: { query: { from: range.from, to: range.to } },
            }),
          ),
        ),
      ),
    );
    return pages
      ? { now, today, horizonDays: rules.horizon_days, slots: pages.flatMap((p) => p.slots) }
      : undefined;
  });

  const [rules, bookings, trainers, openTimes] = await Promise.all([
    limits,
    seed(() =>
      call(() =>
        api.GET("/api/v1/counselling/bookings", {
          params: { query: { limit: BOOKINGS_LIMIT, offset: 0 } },
        }),
      ),
    ),
    seed(() => call(() => api.GET("/api/v1/counselling/trainers"))),
    slots,
  ]);
  return { now, limits: rules, bookings, trainers, slots: openTimes };
}
