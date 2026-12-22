"use client";

import { useMutation } from "@tanstack/react-query";
import { Clock, ListChecks, Play, Save, TimerReset } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { EmptyState, LoadProblem, Skeleton } from "@/components/ui/state";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";

import { isLockedError, leaveIfDeviceError } from "../home/access";
import { formatDateTime } from "../home/format";
import { LockedSection } from "../home/locked";

const RunnerSkeleton = () => (
  <div role="status" aria-label="Loading your quiz" className="flex flex-col gap-4">
    <Skeleton className="h-14 w-full" />
    <Skeleton className="h-64 w-full" />
    <Skeleton className="h-12 w-full" />
  </div>
);

// The runner is only downloaded once a quiz is actually started.
const QuizRunner = dynamic(() => import("./quiz-runner"), {
  ssr: false,
  loading: RunnerSkeleton,
});

export interface QuizIntro {
  id: string;
  title: string;
  durationMinutes: number;
  questionCount: number | null;
  endsAt: string;
  /** True when an attempt is already running: it is resumed without asking. */
  resume: boolean;
}

const backToList = (
  <Button asChild variant="secondary">
    <Link href="/quizzes">Back to quizzes</Link>
  </Button>
);

/** Explains a refused start in plain words. These are states, not faults. */
function StartProblem({ error, retry }: { error: unknown; retry: () => void }) {
  if (isLockedError(error)) {
    return <LockedSection title="This quiz is for enrolled students" action={backToList} />;
  }
  if (error instanceof ApiError) {
    if (error.code === "quiz_not_open") {
      return (
        <EmptyState
          icon={<Clock aria-hidden="true" />}
          title="This quiz has not opened yet"
          description="Come back at the opening time shown in the quiz list."
          action={backToList}
        />
      );
    }
    if (error.code === "quiz_closed") {
      return (
        <EmptyState
          icon={<Clock aria-hidden="true" />}
          title="This quiz has closed"
          description="It ended before you started, so it can no longer be taken."
          action={backToList}
        />
      );
    }
    if (error.kind === "not_found" || error.kind === "forbidden") {
      return <LoadProblem kind={error.kind} what="quiz" action={backToList} />;
    }
  }
  return (
    <LoadProblem
      kind="unavailable"
      what="quiz"
      action={<Button onClick={retry}>Try again</Button>}
    />
  );
}

/**
 * The start screen, then the quiz itself. The clock starts on the server when
 * "Start quiz" is pressed; opening this page starts nothing. A refresh during
 * the quiz comes back here and carries on with the time that is left.
 */
export function QuizSession({ quiz }: { quiz: QuizIntro }) {
  const router = useRouter();
  const resultHref = `/quizzes/${quiz.id}/result`;

  const start = useMutation({
    mutationFn: () =>
      unwrap(
        api.POST("/api/v1/quizzes/{quiz_id}/start", { params: { path: { quiz_id: quiz.id } } }),
      ),
    onSuccess: (attempt) => {
      if (attempt.submitted) router.replace(resultHref);
    },
    onError: (error) => void leaveIfDeviceError(error),
  });

  const { mutate } = start;
  const resumed = useRef(false);
  useEffect(() => {
    if (!quiz.resume || resumed.current) return;
    resumed.current = true;
    mutate();
  }, [quiz.resume, mutate]);

  if (start.data && !start.data.submitted) {
    return <QuizRunner attempt={start.data} />;
  }
  if (start.isPending || start.data?.submitted || (quiz.resume && start.isIdle)) {
    return <RunnerSkeleton />;
  }
  if (start.isError) {
    return <StartProblem error={start.error} retry={() => start.mutate()} />;
  }

  return (
    <Card>
      <CardBody className="flex flex-col gap-4">
        <h2 className="text-lg font-semibold">Before you start</h2>
        <ul className="flex flex-col gap-3">
          <li className="flex items-start gap-3">
            <Clock className="text-accent mt-0.5 size-5 shrink-0" aria-hidden="true" />
            <span>
              You have <strong>{quiz.durationMinutes} minutes</strong>
              {quiz.questionCount !== null ? (
                <>
                  {" "}
                  for <strong>{quiz.questionCount} questions</strong>
                </>
              ) : null}
              . The quiz closes for everyone on {formatDateTime(quiz.endsAt)}.
            </span>
          </li>
          <li className="flex items-start gap-3">
            <TimerReset className="text-accent mt-0.5 size-5 shrink-0" aria-hidden="true" />
            <span>
              The timer starts when you press Start and <strong>cannot be paused</strong>. It keeps
              running if you close the page.
            </span>
          </li>
          <li className="flex items-start gap-3">
            <ListChecks className="text-accent mt-0.5 size-5 shrink-0" aria-hidden="true" />
            <span>
              You get <strong>one attempt</strong>. When the time ends, the quiz is submitted for
              you.
            </span>
          </li>
          <li className="flex items-start gap-3">
            <Save className="text-accent mt-0.5 size-5 shrink-0" aria-hidden="true" />
            <span>
              Each answer is saved as you choose it. If your connection drops, carry on: the answers
              are sent when it comes back.
            </span>
          </li>
        </ul>
        <Alert tone="warning" live={false}>
          Start only when you are ready and have a steady connection.
        </Alert>
        <div className="flex flex-wrap gap-2">
          <Button size="lg" onClick={() => start.mutate()}>
            <Play aria-hidden="true" />
            Start quiz
          </Button>
          <Button asChild variant="secondary" size="lg">
            <Link href="/quizzes">Not now</Link>
          </Button>
        </div>
      </CardBody>
    </Card>
  );
}
