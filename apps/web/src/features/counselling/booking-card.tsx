"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CalendarArrowUp, CalendarPlus, Video, X } from "lucide-react";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Field, fieldDescribedBy, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";

import { httpsUrl, leaveIfDeviceError } from "../home/access";

import { BOOKING_STATUS, cancelledByLabel } from "./lib/status";
import { formatIndiaTimeRange, formatMinutes, formatSessionTime } from "./lib/time";
import { bookingProblem, type BookingLimits } from "./problems";
import { counsellingKeys, type Booking, type Slot } from "./queries";
import { SlotPicker } from "./slot-picker";

const REASON_MAX = 500;
const REASON_HINT = "Your trainer is told by email, with this reason if you give one.";

/** Where the browser downloads a booked session's calendar file from. */
export function calendarHref(bookingId: string): string {
  return `/api/v1/counselling/bookings/${encodeURIComponent(bookingId)}/calendar.ics`;
}

function CancelDialog({ booking, limits }: { booking: Booking; limits: BookingLimits | null }) {
  const toast = useToast();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const fieldId = `cancel-reason-${booking.id}`;

  const cancel = useMutation({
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
      void client.invalidateQueries({ queryKey: counsellingKeys.all });
    },
    onError: (failure) => {
      if (leaveIfDeviceError(failure)) return;
      const problem = bookingProblem(failure, limits);
      if (problem.bookingChanged) {
        setOpen(false);
        toast.error(problem.message);
        void client.invalidateQueries({ queryKey: counsellingKeys.all });
        return;
      }
      setError(problem.message);
    },
  });

  const reasonError =
    reason.length > REASON_MAX
      ? `Keep the reason to ${REASON_MAX} characters or fewer.`
      : undefined;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (cancel.isPending) return;
        setOpen(next);
        if (next) {
          setReason("");
          setError(null);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="secondary" size="sm" className="h-11">
          <X aria-hidden="true" />
          Cancel
          <span className="sr-only"> the session on {formatSessionTime(booking.starts_at)}</span>
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Cancel this session?"
        description={`${formatSessionTime(booking.starts_at)} with ${booking.trainer_name}. The time goes back to other students.`}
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
            disabled={Boolean(reasonError)}
            onClick={() => cancel.mutate()}
          >
            Cancel session
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function RescheduleDialog({ booking, limits }: { booking: Booking; limits: BookingLimits }) {
  const toast = useToast();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [slot, setSlot] = useState<Slot | null>(null);
  const [error, setError] = useState<string | null>(null);

  const move = useMutation({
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
    onError: (failure) => {
      if (leaveIfDeviceError(failure)) return;
      const problem = bookingProblem(failure, limits);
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
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (move.isPending) return;
        setOpen(next);
        if (next) {
          setSlot(null);
          setError(null);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="secondary" size="sm" className="h-11">
          <CalendarArrowUp aria-hidden="true" />
          Reschedule
          <span className="sr-only"> the session on {formatSessionTime(booking.starts_at)}</span>
        </Button>
      </DialogTrigger>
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
            disabled={!slot}
            onClick={() => (slot ? move.mutate(slot) : undefined)}
          >
            Move session
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** One session of the student's, with what they can still do about it. */
export function BookingCard({
  booking,
  limits,
  upcoming,
}: {
  booking: Booking;
  /** The booking rules, when they have loaded. */
  limits: BookingLimits | null;
  /** Booked and not over yet: the actions are offered. */
  upcoming: boolean;
}) {
  const status = BOOKING_STATUS[booking.status];
  const joinUrl = upcoming ? httpsUrl(booking.meeting_url) : null;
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
          {cancelledByLabel(booking.cancelled_by, "student")}
          {booking.cancel_reason ? `: ${booking.cancel_reason}` : "."}
        </p>
      ) : null}

      {upcoming ? (
        <>
          <div className="mt-3 flex flex-wrap gap-2">
            {joinUrl ? (
              <Button asChild size="sm" className="h-11">
                <a href={joinUrl} target="_blank" rel="noopener noreferrer">
                  <Video aria-hidden="true" />
                  Join
                  <span className="sr-only"> the session (opens in a new tab)</span>
                </a>
              </Button>
            ) : null}
            <Button asChild variant="secondary" size="sm" className="h-11">
              <a href={calendarHref(booking.id)} download>
                <CalendarPlus aria-hidden="true" />
                Add to calendar
              </a>
            </Button>
            {booking.can_change && limits && movesLeft > 0 ? (
              <RescheduleDialog booking={booking} limits={limits} />
            ) : null}
            {booking.can_change ? <CancelDialog booking={booking} limits={limits} /> : null}
          </div>
          {joinUrl ? null : (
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
