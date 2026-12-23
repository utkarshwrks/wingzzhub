import { useId } from "react";

import { cn } from "@/lib/utils";

import type { Dashboard } from "./grid";
import { weekBars } from "./grid";

const SLOT = 40;
const BAR = 22;
const HEIGHT = 100;

/**
 * Eight weeks as stacked bars. The three kinds differ in more than hue:
 * lessons are solid, quizzes are striped and practice is an outline. The same
 * numbers are in a table for screen readers.
 */
export function WeeklyChart({ weekly }: { weekly: Dashboard["weekly"] }) {
  const stripes = useId();
  const { bars, max } = weekBars(weekly);
  const scale = (n: number) => (n / max) * (HEIGHT - 4);

  return (
    <div>
      <ul className="text-muted mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        <li className="flex items-center gap-1.5">
          <span aria-hidden="true" className="bg-data size-3 rounded-[3px]" /> Lessons
        </li>
        <li className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="border-accent size-3 rounded-[3px] border bg-[repeating-linear-gradient(45deg,var(--accent)_0_2px,transparent_2px_4px)]"
          />{" "}
          Quizzes
        </li>
        <li className="flex items-center gap-1.5">
          <span aria-hidden="true" className="border-border-strong size-3 rounded-[3px] border" />{" "}
          Practice
        </li>
      </ul>

      <svg
        aria-hidden="true"
        viewBox={`0 0 ${bars.length * SLOT} ${HEIGHT}`}
        preserveAspectRatio="none"
        className="border-border h-36 w-full border-b"
      >
        <defs>
          <pattern id={stripes} width="6" height="6" patternUnits="userSpaceOnUse">
            <path d="M-1 7 7 -1M-1 1 1 -1M5 7 7 5" className="stroke-accent" strokeWidth="2" />
          </pattern>
        </defs>
        {bars.map((bar, i) => {
          const x = i * SLOT + (SLOT - BAR) / 2;
          const lessons = scale(bar.lessons);
          const quizzes = scale(bar.quizzes);
          const practice = scale(bar.practice);
          return (
            <g key={bar.label}>
              {bar.lessons ? (
                <rect
                  x={x}
                  y={HEIGHT - lessons}
                  width={BAR}
                  height={lessons}
                  className="fill-data"
                />
              ) : null}
              {bar.quizzes ? (
                <rect
                  x={x + 0.5}
                  y={HEIGHT - lessons - quizzes}
                  width={BAR - 1}
                  height={quizzes}
                  fill={`url(#${stripes})`}
                  className="stroke-accent"
                  strokeWidth="1"
                  vectorEffect="non-scaling-stroke"
                />
              ) : null}
              {bar.practice ? (
                <rect
                  x={x + 0.5}
                  y={HEIGHT - lessons - quizzes - practice}
                  width={BAR - 1}
                  height={practice}
                  className="fill-surface-2 stroke-border-strong"
                  strokeWidth="1"
                  vectorEffect="non-scaling-stroke"
                />
              ) : null}
            </g>
          );
        })}
      </svg>
      <ol
        aria-hidden="true"
        className="mt-1.5 grid text-center"
        style={{ gridTemplateColumns: `repeat(${bars.length}, minmax(0, 1fr))` }}
      >
        {bars.map((bar, i) => (
          <li key={bar.label} className="text-xs leading-tight">
            <span className="block font-semibold tabular-nums">{bar.total}</span>
            {/* Every other date, ending on this week, so they never run together. */}
            <span className={cn("text-muted whitespace-nowrap", i % 2 === 0 && "invisible")}>
              {bar.label}
            </span>
          </li>
        ))}
      </ol>

      <div className="sr-only">
        <table>
          <caption>Lessons, quizzes and practice questions in each of the last eight weeks</caption>
          <thead>
            <tr>
              <th scope="col">Week starting</th>
              <th scope="col">Lessons</th>
              <th scope="col">Quizzes</th>
              <th scope="col">Practice questions</th>
            </tr>
          </thead>
          <tbody>
            {bars.map((bar) => (
              <tr key={bar.label}>
                <th scope="row">{bar.label}</th>
                <td>{bar.lessons}</td>
                <td>{bar.quizzes}</td>
                <td>{bar.practice}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
