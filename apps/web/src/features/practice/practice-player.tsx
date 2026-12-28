"use client";

import { ArrowDown, ArrowUp, CircleCheck, CircleX, Timer } from "lucide-react";
import Link from "next/link";
import { useCallback, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";
import { cn } from "@/lib/utils";

import { leaveIfDeviceError } from "../home/access";
import { formatClock, LEVEL_LABEL, plural } from "../home/format";
import { useCountdown } from "../quiz/clock";

import { answeredCount, initialAnswers, moved, percent, type Answers } from "./answers";

type PracticeAttempt = components["schemas"]["PracticeAttempt"];
type PracticeResult = components["schemas"]["PracticeResult"];
type Question = PracticeAttempt["questions"][number];

const LETTERS = ["A", "B", "C", "D", "E", "F"];

function problemText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.kind === "not_found") return "This practice set is not available any more.";
    if (error.kind === "forbidden") return "This practice set is not open to you.";
    if (error.kind === "rate_limited") return "Too many tries in a minute. Wait a moment.";
  }
  return "That did not go through. Check your connection and try again.";
}

function Countdown({ seconds, onExpire }: { seconds: number; onExpire: () => void }) {
  const { secondsLeft } = useCountdown({ remainingSeconds: seconds, onExpire });
  return (
    <p
      role="timer"
      aria-label={`Time left: ${formatClock(secondsLeft)}`}
      className={cn(
        "bg-surface-2 flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-semibold tabular-nums",
        secondsLeft <= 60 && "bg-danger-soft text-danger",
      )}
    >
      <Timer className="size-4" aria-hidden="true" />
      {formatClock(secondsLeft)}
    </p>
  );
}

