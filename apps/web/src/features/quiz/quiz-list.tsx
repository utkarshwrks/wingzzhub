import { ClipboardCheck } from "lucide-react";
import Link from "next/link";

import { Badge, type BadgeProps } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/state";
import type { components } from "@/lib/api/schema";

import { formatDateTime, formatDuration, LEVEL_LABEL } from "../home/format";

type QuizListItem = components["schemas"]["QuizListItem"];
type Status = QuizListItem["status"];

/** Labels for the status the server worked out. Nothing is decided here. */
export const QUIZ_STATUS: Record<Status, { label: string; tone: BadgeProps["tone"] }> = {
  upcoming: { label: "Upcoming", tone: "info" },
  live: { label: "Live now", tone: "success" },
  in_progress: { label: "In progress", tone: "warning" },
  submitted: { label: "Submitted", tone: "neutral" },
  time_over: { label: "Time over", tone: "neutral" },
  closed: { label: "Closed", tone: "neutral" },
};

function QuizAction({ quiz }: { quiz: QuizListItem }) {
  const primary = buttonVariants({ variant: "primary", block: true });
  const secondary = buttonVariants({ variant: "secondary", block: true });
  // One name, written whole ("Start quiz: Grammar"): hidden text beside the
  // label is read with a gap before the colon.
  const named = (label: string) => `${label}: ${quiz.title}`;
  switch (quiz.status) {
    case "live":
      return (
        <Link href={`/quizzes/${quiz.id}`} className={primary} aria-label={named("Start quiz")}>
          Start quiz
        </Link>
      );
    case "in_progress":
      return (
        <Link href={`/quizzes/${quiz.id}`} className={primary} aria-label={named("Continue quiz")}>
          Continue quiz
        </Link>
      );
    case "submitted":
    case "time_over":
      return (
        <Link
          href={`/quizzes/${quiz.id}/result`}
          className={secondary}
          aria-label={named("View result")}
        >
          View result
        </Link>
      );
    case "upcoming":
      return <p className="text-muted text-sm">Opens {formatDateTime(quiz.starts_at)}</p>;
    case "closed":
      return <p className="text-muted text-sm">This quiz closed before you started it.</p>;
  }
}

function QuizFacts({ quiz }: { quiz: QuizListItem }) {
  const facts: [string, string][] = [["Time allowed", `${quiz.duration_minutes} min`]];
  if (quiz.question_count !== null) facts.push(["Questions", String(quiz.question_count)]);
  if (quiz.status === "upcoming" || quiz.status === "live" || quiz.status === "in_progress") {
    facts.push(["Closes", formatDateTime(quiz.ends_at)]);
  }
  if (quiz.status === "in_progress" && quiz.remaining_seconds !== null) {
    facts.push(["Your time left", `about ${formatDuration(quiz.remaining_seconds)}`]);
  }
  if (quiz.score !== null && quiz.total !== null) {
    facts.push(["Your score", `${quiz.score} / ${quiz.total}`]);
  }
  if (quiz.time_seconds !== null && quiz.submitted_at) {
    facts.push(["Your time", formatDuration(quiz.time_seconds)]);
  }
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
      {facts.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted">{label}</dt>
          <dd className="font-medium">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The student's quizzes, each with the one thing they can do about it now. */
export function QuizList({ quizzes }: { quizzes: QuizListItem[] }) {
  if (quizzes.length === 0) {
    return (
      <EmptyState
        icon={<ClipboardCheck aria-hidden="true" />}
        title="No quizzes yet"
        description="When your trainer publishes a quiz for one of your courses, it will appear here."
      />
    );
  }
  return (
    <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {quizzes.map((quiz) => {
        const status = QUIZ_STATUS[quiz.status];
        return (
          <li
            key={quiz.id}
            className="border-border bg-surface shadow-card flex flex-col gap-3 rounded-lg border p-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="font-semibold break-words">{quiz.title}</h2>
                <p className="text-muted text-sm">
                  {quiz.course_title}
                  {quiz.level ? ` · ${LEVEL_LABEL[quiz.level]}` : ""}
                </p>
              </div>
              <Badge tone={status.tone}>{status.label}</Badge>
            </div>
            <QuizFacts quiz={quiz} />
            <div className="mt-auto pt-1">
              <QuizAction quiz={quiz} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
