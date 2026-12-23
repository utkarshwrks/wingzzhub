"use client";

import { useQueryClient } from "@tanstack/react-query";
import { CalendarArrowUp, CalendarPlus, Video, X } from "lucide-react";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { dialogIntent, LazyDialog } from "@/components/ui/lazy-dialog";
import { Field, fieldDescribedBy, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { NetworkError, toApiError } from "@/lib/api/errors";
import { CSRF_HEADER, CSRF_HEADER_VALUE } from "@/lib/security";
import { useCooldown } from "@/lib/use-cooldown";
import { useSingleMutation } from "@/lib/use-single-mutation";

import { leaveIfDeviceError, meetingLink } from "../home/access";

import { BOOKING_STATUS, cancelledByLabel } from "./lib/status";
import { formatIndiaTimeRange, formatMinutes, formatSessionTime } from "./lib/time";
import { freshBookingProblem, type BookingLimits } from "./problems";
import { counsellingKeys, type Booking, type Slot } from "./queries";
import { SlotPicker } from "./slot-picker";

const REASON_MAX = 500;
const REASON_HINT = "Your trainer is told by email, with this reason if you give one.";

/** Where the browser downloads a booked session's calendar file from. */
export function calendarHref(bookingId: string): string {
  return `/api/v1/counselling/bookings/${encodeURIComponent(bookingId)}/calendar.ics`;
}

/** The reason the database writes on the old session when a student moves it. */
export const MOVED_REASON = "Moved to another time";
/** The heading focus goes to when a session leaves the upcoming list. */
export const PAST_HEADING_ID = "counselling-past";

const CALENDAR_FILE_NAME = "wingz-counselling-session.ics";

/**
 * Downloads a booked session's calendar file.
 *
 * It is fetched and then saved, not opened as a plain link, because the API
 * can refuse it (the account was opened on another device, the session was
 * cancelled a moment ago) and a plain link would show the student the raw
 * refusal. This way the refusal is handled like any other.
 */
export async function downloadCalendar(bookingId: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch(calendarHref(bookingId), {
      headers: { [CSRF_HEADER]: CSRF_HEADER_VALUE },
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    throw new NetworkError();
  }
  if (!response.ok) throw await toApiError(response);
  const file = new Blob([await response.blob()], { type: "text/calendar" });
  const address = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = address;
  link.download = CALENDAR_FILE_NAME;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(address), 10_000);
}

function CalendarButton({ booking }: { booking: Booking }) {
  const toast = useToast();
  const save = useSingleMutation({
    mutationFn: () => downloadCalendar(booking.id),
    onError: (error) => {
      if (leaveIfDeviceError(error)) return;
      toast.error("We could not get the calendar file. Please try again.");
    },
  });
  return (
    <Button
      variant="secondary"
      size="sm"
      className="h-11"
      loading={save.isPending}
      aria-label={`Add to calendar, the session on ${formatSessionTime(booking.starts_at)}`}
      onClick={() => save.mutate()}
    >
      <CalendarPlus aria-hidden="true" />
      Add to calendar
    </Button>
  );
}

function CancelDialog({
  booking,
  onCancelled,
}: {
  booking: Booking;
  /** The session was cancelled and is about to leave the upcoming list. */
  onCancelled?: () => void;
}) {
  const toast = useToast();
  const client = useQueryClient();
  const cooldown = useCooldown();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const fieldId = `cancel-reason-${booking.id}`;

  const cancel = useSingleMutation({
    mutationFn: () =>
      unwrap(
        api.POST("/api/v1/counselling/bookings/{booking_id}/cancel", {
          params: { path: { booking_id: booking.id } },
          body: { reason: reason.trim() || null },
        }),
      ),
    onSuccess: () => {
      setOpen(false);
      toast.success("Session cancelled. Your trainer has been told.");
      onCancelled?.();
      void client.invalidateQueries({ queryKey: counsellingKeys.all });
    },
    onError: async (failure) => {
      if (leaveIfDeviceError(failure)) return;
      const problem = await freshBookingProblem(client, failure);
      if (problem.bookingChanged) {
        setOpen(false);
        toast.error(problem.message);
        void client.invalidateQueries({ queryKey: counsellingKeys.all });
        return;
      }
      setError(problem.message);
      if (problem.retryAfter) cooldown.start(problem.retryAfter);
    },
  });

  const reasonError =
    reason.length > REASON_MAX
      ? `Keep the reason to ${REASON_MAX} characters or fewer.`
      : undefined;

  const change = (next: boolean) => {
    if (cancel.isPending) return;
    setOpen(next);
    if (next) {
      setReason("");
      setError(null);
    }
  };

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        className="h-11"
        aria-haspopup="dialog"
        aria-expanded={open}
        {...dialogIntent}
        onClick={() => change(true)}
      >
        <X aria-hidden="true" />
        Cancel
        <span className="sr-only"> the session on {formatSessionTime(booking.starts_at)}</span>
      </Button>
      <LazyDialog open={open} onOpenChange={change}>
        {({ DialogClose, DialogContent }) => (
          <DialogContent
            title="Cancel this session?"
            description={`${formatSessionTime(booking.starts_at)} with ${booking.trainer_name}. The time goes back to other students.`}
            returnFocusTo={() => document.getElementById(PAST_HEADING_ID)}
          >
            {error ? (
              <Alert tone="danger" className="mb-4">
                {error}
              </Alert>
            ) : null}
            <Field id={fieldId} label="Reason" optional hint={REASON_HINT} error={reasonError}>
              <Textarea
                id={fieldId}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                rows={3}
                className="min-h-20"
                aria-invalid={reasonError ? true : undefined}
                aria-describedby={fieldDescribedBy(fieldId, REASON_HINT, reasonError)}
              />
            </Field>
            <div className="mt-5 flex justify-end gap-2">
              <DialogClose asChild>
                <Button variant="secondary" disabled={cancel.isPending}>
                  Keep session
                </Button>
              </DialogClose>
              <Button
                variant="danger"
                loading={cancel.isPending}
                disabled={Boolean(reasonError) || cooldown.active}
                onClick={() => cancel.mutate()}
              >
                Cancel session
              </Button>
            </div>
          </DialogContent>
        )}
      </LazyDialog>
    </>
  );
}

