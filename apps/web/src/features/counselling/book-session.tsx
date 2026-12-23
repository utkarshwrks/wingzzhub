"use client";

import { useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, UserRoundX } from "lucide-react";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { dialogIntent, LazyDialog } from "@/components/ui/lazy-dialog";
import { Field, fieldDescribedBy, Textarea } from "@/components/ui/field";
import { EmptyState } from "@/components/ui/state";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { useCooldown } from "@/lib/use-cooldown";
import { useSingleMutation } from "@/lib/use-single-mutation";

import { leaveIfDeviceError } from "../home/access";

import { formatIndiaTimeRange, formatSessionTime } from "./lib/time";
import { freshBookingProblem, type BookingLimits } from "./problems";
import { counsellingKeys, type Slot, type Trainer } from "./queries";
import type { SlotSeed } from "./seed";
import { SlotPicker } from "./slot-picker";

export const TOPIC_MAX = 500;
const TOPIC_HINT = "A line about what you want to talk about helps the trainer prepare.";

const sessions = (count: number) => `${count} ${count === 1 ? "session" : "sessions"}`;

/**
 * Booking a session: pick a trainer and a time, add a topic, then confirm.
 *
 * Each time the confirm step opens it gets a new Idempotency-Key, and every
 * try from that step sends the same one, so a retry after a timeout can never
 * book twice. A second tap on Confirm while the first request is on its way
 * sends nothing.
 */
export function BookSession({
  limits,
  trainers,
  initialSlots,
}: {
  limits: BookingLimits;
  trainers: Trainer[];
  /** The open times the server sent with the page, if it could. */
  initialSlots?: SlotSeed;
}) {
  const toast = useToast();
  const client = useQueryClient();
  const cooldown = useCooldown();
  const [trainerId, setTrainerId] = useState<string | null>(null);
  const [slot, setSlot] = useState<Slot | null>(null);
  const [topic, setTopic] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const book = useSingleMutation({
    mutationFn: (chosen: Slot) =>
      unwrap(
        api.POST("/api/v1/counselling/bookings", {
          params: { header: { "Idempotency-Key": idempotencyKey } },
          body: { trainer_id: chosen.trainer_id, starts_at: chosen.starts_at, topic: topic.trim() },
        }),
      ),
    onSuccess: (booking) => {
      setConfirming(false);
      setSlot(null);
      setTopic("");
      setNotice(null);
      toast.success(
        `Booked: ${formatSessionTime(booking.starts_at)} with ${booking.trainer_name}.`,
      );
      void client.invalidateQueries({ queryKey: counsellingKeys.all });
    },
    onError: async (error) => {
      if (leaveIfDeviceError(error)) return;
      // A limit or cut-off refusal is worded with the numbers as they are now.
      const problem = await freshBookingProblem(client, error);
      if (problem.retryable) {
        // Stay on the confirm step: trying again sends the same key.
        setDialogError(problem.message);
        if (problem.retryAfter) cooldown.start(problem.retryAfter);
        return;
      }
      setConfirming(false);
      setNotice(problem.message);
      if (problem.slotGone) {
        setSlot(null);
        void client.invalidateQueries({ queryKey: counsellingKeys.slots });
      }
      if (problem.limitsChanged) {
        void client.invalidateQueries({ queryKey: counsellingKeys.bookings });
      }
    },
  });

  if (limits.upcoming >= limits.max_upcoming) {
    return (
      <Alert tone="info" live={false} title="You cannot book another session yet">
        You have {sessions(limits.upcoming)} booked, and {limits.max_upcoming} is the most you can
        have at one time. Attend or cancel one, then book again.
      </Alert>
    );
  }
  if (trainers.length === 0) {
    return (
      <EmptyState
        icon={<UserRoundX aria-hidden="true" />}
        title="No trainer is taking bookings right now"
        description="Please look again later, or ask WINGZ Academy when sessions will open."
      />
    );
  }

  const topicError =
    topic.length > TOPIC_MAX ? `Keep the topic to ${TOPIC_MAX} characters or fewer.` : undefined;
  const bio = trainers.find((t) => t.trainer_id === trainerId)?.bio.trim();

  function closeConfirm(open: boolean) {
    if (!open && !book.isPending) setConfirming(false);
  }

  function openConfirm() {
    setIdempotencyKey(crypto.randomUUID());
    setDialogError(null);
    setConfirming(true);
  }

  return (
    <div className="flex flex-col gap-5">
      <p className="text-muted text-sm">
        You have {limits.upcoming} of {sessions(limits.max_upcoming)} booked. You can book up to{" "}
        {sessions(limits.max_per_week)} in one week.
      </p>
      {notice ? <Alert tone="danger">{notice}</Alert> : null}

      <SlotPicker
        idPrefix="book"
        trainers={trainers}
        trainerId={trainerId}
        onTrainerChange={setTrainerId}
        horizonDays={limits.horizon_days}
        initial={initialSlots}
        selected={slot}
        onSelect={(next) => {
          setSlot(next);
          if (next) setNotice(null);
        }}
      />
      {bio ? <p className="text-muted text-sm break-words whitespace-pre-wrap">{bio}</p> : null}

      <Field id="book-topic" label="Topic" optional hint={TOPIC_HINT} error={topicError}>
        <Textarea
          id="book-topic"
          value={topic}
          onChange={(event) => setTopic(event.target.value)}
          rows={3}
          className="min-h-20"
          aria-invalid={topicError ? true : undefined}
          aria-describedby={fieldDescribedBy("book-topic", TOPIC_HINT, topicError)}
        />
      </Field>

      <div className="flex flex-wrap items-center gap-3">
        <Button {...dialogIntent} onClick={openConfirm} disabled={!slot || Boolean(topicError)}>
          <CalendarPlus aria-hidden="true" />
          Review and book
        </Button>
        <p className="text-muted text-sm" role="status">
          {slot
            ? `${formatSessionTime(slot.starts_at)} with ${slot.trainer_name}`
            : "Pick a day and a time first."}
        </p>
      </div>

      <LazyDialog open={confirming} onOpenChange={closeConfirm}>
        {({ DialogClose, DialogContent }) =>
          slot ? (
            <DialogContent
              title="Book this session?"
              description="Check the time. It is shown in India time (IST)."
            >
              {dialogError ? (
                <Alert tone="danger" className="mb-4">
                  {dialogError}
                </Alert>
              ) : null}
              <dl className="mb-5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                <dt className="text-muted">When</dt>
                <dd className="font-semibold">
                  {formatSessionTime(slot.starts_at)}
                  <span className="text-muted block font-normal">
                    {formatIndiaTimeRange(slot.starts_at, slot.ends_at)}
                  </span>
                </dd>
                <dt className="text-muted">Trainer</dt>
                <dd className="break-words">{slot.trainer_name}</dd>
                <dt className="text-muted">Topic</dt>
                <dd className="break-words whitespace-pre-wrap">{topic.trim() || "Not given"}</dd>
              </dl>
              <div className="flex justify-end gap-2">
                <DialogClose asChild>
                  <Button variant="secondary" disabled={book.isPending}>
                    Back
                  </Button>
                </DialogClose>
                <Button
                  loading={book.isPending}
                  disabled={cooldown.active}
                  onClick={() => book.mutate(slot)}
                >
                  Confirm booking
                </Button>
              </div>
            </DialogContent>
          ) : null
        }
      </LazyDialog>
    </div>
  );
}
