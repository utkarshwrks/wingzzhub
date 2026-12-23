/** How a booking's status is worded and coloured, on the student and the staff screens. */

export type BookingStatus = "booked" | "cancelled" | "completed" | "no_show";
export type CancelledBy = "student" | "trainer" | "admin";

export const BOOKING_STATUSES: readonly BookingStatus[] = [
  "booked",
  "cancelled",
  "completed",
  "no_show",
];

export const BOOKING_STATUS: Record<
  BookingStatus,
  { label: string; tone: "info" | "neutral" | "success" | "warning" }
> = {
  booked: { label: "Booked", tone: "info" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  completed: { label: "Completed", tone: "success" },
  no_show: { label: "No-show", tone: "warning" },
};

/** "Cancelled by you", "Cancelled by the trainer", "Cancelled by WINGZ Academy". */
export function cancelledByLabel(by: CancelledBy | null | undefined, viewer: "student" | "staff") {
  if (by === "student")
    return viewer === "student" ? "Cancelled by you" : "Cancelled by the student";
  if (by === "trainer") return "Cancelled by the trainer";
  if (by === "admin") return "Cancelled by WINGZ Academy";
  return "Cancelled";
}