function RescheduleDialog({ booking, limits }: { booking: Booking; limits: BookingLimits }) {
  const toast = useToast();
  const client = useQueryClient();
  const cooldown = useCooldown();
  const [open, setOpen] = useState(false);
  const [slot, setSlot] = useState<Slot | null>(null);
  const [error, setError] = useState<string | null>(null);

  const move = useSingleMutation({
    mutationFn: (chosen: Slot) =>
      unwrap(
        api.POST("/api/v1/counselling/bookings/{booking_id}/reschedule", {
          params: { path: { booking_id: booking.id } },
          body: { starts_at: chosen.starts_at },
        }),
      ),
    onSuccess: (moved) => {
      setOpen(false);
      toast.success(`Moved to ${formatSessionTime(moved.starts_at)}.`);
      void client.invalidateQueries({ queryKey: counsellingKeys.all });
    },
    onError: async (failure) => {
      if (leaveIfDeviceError(failure)) return;
      const problem = await freshBookingProblem(client, failure);
      if (problem.bookingChanged) {
        setOpen(false);
        toast.error(problem.message);
        void client.invalidateQueries({ queryKey: counsellingKeys.all });
        return;
      }
      if (problem.slotGone) {
        setSlot(null);
        void client.invalidateQueries({ queryKey: counsellingKeys.slots });
      }
      setError(problem.message);
      if (problem.retryAfter) cooldown.start(problem.retryAfter);
    },
  });

  const change = (next: boolean) => {
    if (move.isPending) return;
    setOpen(next);
    if (next) {
      setSlot(null);
      setError(null);
    }
  };

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        className="h-11"
        aria-haspopup="dialog"
        aria-expanded={open}
        {...dialogIntent}
        onClick={() => change(true)}
      >
        <CalendarArrowUp aria-hidden="true" />
        Reschedule
        <span className="sr-only"> the session on {formatSessionTime(booking.starts_at)}</span>
      </Button>
      <LazyDialog open={open} onOpenChange={change}>
        {({ DialogClose, DialogContent }) => (
          <DialogContent
            title="Move this session"
            description={`Now ${formatSessionTime(booking.starts_at)} with ${booking.trainer_name}. Pick a new time with the same trainer. Times are in India time (IST).`}
            className="sm:max-w-lg"
          >
            {error ? (
              <Alert tone="danger" className="mb-4">
                {error}
              </Alert>
            ) : null}
            <SlotPicker
              idPrefix={`move-${booking.id}`}
              trainerId={booking.trainer_id}
              horizonDays={limits.horizon_days}
              selected={slot}
              onSelect={(next) => {
                setSlot(next);
                if (next) setError(null);
              }}
            />
            <p className="text-muted mt-4 text-sm" role="status">
              {slot ? `New time: ${formatSessionTime(slot.starts_at)}` : "Pick a day and a time."}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <DialogClose asChild>
                <Button variant="secondary" disabled={move.isPending}>
                  Keep this time
                </Button>
              </DialogClose>
              <Button
                loading={move.isPending}
                disabled={!slot || cooldown.active}
                onClick={() => (slot ? move.mutate(slot) : undefined)}
              >
                Move session
              </Button>
            </div>
          </DialogContent>
        )}
      </LazyDialog>
    </>
  );
}

