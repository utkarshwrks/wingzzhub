"use client";

import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { cn } from "@/lib/utils";

import { WEEKDAYS, type Heatmap as HeatmapData } from "./grid";

/** An empty day is a small dot; the four filled steps get darker (lighter in the dark theme). */
export const LEVEL_CLASS = [
  "bg-[radial-gradient(circle,var(--border-strong)_2.5px,transparent_3px)]",
  "bg-heat-1",
  "bg-heat-2",
  "bg-heat-3",
  "bg-heat-4",
] as const;

const cellClass = "size-4 rounded-[4px]";

/**
 * The activity grid: a week per column, Monday at the top.
 *
 * It is one stop for the Tab key. Inside it the arrow keys move a day or a
 * week at a time, and each day says its date and what was done. The same
 * words are shown under the grid for the day under the pointer.
 */
export function Heatmap({ data }: { data: HeatmapData }) {
  const { weeks } = data;
  const lastColumn = weeks.length - 1;
  const lastRow = Math.max(
    0,
    (weeks[lastColumn] ?? []).findLastIndex((cell) => cell !== null),
  );
  const [at, setAt] = useState<[number, number]>([lastColumn, lastRow]);
  const [shown, setShown] = useState<string | null>(null);
  const grid = useRef<HTMLDivElement>(null);

  const cellAt = (column: number, row: number) => weeks[column]?.[row] ?? null;

  const move = (column: number, row: number) => {
    const c = Math.max(0, Math.min(lastColumn, column));
    let r = Math.max(0, Math.min(6, row));
    // The current week stops at today.
    while (r > 0 && !cellAt(c, r)) r -= 1;
    if (!cellAt(c, r)) return;
    setAt([c, r]);
    grid.current?.querySelector<HTMLElement>(`[data-at="${c}-${r}"]`)?.focus();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const [c, r] = at;
    const to: Record<string, [number, number]> = {
      ArrowLeft: [c - 1, r],
      ArrowRight: [c + 1, r],
      ArrowUp: [c, r - 1],
      ArrowDown: [c, r + 1],
      Home: [0, r],
      End: [lastColumn, r],
    };
    const target = to[event.key];
    if (!target) return;
    event.preventDefault();
    move(...target);
  };

  const nameFrom = (target: EventTarget) =>
    target instanceof HTMLElement ? (target.getAttribute("aria-label") ?? null) : null;
  const onPointerOver = (event: PointerEvent) => setShown(nameFrom(event.target));

  return (
    <div>
      {/* Reversed, so a narrow screen starts at the most recent weeks. */}
      <div className="flex flex-row-reverse overflow-x-auto pb-2">
        <div
          ref={grid}
          role="grid"
          aria-label="Your activity, day by day. Use the arrow keys to move between days."
          className="grid shrink-0 gap-[3px]"
          style={{
            gridTemplateColumns: `2rem repeat(${weeks.length}, 1rem)`,
            gridTemplateRows: "1.25rem repeat(7, 1rem)",
          }}
          onKeyDown={onKeyDown}
          onPointerOver={onPointerOver}
          onPointerLeave={() => setShown(null)}
          onFocus={(event) => setShown(nameFrom(event.target))}
          onBlur={() => setShown(null)}
        >
          {data.months.map((month) => (
            <span
              key={month.column}
              aria-hidden="true"
              className="text-muted text-xs leading-5 whitespace-nowrap"
              style={{ gridRow: 1, gridColumn: month.column + 2 }}
            >
              {month.label}
            </span>
          ))}
          {WEEKDAYS.map((weekday, row) => (
            <div key={weekday} role="row" className="contents">
              <span
                role="rowheader"
                className={cn("text-muted text-xs leading-4", row % 2 === 1 && "sr-only")}
                style={{ gridRow: row + 2, gridColumn: 1 }}
              >
                {weekday}
              </span>
              {weeks.map((week, column) => {
                const cell = week[row];
                if (!cell) return null;
                return (
                  <span
                    key={cell.date}
                    role="gridcell"
                    aria-label={cell.name}
                    data-at={`${column}-${row}`}
                    tabIndex={at[0] === column && at[1] === row ? 0 : -1}
                    className={cn(cellClass, LEVEL_CLASS[cell.level])}
                    style={{ gridRow: row + 2, gridColumn: column + 2 }}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        {/* Each day already says this itself to a screen reader. */}
        <p aria-hidden="true" className="text-sm font-medium">
          {shown ?? "Select a day to see what you did."}
        </p>
        <p className="text-muted flex items-center gap-1.5 text-xs">
          Less
          {LEVEL_CLASS.map((level) => (
            <span key={level} aria-hidden="true" className={cn(cellClass, level)} />
          ))}
          More
        </p>
      </div>
    </div>
  );
}