function ChoiceQuestion({
  question,
  selected,
  onSelect,
}: {
  question: Question;
  selected: number | undefined;
  onSelect: (index: number) => void;
}) {
  return (
    <fieldset>
      <legend className="font-semibold break-words">
        {question.position}. {question.prompt}
      </legend>
      <div className="mt-2 flex flex-col gap-2">
        {question.options.map((option, index) => (
          <label
            key={index}
            className={cn(
              "border-border flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5",
              selected === index && "border-accent bg-accent-soft",
            )}
          >
            <input
              type="radio"
              name={question.id}
              className="accent-accent mt-1 size-4 shrink-0"
              checked={selected === index}
              onChange={() => onSelect(index)}
            />
            <span className="min-w-0 break-words">{option}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function OrderQuestion({
  question,
  order,
  onOrder,
}: {
  question: Question;
  order: number[];
  onOrder: (order: number[]) => void;
}) {
  return (
    <div role="group" aria-label={`Question ${question.position}: put the sentences in order`}>
      <p className="font-semibold">{question.position}. Put these sentences in the right order.</p>
      <ol className="mt-2 flex flex-col gap-2">
        {order.map((optionIndex, place) => (
          <li
            key={optionIndex}
            className="border-border flex items-center gap-2 rounded-lg border py-1.5 pr-1.5 pl-3"
          >
            <span className="text-muted w-5 shrink-0 text-sm font-semibold tabular-nums">
              {place + 1}
            </span>
            <span className="min-w-0 flex-1 break-words">{question.options[optionIndex]}</span>
            <span className="flex shrink-0">
              <Button
                variant="ghost"
                size="icon"
                disabled={place === 0}
                aria-label={`Move sentence ${place + 1} up`}
                onClick={() => onOrder(moved(order, place, -1))}
              >
                <ArrowUp aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                disabled={place === order.length - 1}
                aria-label={`Move sentence ${place + 1} down`}
                onClick={() => onOrder(moved(order, place, 1))}
              >
                <ArrowDown aria-hidden="true" />
              </Button>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Review({ result, backHref }: { result: PracticeResult; backHref: string }) {
  return (
    <div className="flex flex-col gap-4">
      <Card className="p-4 text-center sm:p-6">
        <p className="text-muted text-sm font-semibold">Your score</p>
        <p className="mt-1 text-4xl font-semibold tabular-nums">
          {result.score} / {result.total}
        </p>
        <p className="text-muted mt-1 text-sm">{percent(result.score, result.total)}% correct</p>
      </Card>
      {result.timed_out ? (
        <Alert tone="warning" title="Time ran out">
          Your answers arrived after the time limit, so none were counted. The right answers are
          below.
        </Alert>
      ) : null}
      <ol className="flex flex-col gap-3">
        {result.items.map((item) => (
          <li key={item.question_id}>
            <Card className="p-4 sm:p-6">
              <p className="flex items-start gap-2 font-semibold">
                {item.is_correct ? (
                  <CircleCheck className="text-success mt-0.5 size-5 shrink-0" aria-hidden="true" />
                ) : (
                  <CircleX className="text-danger mt-0.5 size-5 shrink-0" aria-hidden="true" />
                )}
                <span className="min-w-0 break-words">
                  <span className="sr-only">{item.is_correct ? "Correct. " : "Not correct. "}</span>
                  {item.position}. {item.prompt || "Sentence order"}
                </span>
              </p>
              {item.correct_index !== null ? (
                <ul className="mt-2 flex flex-col gap-1.5 text-sm">
                  {item.options.map((option, index) => (
                    <li
                      key={index}
                      className={cn(
                        "rounded-md px-2.5 py-1.5 break-words",
                        index === item.correct_index &&
                          "bg-success-soft text-success font-semibold",
                        index === item.selected &&
                          index !== item.correct_index &&
                          "bg-danger-soft text-danger",
                      )}
                    >
                      {LETTERS[index]}. {option}
                      {index === item.correct_index ? " (right answer)" : ""}
                      {index === item.selected && index !== item.correct_index
                        ? " (your answer)"
                        : ""}
                    </li>
                  ))}
                </ul>
              ) : (
                <>
                  <p className="text-muted mt-2 text-sm font-semibold">The right order</p>
                  <ol className="mt-1 list-decimal pl-5 text-sm">
                    {(item.correct_order ?? []).map((optionIndex) => (
                      <li key={optionIndex} className="break-words">
                        {item.options[optionIndex]}
                      </li>
                    ))}
                  </ol>
                </>
              )}
              {item.explanation ? (
                <p className="border-border mt-3 border-t pt-3 text-sm break-words whitespace-pre-wrap">
                  <span className="font-semibold">Why: </span>
                  {item.explanation}
                </p>
              ) : null}
            </Card>
          </li>
        ))}
      </ol>
      <div>
        <Button asChild variant="secondary">
          <Link href={backHref}>Back</Link>
        </Button>
      </div>
    </div>
  );
}

/**
 * A reading or parajumble set, from start to score. The server starts the
 * clock, holds the answers' key and scores; this screen only collects choices
 * and sends them all at once.
 */
export function PracticePlayer({ setId, backHref }: { setId: string; backHref: string }) {
  const [attempt, setAttempt] = useState<PracticeAttempt | null>(null);
  const [answers, setAnswers] = useState<Answers>({});
  const [result, setResult] = useState<PracticeResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const start = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const started = await unwrap(
        api.POST("/api/v1/practice/sets/{set_id}/start", { params: { path: { set_id: setId } } }),
      );
      setAttempt(started);
      setAnswers(initialAnswers(started));
      setResult(null);
    } catch (error) {
      if (!leaveIfDeviceError(error)) setProblem(problemText(error));
    } finally {
      setBusy(false);
    }
  };

  const submit = useCallback(async () => {
    if (!attempt) return;
    setBusy(true);
    setProblem(null);
    try {
      const scored = await unwrap(
        api.POST("/api/v1/practice/attempts/{attempt_id}/submit", {
          params: { path: { attempt_id: attempt.attempt_id } },
          body: { answers },
        }),
      );
      setResult(scored);
      window.scrollTo({ top: 0 });
    } catch (error) {
      if (!leaveIfDeviceError(error)) setProblem(problemText(error));
    } finally {
      setBusy(false);
    }
  }, [attempt, answers]);

  if (result) {
    return (
      <div className="flex flex-col gap-4">
        <Review result={result} backHref={backHref} />
        <div>
          <Button loading={busy} onClick={() => void start()}>
            Try again
          </Button>
        </div>
        {problem ? <Alert tone="danger">{problem}</Alert> : null}
      </div>
    );
  }

  if (!attempt) {
    return (
      <Card className="flex flex-col items-start gap-3 p-4 sm:p-6">
        <h2 className="text-lg font-semibold">Ready?</h2>
        <p className="text-sm">
          Answer every question, then submit once to see your score, the right answers and the
          explanations. If the set has a time limit, the clock starts when you start. You can take a
          set as many times as you like.
        </p>
        {problem ? <Alert tone="danger">{problem}</Alert> : null}
        <div className="flex flex-wrap gap-2">
          <Button loading={busy} onClick={() => void start()}>
            Start
          </Button>
          <Button asChild variant="secondary">
            <Link href={backHref}>Back</Link>
          </Button>
        </div>
      </Card>
    );
  }

  const done = answeredCount(attempt, answers);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold break-words">{attempt.title}</h2>
          <p className="text-muted text-sm">
            {LEVEL_LABEL[attempt.level]} · {plural(attempt.questions.length, "question")}
          </p>
        </div>
        {attempt.remaining_seconds === null ? null : (
          <Countdown
            key={attempt.attempt_id}
            seconds={attempt.remaining_seconds}
            onExpire={() => void submit()}
          />
        )}
      </div>

      {attempt.passage ? (
        <Card className="p-4 sm:p-6">
          <h3 className="sr-only">Passage</h3>
          <p className="leading-relaxed break-words whitespace-pre-wrap">{attempt.passage}</p>
          {attempt.source_credit ? (
            <p className="text-muted mt-3 text-sm break-words">Source: {attempt.source_credit}</p>
          ) : null}
        </Card>
      ) : null}

      <ol className="flex flex-col gap-3">
        {attempt.questions.map((question) => {
          const answer = answers[question.id];
          return (
            <li key={question.id}>
              <Card className="p-4 sm:p-6">
                {attempt.kind === "rc" ? (
                  <ChoiceQuestion
                    question={question}
                    selected={typeof answer === "number" ? answer : undefined}
                    onSelect={(index) => setAnswers((a) => ({ ...a, [question.id]: index }))}
                  />
                ) : (
                  <OrderQuestion
                    question={question}
                    order={Array.isArray(answer) ? answer : question.options.map((_, i) => i)}
                    onOrder={(order) => setAnswers((a) => ({ ...a, [question.id]: order }))}
                  />
                )}
              </Card>
            </li>
          );
        })}
      </ol>

      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button loading={busy} onClick={() => void submit()}>
          Submit answers
        </Button>
        {attempt.kind === "rc" ? (
          <p className="text-muted text-sm" role="status">
            {done} of {attempt.questions.length} answered
          </p>
        ) : null}
      </div>
    </div>
  );
}
