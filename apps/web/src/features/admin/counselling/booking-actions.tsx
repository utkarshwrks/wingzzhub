"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Check, UserX, X } from "lucide-react";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Field, fieldDescribedBy, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import type { BookingStatus } from "@/features/counselling/lib/status";
import { formatSessionTime } from "@/features/counselling/lib/time";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { useSingleMutation } from "@/lib/use-single-mutation";

import { counsellingKeys } from "./api";
import { REASON_MAX, staffProblem } from "./rules";

const REASON_HINT = "The student is told by email, with this reason.";

/** The parts of a booking the action buttons need; both lists have them. */
export interface ActionBooking {
  id: string;
  student_name: string;
  starts_at: string;
  status: BookingStatus;
}

/** What is wrong with a cancellation reason, or null. */
export function reasonProblem(reason: string): string | null {
  const text = reason.trim();
  if (text === "") return "Give a reason. The student is told why.";
  if (text.length > REASON_MAX) return `Keep the reason to ${REASON_MAX} characters or fewer.`;
  return null;
}

/** The booking is no longer what the screen shows: reload the lists. */
const isStale = (error: unknown) =>
  error instanceof ApiError && (error.code === "booking_state" || error.kind === "not_found");

/** Cancelling a session as a trainer or an admin. A reason is required. */
export function CancelBooking({ booking }: { booking: ActionBooking }) {
  const toast = useToast();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const fieldId = `staff-cancel-${booking.id}`;
  const problem = reasonProblem(reason);
  const shown = touched && problem ? problem : undefined;

  const cancel = useSingleMutation({
    mutationFn: () =>
      unwrap(
        api.POST("/api/v1/staff/counselling/bookings/{booking_id}/cancel", {
          params: { path: { booking_id: booking.id } },
          body: { reason: reason.trim() },
        }),
      ),
    onSuccess: () => {
      setOpen(false);
      toast.success(`Session with ${booking.student_name} cancelled. They have been told.`);
      void client.invalidateQueries({ queryKey: counsellingKeys.all });
    },
    onError: (error) => {
      if (!isStale(error)) return;
      setOpen(false);
      toast.error(staffProblem(error));
      void client.invalidateQueries({ queryKey: counsellingKeys.all });
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (cancel.isPending) return;
        setOpen(next);
        if (next) {
          setReason("");
          setTouched(false);
          cancel.reset();
        }
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="secondary"
          size="sm"
          className="h-11"
          aria-label={`Cancel, session with ${booking.student_name}`}
        >
          <X aria-hidden="true" />
          Cancel
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Cancel this session?"
        description={`${booking.student_name}, ${formatSessionTime(booking.starts_at)}. This cannot be undone.`}
      >
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setTouched(true);
            if (problem) {
              document.getElementById(fieldId)?.focus();
              return;
            }
            cancel.mutate();
          }}
          className="flex flex-col gap-4"
        >
          {cancel.isError && !isStale(cancel.error) ? (
            <Alert tone="danger">{staffProblem(cancel.error)}</Alert>
          ) : null}
          <Field id={fieldId} label="Reason" hint={REASON_HINT} error={shown}>
            <Textarea
              id={fieldId}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              onBlur={() => setTouched(true)}
              rows={3}
              className="min-h-20"
              required
              aria-invalid={shown ? true : undefined}
              aria-describedby={fieldDescribedBy(fieldId, REASON_HINT, shown)}
            />
          </Field>
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button variant="secondary" disabled={cancel.isPending}>
                Keep session
              </Button>
            </DialogClose>
            <Button type="submit" variant="danger" loading={cancel.isPending}>
              Cancel session
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * After a session has started: record that it happened, or that the student
 * did not come. Either can be corrected to the other afterwards.
 */
export function OutcomeButtons({ booking }: { booking: ActionBooking }) {
  const toast = useToast();
  const client = useQueryClient();
  const set = useSingleMutation({
    mutationFn: (status: "completed" | "no_show") =>
      unwrap(
        api.POST("/api/v1/staff/counselling/bookings/{booking_id}/outcome", {
          params: { path: { booking_id: booking.id } },
          body: { status },
        }),
      ),
    onSuccess: (state) => {
      toast.success(
        state.status === "completed"
          ? `Marked as completed: ${booking.student_name}.`
          : `Marked as a no-show: ${booking.student_name} did not come.`,
      );
    },
    onError: (error) => toast.error(staffProblem(error)),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: counsellingKeys.all });
    },
  });
  const pending = (status: string) => set.isPending && set.variables === status;

  return (
    <>
      {booking.status === "completed" ? null : (
        <Button
          variant="secondary"
          size="sm"
          className="h-11"
          loading={pending("completed")}
          disabled={set.isPending}
          aria-label={`${booking.status === "no_show" ? "Change to completed" : "Mark completed"}, session with ${booking.student_name}`}
          onClick={() => set.mutate("completed")}
        >
          <Check aria-hidden="true" />
          {booking.status === "no_show" ? "Change to completed" : "Mark completed"}
        </Button>
      )}
      {booking.status === "no_show" ? null : (
        <Button
          variant="secondary"
          size="sm"
          className="h-11"
          loading={pending("no_show")}
          disabled={set.isPending}
          aria-label={`${booking.status === "completed" ? "Change to no-show" : "No-show"}, session with ${booking.student_name}`}
          onClick={() => set.mutate("no_show")}
        >
          <UserX aria-hidden="true" />
          {booking.status === "completed" ? "Change to no-show" : "No-show"}
        </Button>
      )}
    </>
  );
}

/** The buttons for one booking, by its status and whether it has started. */
export function BookingActions({
  booking,
  now,
  outcomes = true,
}: {
  booking: ActionBooking;
  now: number;
  /** The admin list of every booking only cancels; outcomes belong to the trainer's list. */
  outcomes?: boolean;
}) {
  if (booking.status === "cancelled") return null;
  const started = new Date(booking.starts_at).getTime() <= now;
  if (!outcomes) return booking.status === "booked" ? <CancelBooking booking={booking} /> : null;
  if (booking.status === "booked" && !started) return <CancelBooking booking={booking} />;
  return <OutcomeButtons booking={booking} />;
}
