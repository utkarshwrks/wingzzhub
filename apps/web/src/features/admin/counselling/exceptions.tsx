"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-dialog";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Checkbox, Field, fieldDescribedBy, Input, Select } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import {
  addDays,
  formatCalendarDay,
  formatClockTime,
  indiaToday,
} from "@/features/counselling/lib/time";
import { useSingleMutation } from "@/lib/use-single-mutation";

import { counsellingKeys, hoursApi, type AvailabilityException, type Scope } from "./api";
import {
  bookedWarning,
  EXCEPTION_DAYS_AHEAD,
  exceptionBody,
  exceptionSchema,
  SLOT_MAX,
  SLOT_MIN,
  staffProblem,
  type ExceptionValues,
} from "./rules";

const KIND = {
  unavailable: { label: "Time off", tone: "warning" },
  extra: { label: "Extra hours", tone: "success" },
} as const;

const SLOT_HINT = `Minutes, from ${SLOT_MIN} to ${SLOT_MAX}. The hours must divide exactly into slots.`;
const NOTE_HINT = "Only you and the academy see this.";

/** Where this scope's booked sessions are cancelled from. */
const sessionsPlace = (scope: Scope) => (scope.kind === "self" ? "My sessions" : "All bookings");

export function describeException(entry: AvailabilityException): string {
  const when =
    entry.start_time && entry.end_time
      ? `${formatClockTime(entry.start_time)} to ${formatClockTime(entry.end_time)}`
      : "All day";
  return `${formatCalendarDay(entry.on_date)} ${entry.on_date.slice(0, 4)}, ${when}`;
}

