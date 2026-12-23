"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-dialog";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Checkbox, Field, fieldDescribedBy, Input, Select } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { formatClockTime } from "@/features/counselling/lib/time";
import { useSingleMutation } from "@/lib/use-single-mutation";

import { plural } from "../format";

import { counsellingKeys, hoursApi, type Scope, type Window } from "./api";
import {
  checkSpan,
  SLOT_MAX,
  SLOT_MIN,
  staffProblem,
  WEEKDAYS,
  windowBody,
  windowSchema,
  type WindowValues,
} from "./rules";

const SLOT_HINT = `Minutes, from ${SLOT_MIN} to ${SLOT_MAX}. The hours must divide exactly into slots.`;

export function describeWindow(window: Window): string {
  return `${formatClockTime(window.start_time)} to ${formatClockTime(window.end_time)}`;
}

function WindowForm({
  scope,
  window,
  weekday,
  onDone,
}: {
  scope: Scope;
  /** The hours being changed; absent when adding. */
  window?: Window;
  weekday: number;
  onDone: () => void;
}) {
  const toast = useToast();
  const client = useQueryClient();
  const {
    register,
    handleSubmit,
    control,
    formState: { errors },
  } = useForm<WindowValues>({
    resolver: zodResolver(windowSchema),
    defaultValues: {
      weekday: String(window?.weekday ?? weekday),
      start_time: window?.start_time ?? "",
      end_time: window && window.end_time !== "24:00" ? window.end_time : "",
      ends_midnight: window?.end_time === "24:00",
      slot_minutes: String(window?.slot_minutes ?? 30),
    },
  });
  const [start, end, midnight, slot] = useWatch({
    control,
    name: ["start_time", "end_time", "ends_midnight", "slot_minutes"],
  });

  const save = useSingleMutation({
    mutationFn: (values: WindowValues) => {
      const body = windowBody(values);
      return window
        ? hoursApi(scope).updateWindow(window.id, body)
        : hoursApi(scope).addWindow(body);
    },
    onSuccess: (saved) => {
      void client.invalidateQueries({ queryKey: counsellingKeys.scope(scope) });
      void client.invalidateQueries({ queryKey: counsellingKeys.trainers });
      toast.success(
        `Saved: ${describeWindow(saved)}, ${plural(saved.slots, "slot")} of ${saved.slot_minutes} minutes.`,
      );
      onDone();
    },
  });

  const span =
    start && (midnight || end) && /^\d{1,3}$/.test(slot.trim())
      ? checkSpan(start, midnight ? "24:00" : end, Number(slot))
      : null;
  const endError = errors.end_time?.message;

  return (
    <form
      noValidate
      onSubmit={(event) => {
        // The dialog sits inside the page's tree; keep the submit to this form.
        event.stopPropagation();
        void handleSubmit((values) => save.mutate(values))(event);
      }}
      className="flex flex-col gap-4"
    >
      {save.isError ? <Alert tone="danger">{staffProblem(save.error)}</Alert> : null}
      <Field id="window-day" label="Day" error={errors.weekday?.message}>
        <Select id="window-day" {...register("weekday")}>
          {WEEKDAYS.map((day) => (
            <option key={day.value} value={day.value}>
              {day.label}
            </option>
          ))}
        </Select>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field id="window-start" label="From" error={errors.start_time?.message}>
          <Input
            id="window-start"
            type="time"
            aria-invalid={errors.start_time ? true : undefined}
            aria-describedby={fieldDescribedBy(
              "window-start",
              undefined,
              errors.start_time?.message,
            )}
            {...register("start_time")}
          />
        </Field>
        <Field id="window-end" label="To" error={endError}>
          <Input
            id="window-end"
            type="time"
            disabled={midnight}
            aria-invalid={endError ? true : undefined}
            aria-describedby={fieldDescribedBy("window-end", undefined, endError)}
            {...register("end_time")}
          />
        </Field>
      </div>
      <Checkbox label="Ends at midnight" {...register("ends_midnight")} />
      <Field
        id="window-slot"
        label="Slot length"
        hint={SLOT_HINT}
        error={errors.slot_minutes?.message}
      >
        <Input
          id="window-slot"
          inputMode="numeric"
          autoComplete="off"
          aria-invalid={errors.slot_minutes ? true : undefined}
          aria-describedby={fieldDescribedBy(
            "window-slot",
            SLOT_HINT,
            errors.slot_minutes?.message,
          )}
          {...register("slot_minutes")}
        />
      </Field>
      <p className="min-h-10 text-sm" role="status">
        {span === null ? (
          <span className="text-muted">Times are India time (IST).</span>
        ) : span.ok ? (
          `This gives ${plural(span.slots, "slot")} of ${Number(slot)} minutes each week.`
        ) : (
          <span className="text-danger font-medium">{span.message}</span>
        )}
      </p>
      <div className="flex justify-end gap-2">
        <DialogClose asChild>
          <Button variant="secondary" disabled={save.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" loading={save.isPending}>
          {window ? "Save hours" : "Add hours"}
        </Button>
      </div>
    </form>
  );
}

function WindowDialog({
  scope,
  window,
  weekday,
  dayLabel,
}: {
  scope: Scope;
  window?: Window;
  weekday: number;
  dayLabel: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {window ? (
          <Button variant="secondary" size="sm" className="h-11">
            <Pencil aria-hidden="true" />
            Edit
            <span className="sr-only">
              {" "}
              {dayLabel} {describeWindow(window)}
            </span>
          </Button>
        ) : (
          <Button variant="ghost" size="sm" className="h-11">
            <Plus aria-hidden="true" />
            Add hours
            <span className="sr-only"> on {dayLabel}</span>
          </Button>
        )}
      </DialogTrigger>
      <DialogContent
        title={window ? "Change weekly hours" : "Add weekly hours"}
        description="Students can book the slots these hours are cut into, every week."
      >
        <WindowForm scope={scope} window={window} weekday={weekday} onDone={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function DeleteWindow({
  scope,
  window,
  dayLabel,
}: {
  scope: Scope;
  window: Window;
  dayLabel: string;
}) {
  const toast = useToast();
  const client = useQueryClient();
  const remove = useSingleMutation({
    mutationFn: () => hoursApi(scope).deleteWindow(window.id),
    onSuccess: () => {
      toast.success("Hours removed. Sessions already booked stay booked.");
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: counsellingKeys.scope(scope) });
      void client.invalidateQueries({ queryKey: counsellingKeys.trainers });
    },
  });
  return (
    <ConfirmButton
      variant="secondary"
      size="sm"
      className="h-11"
      title="Remove these hours?"
      description={`${dayLabel}, ${describeWindow(window)}. Students will no longer see these slots. Sessions already booked are not cancelled.`}
      confirmLabel="Remove hours"
      onConfirm={() => remove.mutateAsync()}
      error={remove.isError ? staffProblem(remove.error) : undefined}
      onOpenChange={(open) => (open ? remove.reset() : undefined)}
    >
      <Trash2 aria-hidden="true" />
      Remove
      <span className="sr-only">
        {" "}
        {dayLabel} {describeWindow(window)}
      </span>
    </ConfirmButton>
  );
}

/** The trainer's weekly hours, day by day. */
export function WeeklyHours({ scope, windows }: { scope: Scope; windows: Window[] }) {
  const total = windows.reduce((sum, w) => sum + w.slots, 0);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted text-sm">
        Hours are in India time (IST) and repeat every week. Each set of hours is cut into slots of
        one length, and the hours must divide exactly into slots: 10:00 am to 1:00 pm gives six
        30-minute slots, but it cannot be cut into 50-minute ones.
      </p>
      <p className="text-sm font-medium" role="status">
        {windows.length === 0
          ? "No weekly hours yet, so students see no times."
          : `${plural(total, "slot")} a week.`}
      </p>
      <ul className="border-border divide-border bg-surface divide-y rounded-lg border">
        {WEEKDAYS.map((day) => {
          const own = windows
            .filter((w) => w.weekday === day.value)
            .sort((a, b) => a.start_time.localeCompare(b.start_time));
          return (
            <li key={day.value} className="flex flex-col gap-2 p-3 sm:p-4">
              <div className="flex items-center justify-between gap-3">
                <h3 className="font-semibold">{day.label}</h3>
                <WindowDialog scope={scope} weekday={day.value} dayLabel={day.label} />
              </div>
              {own.length === 0 ? (
                <p className="text-muted text-sm">No hours.</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {own.map((window) => (
                    <li
                      key={window.id}
                      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2"
                    >
                      <p className="text-sm">
                        <span className="font-medium">{describeWindow(window)}</span>
                        <span className="text-muted">
                          {" "}
                          · {plural(window.slots, "slot")} of {window.slot_minutes} minutes
                        </span>
                      </p>
                      <div className="flex gap-2">
                        <WindowDialog
                          scope={scope}
                          window={window}
                          weekday={day.value}
                          dayLabel={day.label}
                        />
                        <DeleteWindow scope={scope} window={window} dayLabel={day.label} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
