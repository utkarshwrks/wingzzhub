import type { components } from "@/lib/api/schema";

/**
 * What the server sends with the counselling page so it arrives already
 * drawn. Kept apart from the screens: the server page reads it too, and it
 * can only read plain values from a file that is not browser-only.
 */

/** How many sessions the list loads: the API's largest page. */
export const BOOKINGS_LIMIT = 100;

/** The open times for "any trainer", for the days they were asked for. */
export interface SlotSeed {
  /** The server's clock when it asked, so the first drawing uses the same "today". */
  now: number;
  today: string;
  horizonDays: number;
  slots: components["schemas"]["Slot"][];
}

/** Each part is there only if the server could get it; the screen asks for the rest itself. */
export interface CounsellingSeed {
  now: number;
  limits?: components["schemas"]["BookingLimits"];
  bookings?: components["schemas"]["BookingPage"];
  trainers?: components["schemas"]["TrainerList"];
  slots?: SlotSeed;
}