function ExceptionForm({
  scope,
  entry,
  onDone,
}: {
  scope: Scope;
  entry?: AvailabilityException;
  onDone: () => void;
}) {
  const toast = useToast();
  const client = useQueryClient();
  const [today] = useState(() => indiaToday());
  const schema = useMemo(() => exceptionSchema(today), [today]);
  const {
    register,
    handleSubmit,
    control,
    formState: { errors },
  } = useForm<ExceptionValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      on_date: entry?.on_date ?? "",
      kind: entry?.kind ?? "unavailable",
      whole_day: entry ? entry.start_time === null : true,
      start_time: entry?.start_time ?? "",
      end_time: entry?.end_time && entry.end_time !== "24:00" ? entry.end_time : "",
      ends_midnight: entry?.end_time === "24:00",
      slot_minutes: String(entry?.slot_minutes ?? 30),
      note: entry?.note ?? "",
    },
  });
  const [kind, wholeDay, midnight] = useWatch({
    control,
    name: ["kind", "whole_day", "ends_midnight"],
  });
  const timed = kind === "extra" || !wholeDay;

  const save = useSingleMutation({
    mutationFn: (values: ExceptionValues) => {
      const body = exceptionBody(values);
      return entry
        ? hoursApi(scope).updateException(entry.id, body)
        : hoursApi(scope).addException(body);
    },
    onSuccess: (saved) => {
      void client.invalidateQueries({ queryKey: counsellingKeys.exceptions(scope) });
      const warning = bookedWarning(saved.booked_sessions, sessionsPlace(scope));
      if (warning) toast.error(warning);
      else toast.success(saved.kind === "extra" ? "Extra hours saved." : "Time off saved.");
      onDone();
    },
  });

  const noteError = errors.note?.message;
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.stopPropagation();
        void handleSubmit((values) => save.mutate(values))(event);
      }}
      className="flex flex-col gap-4"
    >
      {save.isError ? <Alert tone="danger">{staffProblem(save.error)}</Alert> : null}
      <Field id="exception-kind" label="What is it?">
        <Select id="exception-kind" {...register("kind")}>
          <option value="unavailable">Time off (no bookings)</option>
          <option value="extra">Extra hours (more slots that day)</option>
        </Select>
      </Field>
      <Field id="exception-date" label="Date" error={errors.on_date?.message}>
        <Input
          id="exception-date"
          type="date"
          min={today}
          max={addDays(today, EXCEPTION_DAYS_AHEAD)}
          aria-invalid={errors.on_date ? true : undefined}
          aria-describedby={fieldDescribedBy("exception-date", undefined, errors.on_date?.message)}
          {...register("on_date")}
        />
      </Field>
      {kind === "unavailable" ? (
        <Checkbox
          label="The whole day"
          description="Untick to take off only part of the day."
          {...register("whole_day")}
        />
      ) : null}
      {timed ? (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Field id="exception-start" label="From" error={errors.start_time?.message}>
              <Input
                id="exception-start"
                type="time"
                aria-invalid={errors.start_time ? true : undefined}
                aria-describedby={fieldDescribedBy(
                  "exception-start",
                  undefined,
                  errors.start_time?.message,
                )}
                {...register("start_time")}
              />
            </Field>
            <Field id="exception-end" label="To" error={errors.end_time?.message}>
              <Input
                id="exception-end"
                type="time"
                disabled={midnight}
                aria-invalid={errors.end_time ? true : undefined}
                aria-describedby={fieldDescribedBy(
                  "exception-end",
                  undefined,
                  errors.end_time?.message,
                )}
                {...register("end_time")}
              />
            </Field>
          </div>
          <Checkbox label="Ends at midnight" {...register("ends_midnight")} />
        </>
      ) : null}
      {kind === "extra" ? (
        <Field
          id="exception-slot"
          label="Slot length"
          hint={SLOT_HINT}
          error={errors.slot_minutes?.message}
        >
          <Input
            id="exception-slot"
            inputMode="numeric"
            autoComplete="off"
            aria-invalid={errors.slot_minutes ? true : undefined}
            aria-describedby={fieldDescribedBy(
              "exception-slot",
              SLOT_HINT,
              errors.slot_minutes?.message,
            )}
            {...register("slot_minutes")}
          />
        </Field>
      ) : null}
      <Field id="exception-note" label="Note" optional hint={NOTE_HINT} error={noteError}>
        <Input
          id="exception-note"
          autoComplete="off"
          aria-invalid={noteError ? true : undefined}
          aria-describedby={fieldDescribedBy("exception-note", NOTE_HINT, noteError)}
          {...register("note")}
        />
      </Field>
      {kind === "unavailable" ? (
        <p className="text-muted text-sm">
          Time off hides your open slots. It does not cancel sessions that are already booked.
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <DialogClose asChild>
          <Button variant="secondary" disabled={save.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" loading={save.isPending}>
          Save
        </Button>
      </div>
    </form>
  );
}

function ExceptionDialog({ scope, entry }: { scope: Scope; entry?: AvailabilityException }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {entry ? (
          <Button variant="secondary" size="sm" className="h-11">
            <Pencil aria-hidden="true" />
            Edit
            <span className="sr-only"> {describeException(entry)}</span>
          </Button>
        ) : (
          <Button variant="secondary">
            <Plus aria-hidden="true" />
            Add time off or extra hours
          </Button>
        )}
      </DialogTrigger>
      <DialogContent
        title={entry ? "Change this entry" : "Time off or extra hours"}
        description="For one date. Times are India time (IST)."
      >
        <ExceptionForm scope={scope} entry={entry} onDone={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function DeleteException({ scope, entry }: { scope: Scope; entry: AvailabilityException }) {
  const toast = useToast();
  const client = useQueryClient();
  const remove = useSingleMutation({
    mutationFn: () => hoursApi(scope).deleteException(entry.id),
    onSuccess: () => toast.success("Removed."),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: counsellingKeys.exceptions(scope) });
    },
  });
  return (
    <ConfirmButton
      variant="secondary"
      size="sm"
      className="h-11"
      title={entry.kind === "extra" ? "Remove these extra hours?" : "Remove this time off?"}
      description={`${describeException(entry)}. ${
        entry.kind === "extra"
          ? "Students will no longer see these slots. Sessions already booked are not cancelled."
          : "Your usual hours apply again on that date."
      }`}
      confirmLabel="Remove"
      onConfirm={() => remove.mutateAsync()}
      error={remove.isError ? staffProblem(remove.error) : undefined}
      onOpenChange={(open) => (open ? remove.reset() : undefined)}
    >
      <Trash2 aria-hidden="true" />
      Remove
      <span className="sr-only"> {describeException(entry)}</span>
    </ConfirmButton>
  );
}

/** Time off and extra hours on single dates, from today on. */
export function Exceptions({ scope, entries }: { scope: Scope; entries: AvailabilityException[] }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted text-sm">
        Use time off for a day or part of a day you cannot take sessions, and extra hours to open
        more slots on one date.
      </p>
      <div>
        <ExceptionDialog scope={scope} />
      </div>
      {entries.length === 0 ? (
        <p className="text-muted text-sm">Nothing set. Your weekly hours apply on every date.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {entries.map((entry) => {
            const warning =
              entry.kind === "unavailable"
                ? bookedWarning(entry.booked_sessions, sessionsPlace(scope))
                : null;
            return (
              <li key={entry.id} className="border-border bg-surface rounded-lg border p-4">
                <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                  <h3 className="font-semibold">{describeException(entry)}</h3>
                  <Badge tone={KIND[entry.kind].tone}>{KIND[entry.kind].label}</Badge>
                </div>
                {entry.kind === "extra" && entry.slot_minutes ? (
                  <p className="text-muted mt-1 text-sm">Slots of {entry.slot_minutes} minutes</p>
                ) : null}
                {entry.note ? (
                  <p className="mt-1 text-sm break-words whitespace-pre-wrap">{entry.note}</p>
                ) : null}
                {warning ? (
                  <Alert tone="warning" live={false} className="mt-3">
                    {warning}
                  </Alert>
                ) : null}
                <div className="mt-3 flex flex-wrap gap-2">
                  <ExceptionDialog scope={scope} entry={entry} />
                  <DeleteException scope={scope} entry={entry} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
