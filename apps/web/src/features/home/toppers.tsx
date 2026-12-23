import { Trophy } from "lucide-react";
import Link from "next/link";

import type { components } from "@/lib/api/schema";

import { formatDuration, LEVEL_LABEL } from "./format";

type QuizToppers = components["schemas"]["QuizToppers"];

/** Last week's toppers, per quiz. Renders nothing when there are none. */
export function Toppers({ quizzes }: { quizzes: QuizToppers[] }) {
  const withToppers = quizzes.filter((q) => q.toppers.length > 0);
  if (withToppers.length === 0) return null;
  return (
    <section aria-labelledby="toppers">
      <h2 id="toppers" className="mb-3 flex items-center gap-2 text-xl font-semibold">
        <Trophy className="text-accent size-5" aria-hidden="true" />
        Last week&apos;s toppers
      </h2>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {withToppers.map((quiz) => (
          <li
            key={quiz.quiz_id}
            className="border-border bg-surface shadow-card rounded-xl border p-4 sm:p-5"
          >
            <h3 className="text-lg leading-snug font-bold break-words">{quiz.quiz_title}</h3>
            <p className="text-muted text-sm">
              {quiz.course_title}
              {quiz.level ? ` · ${LEVEL_LABEL[quiz.level]}` : ""}
            </p>
            <ol className="mt-3 flex flex-col gap-1.5">
              {quiz.toppers.map((topper) => (
                <li
                  key={`${topper.rank}-${topper.display_name}-${topper.time_seconds}`}
                  className="flex items-baseline gap-3 text-sm"
                >
                  <span className="bg-accent-soft text-on-accent-soft flex size-6 shrink-0 items-center justify-center self-center rounded-full text-xs font-bold tabular-nums">
                    {topper.rank}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-medium">{topper.display_name}</span>
                  <span className="shrink-0 tabular-nums">
                    {topper.score} / {topper.total}
                  </span>
                  <span className="text-muted w-20 shrink-0 text-right tabular-nums">
                    {formatDuration(topper.time_seconds)}
                  </span>
                </li>
              ))}
            </ol>
            <Link
              href={`/leaderboard?quiz=${quiz.quiz_id}`}
              aria-label={`Full leaderboard: ${quiz.quiz_title}`}
              className="text-accent mt-2 inline-flex min-h-11 items-center text-sm font-semibold underline-offset-4 hover:underline"
            >
              Full leaderboard
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
