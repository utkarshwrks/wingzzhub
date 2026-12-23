import type { QueryClient } from "@tanstack/react-query";

import { ApiError, isServiceBusy, SERVICE_BUSY_MESSAGE } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";

import { isLockedError } from "../home/access";

import { formatMinutes } from "./lib/time";
import { counsellingKeys, fetchLimits } from "./queries";

export type BookingLimits = components["schemas"]["BookingLimits"];

/** The slot the student chose can no longer be had; the list on screen is out of date. */
const SLOT_GONE = ["slot_taken", "slot_not_available"];

export const SLOT_GONE_MESSAGE = "That time was just taken. Pick another.";
export const TOO_MANY_TODAY_MESSAGE =
  "You have booked or moved sessions too many times today. Please try again tomorrow.";
export const WAIT_MESSAGE = "Please wait a moment and try again.";

/** How long a refused button stays disabled when the server did not say. */
const DEFAULT_WAIT_SECONDS = 10;

export interface BookingProblem {
  message: string;
  /** The slot is gone: reload the slots and let the student pick again. */
  slotGone: boolean;
  /** The booking itself changed: reload the list of sessions. */
  bookingChanged: boolean;
  /** The limits on screen are out of date: reload them. */
  limitsChanged: boolean;
  /** Trying the same request again may work (network, server trouble). */
  retryable: boolean;
  /** Seconds to keep the button disabled before another try; null for no wait. */
  retryAfter: number | null;
}

const sessions = (count: number) => `${count} ${count === 1 ? "session" : "sessions"}`;

/**
 * What to tell a student when booking, moving or cancelling a session is
 * refused. The API decides; this only words its answer, with the numbers from
 * `/counselling/limits` when they are known.
 */
export function bookingProblem(error: unknown, limits?: BookingLimits | null): BookingProblem {
  const base: BookingProblem = {
    message: "We could not reach WINGZHub. Check your connection and try again.",
    slotGone: false,
    bookingChanged: false,
    limitsChanged: false,
    retryable: true,
    retryAfter: null,
  };
  if (!(error instanceof ApiError)) return base;
  const fixed = { ...base, retryable: false };

  if (SLOT_GONE.includes(error.code)) {
    return { ...fixed, message: SLOT_GONE_MESSAGE, slotGone: true };
  }
  switch (error.code) {
    case "too_late_to_book":
      return {
        ...fixed,
        message: limits
          ? `That time is too soon to book now. A session must be booked at least ${formatMinutes(limits.min_notice_minutes)} before it starts. Pick a later time.`
          : "That time is too soon to book now. Pick a later time.",
        slotGone: true,
        limitsChanged: true,
      };
    case "booking_clash":
      return {
        ...fixed,
        message: "You already have a session at that time. Pick another time.",
        slotGone: true,
      };
    case "too_many_upcoming":
      return {
        ...fixed,
        message: limits
          ? `You can have ${sessions(limits.max_upcoming)} booked at a time. Attend or cancel one before you book another.`
          : "You already have the most upcoming sessions allowed. Attend or cancel one before you book another.",
        limitsChanged: true,
      };
    case "weekly_limit":
      return {
        ...fixed,
        message: limits
          ? `You can book ${sessions(limits.max_per_week)} in one week. Pick a time in another week.`
          : "You have reached the number of sessions allowed in one week. Pick a time in another week.",
        limitsChanged: true,
      };
    case "too_many_bookings_today":
      return { ...fixed, message: TOO_MANY_TODAY_MESSAGE };
    case "no_more_reschedules":
      return {
        ...fixed,
        message: limits
          ? `A session can be moved ${limits.max_reschedules === 1 ? "once" : `${limits.max_reschedules} times`}. This one cannot be moved again.`
          : "This session cannot be moved again.",
        bookingChanged: true,
        limitsChanged: true,
      };
    case "too_late_to_change":
      return {
        ...fixed,
        message: limits
          ? `It is too close to the start. A session can be cancelled or moved up to ${formatMinutes(limits.cancel_cutoff_minutes)} before it begins.`
          : "It is too close to the start to cancel or move this session.",
        bookingChanged: true,
        limitsChanged: true,
      };
    case "booking_state":
      return {
        ...fixed,
        message: "This session has changed since the page loaded. The list has been refreshed.",
        bookingChanged: true,
      };
    case "request_in_progress":
      return { ...base, message: "This booking is already being saved. Please wait a moment." };
    default:
      break;
  }
  if (isLockedError(error)) {
    return {
      ...fixed,
      message: "Counselling is for enrolled students. Contact WINGZ Academy to enrol.",
    };
  }
  if (error.kind === "not_found") {
    return { ...fixed, message: "We could not find that session.", bookingChanged: true };
  }
  if (error.kind === "rate_limited") {
    return {
      ...base,
      message: WAIT_MESSAGE,
      retryAfter: error.retryAfter ?? DEFAULT_WAIT_SECONDS,
    };
  }
  if (isServiceBusy(error)) {
    return {
      ...base,
      message: SERVICE_BUSY_MESSAGE,
      retryAfter: error.retryAfter ?? DEFAULT_WAIT_SECONDS,
    };
  }
  if (error.retryable) return base;
  return { ...fixed, message: error.message };
}

/**
 * The same, but when the refusal is about a limit or a cut-off the numbers on
 * screen may be the ones the academy has since changed. `/counselling/limits`
 * is asked again first, and the message is built from what it says now; if it
 * cannot be asked, the message names no number rather than a stale one.
 */
export async function freshBookingProblem(
  client: QueryClient,
  error: unknown,
): Promise<BookingProblem> {
  const first = bookingProblem(error, null);
  if (!first.limitsChanged) return first;
  try {
    const fresh = await client.fetchQuery({
      queryKey: counsellingKeys.limits,
      queryFn: fetchLimits,
      staleTime: 0,
      retry: false,
    });
    return bookingProblem(error, fresh);
  } catch {
    return first;
  }
}