/**
 * What a cancelled session says about itself. A session the student moved is
 * stored as a cancelled one with a new one in its place: it is shown as
 * moved, with the new time when the new session is on the page.
 */
export function cancelledLine(booking: Booking, movedTo?: Booking | null): string {
  if (movedTo) return `Moved to ${formatSessionTime(movedTo.starts_at)}.`;
  if (booking.cancelled_by === "student" && booking.cancel_reason === MOVED_REASON) {
    return `${MOVED_REASON}.`;
  }
  const who = cancelledByLabel(booking.cancelled_by, "student");
  return booking.cancel_reason ? `${who}: ${booking.cancel_reason}` : `${who}.`;
}

/** True for the cancelled half of a session the student moved. */
export function wasMoved(booking: Booking, movedTo?: Booking | null): boolean {
  return (
    booking.status === "cancelled" &&
    (Boolean(movedTo) ||
      (booking.cancelled_by === "student" && booking.cancel_reason === MOVED_REASON))
  );
}

/** One session of the student's, with what they can still do about it. */
export function BookingCard({
  booking,
  limits,
  upcoming,
  movedTo,
  onCancelled,
}: {
  booking: Booking;
  /** The booking rules, when they have loaded. */
  limits: BookingLimits | null;
  /** Booked and not over yet: the actions are offered. */
  upcoming: boolean;
  /** The session this one was moved to, when it is among the loaded ones. */
  movedTo?: Booking | null;
  onCancelled?: () => void;
}) {
  const moved = wasMoved(booking, movedTo);
  const status = moved
    ? { label: "Moved", tone: "neutral" as const }
    : BOOKING_STATUS[booking.status];
  const join = upcoming ? meetingLink(booking.meeting_url) : null;
  const movesLeft = limits ? limits.max_reschedules - booking.reschedule_count : 0;

  return (
    <li className="border-border bg-surface rounded-lg border p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <h3 className="font-semibold">{formatSessionTime(booking.starts_at)}</h3>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>
      <p className="text-muted mt-1 text-sm break-words">
        {formatIndiaTimeRange(booking.starts_at, booking.ends_at)} · with {booking.trainer_name}
      </p>
      {booking.topic ? (
        <p className="mt-2 text-sm break-words whitespace-pre-wrap">
          <span className="text-muted">Topic: </span>
          {booking.topic}
        </p>
      ) : null}
      {booking.status === "cancelled" ? (
        <p className="text-muted mt-2 text-sm break-words whitespace-pre-wrap">
          {cancelledLine(booking, movedTo)}
        </p>
      ) : null}

      {upcoming ? (
        <>
          <div className="mt-3 flex flex-wrap gap-2">
            {join ? (
              <Button asChild size="sm" className="h-11">
                <a href={join.href} target="_blank" rel="noopener noreferrer">
                  <Video aria-hidden="true" />
                  {/* The host is shown so the student can see where the button goes. */}
                  <span>
                    Join <span className="font-normal break-all">({join.host})</span>
                  </span>
                  <span className="sr-only">, the session. Opens in a new tab.</span>
                </a>
              </Button>
            ) : null}
            <CalendarButton booking={booking} />
            {booking.can_change && limits && movesLeft > 0 ? (
              <RescheduleDialog booking={booking} limits={limits} />
            ) : null}
            {booking.can_change ? (
              <CancelDialog booking={booking} onCancelled={onCancelled} />
            ) : null}
          </div>
          {join ? null : (
            <p className="text-muted mt-2 text-sm">
              The meeting link is not here yet. Your trainer will share it before the session.
            </p>
          )}
          {booking.can_change ? (
            limits && movesLeft <= 0 ? (
              <p className="text-muted mt-2 text-sm">
                This session has already been moved, so it cannot be moved again. You can still
                cancel it.
              </p>
            ) : null
          ) : (
            <p className="text-muted mt-2 text-sm">
              {limits
                ? `This session can no longer be cancelled or moved here. That is possible up to ${formatMinutes(limits.cancel_cutoff_minutes)} before the start.`
                : "This session can no longer be cancelled or moved here because it starts soon."}{" "}
              If you cannot come, tell WINGZ Academy.
            </p>
          )}
        </>
      ) : null}
    </li>
  );
}
