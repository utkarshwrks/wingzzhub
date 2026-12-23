"use client";

import { useQuery } from "@tanstack/react-query";
import { CalendarX } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/field";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState, Skeleton } from "@/components/ui/state";
import { cn } from "@/lib/utils";

import {
  bookingDays,
  calendarDayParts,
  formatCalendarDay,
  formatIndiaTime,
  groupByIndiaDate,
  groupByPartOfDay,
  indiaToday,
  PART_OF_DAY_LABEL,
  uniqueByStart,
} from "./lib/time";
import { useNow } from "./lib/use-now";
import { counsellingKeys, fetchSlots, type Slot, type Trainer } from "./queries";
import type { SlotSeed } from "./seed";

const sameSlot = (a: Slot | null, b: Slot) =>
  a !== null && a.trainer_id === b.trainer_id && a.starts_at === b.starts_at;

/** "Today 23 Dec, 4 open times": the day button's words, then how many times are open. */
export function dayButtonName(date: string, today: string, count: number): string {
  const parts = calendarDayParts(date);
  const shown = `${date === today ? "Today" : parts.weekday} ${parts.day} ${parts.month}`;
  const open = count === 0 ? "no open times" : `${count} open ${count === 1 ? "time" : "times"}`;
  return `${shown}, ${open}`;
}

function PickerSkeleton() {
  return (
    <div role="status" aria-label="Loading open times" className="flex flex-col gap-4">
      <div className="flex gap-2 overflow-hidden">
        {Array.from({ length: 7 }, (_, index) => (
          <Skeleton key={index} className="h-[4.5rem] w-16 shrink-0" />
        ))}
      </div>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {Array.from({ length: 8 }, (_, index) => (
          <Skeleton key={index} className="h-12" />
        ))}
      </div>
    </div>
  );
}

/**
 * Choosing a time: an optional trainer choice, a strip of days up to the
 * booking horizon, and that day's open slots as large buttons under Morning,
 * Afternoon and Evening. Used for a new booking and for moving one.
 *
 * Days and times are India days and India times, whatever the device says.
 */
export function SlotPicker({
  idPrefix,
  trainers,
  trainerId,
  onTrainerChange,
  horizonDays,
  selected,
  onSelect,
  initial,
}: {
  idPrefix: string;
  /** Given for a new booking: the student may pick a trainer or "Any trainer". */
  trainers?: Trainer[];
  /** The trainer whose slots are shown; null means any trainer. */
  trainerId: string | null;
  onTrainerChange?: (trainerId: string | null) => void;
  horizonDays: number;
  selected: Slot | null;
  onSelect: (slot: Slot | null) => void;
  /**
   * The open times the server sent with the page. Used only while this
   * picker is showing exactly what was asked for then: any trainer, the same
   * day, the same number of days ahead.
   */
  initial?: SlotSeed;
}) {
  const today = indiaToday(useNow(30_000, initial?.now));
  const [chosenDay, setChosenDay] = useState<string | null>(null);
  // When this picker opened: what the server sent is that old, and no older.
  const [openedAt] = useState(() => Date.now());
  const seeded =
    initial !== undefined &&
    trainerId === null &&
    initial.today === today &&
    initial.horizonDays === horizonDays;

  const slots = useQuery({
    queryKey: counsellingKeys.slotsFor(trainerId, today, horizonDays),
    queryFn: () => fetchSlots(trainerId, today, horizonDays),
    staleTime: 15_000,
    initialData: seeded ? initial.slots : undefined,
    initialDataUpdatedAt: openedAt,
  });

  const days = bookingDays(today, horizonDays);

  return (
    <div className="flex flex-col gap-4">
      {trainers && onTrainerChange ? (
        <div className="flex flex-col gap-1.5 sm:max-w-sm">
          <label htmlFor={`${idPrefix}-trainer`} className="text-sm font-medium">
            Trainer
          </label>
          <Select
            id={`${idPrefix}-trainer`}
            value={trainerId ?? ""}
            onChange={(event) => {
              onSelect(null);
              onTrainerChange(event.target.value || null);
            }}
          >
            <option value="">Any trainer</option>
            {trainers.map((trainer) => (
              <option key={trainer.trainer_id} value={trainer.trainer_id}>
                {trainer.trainer_name}
              </option>
            ))}
          </Select>
        </div>
      ) : null}

      <QueryState
        query={slots}
        what="list of open times"
        loading={<PickerSkeleton />}
        isEmpty={(data) => data.length === 0}
        empty={
          <EmptyState
            icon={<CalendarX aria-hidden="true" />}
            title={
              horizonDays <= 7
                ? "No open times this week"
                : `No open times in the next ${horizonDays} days`
            }
            description={
              trainerId && trainers
                ? "Try another trainer or “Any trainer”, or look again later."
                : "Every time is taken for now. Please look again later."
            }
            action={
              <Button
                variant="secondary"
                onClick={() => void slots.refetch()}
                loading={slots.isRefetching}
              >
                Look again
              </Button>
            }
          />
        }
      >
        {(data) => {
          const byDay = groupByIndiaDate(trainerId ? data : uniqueByStart(data));
          const day =
            chosenDay && days.includes(chosenDay) && byDay.has(chosenDay)
              ? chosenDay
              : (days.find((d) => byDay.has(d)) ?? days[0]!);
          const groups = groupByPartOfDay(byDay.get(day) ?? []);
          return (
            <div className="flex flex-col gap-4" aria-busy={slots.isFetching || undefined}>
              <div
                role="group"
                aria-label="Day"
                className="-mx-1 flex gap-2 overflow-x-auto px-1 py-1"
              >
                {days.map((date) => {
                  const parts = calendarDayParts(date);
                  const count = byDay.get(date)?.length ?? 0;
                  const active = date === day;
                  return (
                    <button
                      key={date}
                      type="button"
                      disabled={count === 0}
                      aria-pressed={active}
                      // Starts with exactly what the button shows, so someone who
                      // speaks the visible words to voice control reaches it.
                      aria-label={dayButtonName(date, today, count)}
                      onClick={() => {
                        setChosenDay(date);
                        if (selected) onSelect(null);
                      }}
                      className={cn(
                        "border-border-strong bg-surface flex h-[4.5rem] w-16 shrink-0 flex-col items-center justify-center rounded-md border text-sm",
                        "disabled:border-border disabled:text-muted disabled:cursor-not-allowed disabled:opacity-60",
                        active
                          ? "border-primary bg-primary text-on-primary"
                          : "enabled:hover:bg-surface-2",
                      )}
                    >
                      <span className="text-xs">{date === today ? "Today" : parts.weekday}</span>
                      <span className="text-lg leading-tight font-semibold">{parts.day}</span>
                      <span className="text-xs">{parts.month}</span>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-col gap-4">
                <p className="text-sm font-medium" aria-live="polite">
                  Open times on {formatCalendarDay(day)}
                </p>
                {groups.map((group) => (
                  <div
                    key={group.part}
                    role="group"
                    aria-labelledby={`${idPrefix}-${group.part}`}
                    className="flex flex-col gap-2"
                  >
                    <h3 id={`${idPrefix}-${group.part}`} className="text-muted text-sm font-medium">
                      {PART_OF_DAY_LABEL[group.part]}
                    </h3>
                    <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                      {group.slots.map((slot) => {
                        const active = sameSlot(selected, slot);
                        return (
                          <button
                            key={`${slot.trainer_id}-${slot.starts_at}`}
                            type="button"
                            aria-pressed={active}
                            onClick={() => onSelect(active ? null : slot)}
                            className={cn(
                              "border-border-strong bg-surface h-12 rounded-md border px-2 text-base font-medium tabular-nums",
                              active
                                ? "border-primary bg-primary text-on-primary"
                                : "hover:bg-surface-2",
                            )}
                          >
                            {formatIndiaTime(slot.starts_at)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        }}
      </QueryState>
    </div>
  );
}
