"use client";

import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  LoaderCircle,
  Timer,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";
import { cn } from "@/lib/utils";

import { isTransientError, leaveIfDeviceError } from "../home/access";
import { formatClock, plural } from "../home/format";

import { AnswerSaver, type SaveSnapshot } from "./answer-saver";
import { useCountdown } from "./clock";

type QuizAttempt = components["schemas"]["QuizAttempt"];

type Phase = "answering" | "submitting" | "submit_failed";

const SUBMIT_TRIES = 5;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function SaveState({ save, onRetry }: { save: SaveSnapshot; onRetry: () => void }) {
  if (save.unsaved === 0) {
    return (
      <p role="status" className="text-muted flex items-center gap-1.5 text-sm">
        <CircleCheck className="text-success size-4" aria-hidden="true" />
        All answers saved
      </p>
    );
  }
  if (!save.failing) {
    return (
      <p role="status" className="text-muted flex items-center gap-1.5 text-sm">
        <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        Saving…
      </p>
    );
  }
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <p className="text-danger flex items-center gap-1.5 font-medium">
        <CircleAlert className="size-4" aria-hidden="true" />
        {plural(save.unsaved, "answer")} not saved yet. Retrying…
      </p>
      <Button variant="secondary" size="sm" onClick={onRetry}>
        Retry now
      </Button>
    </div>
  );
}

/**
 * The running quiz: one question at a time, a palette to jump around, a
 * countdown driven by the server's time, and answers saved as they are
 * chosen. Nothing here knows which answer is right; scoring is the server's.
 */
export default function QuizRunner({ attempt }: { attempt: QuizAttempt }) {
  const router = useRouter();
  const toast = useToast();
  const { questions, attempt_id: attemptId, quiz_id: quizId } = attempt;
  const resultHref = `/quizzes/${quizId}/result`;

  const [answers, setAnswers] = useState<Record<string, number | null>>(() =>
    Object.fromEntries(attempt.answers.map((a) => [a.question_id, a.selected_index])),
  );
  const [current, setCurrent] = useState(0);
  const [save, setSave] = useState<SaveSnapshot>({ unsaved: 0, failing: false, questionIds: [] });
  const [phase, setPhase] = useState<Phase>("answering");
  const [timeUp, setTimeUp] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  // The save queue gave up on an error retrying cannot fix: stop taking answers.
  const [halted, setHalted] = useState(false);

  const saver = useRef<AnswerSaver | null>(null);
  const submitting = useRef(false);

  /** Hands the attempt in, retrying through a bad connection. */
  const submit = useCallback(
    async (reason: "manual" | "timeout") => {
      if (submitting.current) return;
      submitting.current = true;
      setConfirming(false);
      setProblem(null);
      setPhase("submitting");

      // Give queued answers a moment to reach the server first. On a manual
      // submit, unsaved answers stop it; at time-up the server would refuse
      // them anyway, so whatever was saved in time is what gets scored.
      const settled = (await saver.current?.settle(reason === "manual" ? 8_000 : 3_000)) ?? true;
      if (!settled && reason === "manual") {
        submitting.current = false;
        setPhase("answering");
        setProblem(
          "Some answers are not saved yet, so the quiz was not submitted. Check your connection and try again.",
        );
        return;
      }

      for (let attemptNo = 1; ; attemptNo += 1) {
        try {
          await unwrap(
            api.POST("/api/v1/quizzes/attempts/{attempt_id}/submit", {
              params: { path: { attempt_id: attemptId } },
            }),
          );
          break;
        } catch (error) {
          if (leaveIfDeviceError(error)) return;
          if (isTransientError(error) && attemptNo < SUBMIT_TRIES) {
            await wait(Math.min(1000 * 2 ** (attemptNo - 1), 8_000));
            continue;
          }
          submitting.current = false;
          setPhase("submit_failed");
          setProblem(
            isTransientError(error)
              ? "We could not reach WINGZHub to submit your quiz. Your saved answers are safe and will be scored. Try again when you are back online."
              : error instanceof ApiError
                ? error.message
                : "We could not submit your quiz. Please try again.",
          );
          return;
        }
      }
      saver.current?.stop();
      router.replace(resultHref);
    },
    [attemptId, resultHref, router],
  );

  const expire = useCallback(() => {
    setTimeUp(true);
    setAnnouncement("Time is over. Submitting your quiz.");
    void submit("timeout");
  }, [submit]);

  const countdown = useCountdown({
    remainingSeconds: attempt.remaining_seconds,
    onExpire: expire,
    onWarn: () => {
      setAnnouncement("One minute left.");
      toast.error("One minute left. The quiz will be submitted when the time ends.");
    },
  });
  const { sync } = countdown;

  // The save queue lives as long as this attempt is on screen.
  useEffect(() => {
    const queue = new AnswerSaver({
      save: (questionId, selectedIndex) =>
        unwrap(
          api.PUT("/api/v1/quizzes/attempts/{attempt_id}/answers/{question_id}", {
            params: { path: { attempt_id: attemptId, question_id: questionId } },
            body: { selected_index: selectedIndex },
          }),
        ),
      onChange: setSave,
      onSynced: sync,
      onFatal: (error) => {
        if (leaveIfDeviceError(error)) return;
        if (error instanceof ApiError && error.code === "time_over") {
          expire();
        } else if (error instanceof ApiError && error.code === "attempt_submitted") {
          router.replace(resultHref);
        } else {
          setHalted(true);
          setProblem(
            "An answer could not be saved. Reload the page to carry on; the answers saved so far are kept.",
          );
        }
      },
    });
    saver.current = queue;
    return () => {
      queue.stop();
      saver.current = null;
    };
  }, [attemptId, sync, expire, router, resultHref]);

  // Coming back to the tab (or waking the phone): ask the server for the time
  // left again, because a sleeping device may not have counted it.
  useEffect(() => {
    let asking = false;
    const resync = async () => {
      if (document.visibilityState !== "visible" || asking || submitting.current) return;
      asking = true;
      try {
        const fresh = await unwrap(
          api.POST("/api/v1/quizzes/{quiz_id}/start", { params: { path: { quiz_id: quizId } } }),
        );
        if (fresh.submitted) router.replace(resultHref);
        else sync(fresh.remaining_seconds);
      } catch (error) {
        leaveIfDeviceError(error);
      } finally {
        asking = false;
      }
    };
    document.addEventListener("visibilitychange", resync);
    return () => document.removeEventListener("visibilitychange", resync);
  }, [quizId, resultHref, router, sync]);

  // Leaving with answers still on their way would lose them: ask first.
  const hasUnsaved = save.unsaved > 0;
  useEffect(() => {
    if (!hasUnsaved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasUnsaved]);

  const locked = timeUp || halted || phase !== "answering";
  const choose = (questionId: string, index: number | null) => {
    if (locked) return;
    setAnswers((all) => ({ ...all, [questionId]: index }));
    saver.current?.set(questionId, index);
  };

  const isAnswered = (id: string) => answers[id] !== null && answers[id] !== undefined;
  const answeredCount = questions.filter((q) => isAnswered(q.id)).length;
  const unanswered = questions.length - answeredCount;
  const question = questions[current];
  const left = countdown.secondsLeft;
  const urgent = left <= 60;

  return (
    <div className="flex flex-col gap-4">
      <div className="border-border bg-surface sticky top-14 z-20 -mx-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b px-4 py-2 lg:top-16 lg:mx-0 lg:rounded-lg lg:border">
        <p
          role="timer"
          aria-label={`Time left: ${formatClock(left)}`}
          className={cn(
            "flex items-center gap-1.5 text-xl font-bold tabular-nums",
            urgent && "text-danger",
          )}
        >
          <Timer className="size-5" aria-hidden="true" />
          {formatClock(left)}
        </p>
        <SaveState save={save} onRetry={() => saver.current?.retryNow()} />
      </div>
      <p className="sr-only" role="status">
        {announcement}
      </p>

      {problem ? <Alert tone="danger">{problem}</Alert> : null}

      {phase === "submitting" ? (
        <p role="status" className="flex items-center gap-2 py-8 font-medium">
          <LoaderCircle className="size-5 animate-spin" aria-hidden="true" />
          {timeUp ? "Time is over. Submitting your quiz…" : "Submitting your quiz…"}
        </p>
      ) : null}

      {phase === "submit_failed" ? (
        <div>
          <Button onClick={() => void submit(timeUp ? "timeout" : "manual")}>Try again</Button>
        </div>
      ) : null}

      {!timeUp && phase !== "submitting" && question ? (
        <>
          <fieldset
            key={question.id}
            disabled={locked}
            aria-describedby={`prompt-${question.id}`}
            className="border-border bg-surface shadow-card min-w-0 rounded-lg border p-4"
          >
            <legend className="text-muted float-left mb-2 w-full text-sm font-semibold">
              Question {current + 1} of {questions.length}
            </legend>
            <p
              id={`prompt-${question.id}`}
              className="clear-both text-lg font-medium break-words whitespace-pre-wrap"
            >
              {question.prompt}
            </p>
            <div className="mt-4 flex flex-col gap-2">
              {question.options.map((option, index) => (
                <label
                  key={index}
                  className="border-border-strong has-[:checked]:border-accent has-[:checked]:bg-accent-soft has-[:focus-visible]:outline-accent flex min-h-12 cursor-pointer items-start gap-3 rounded-md border px-3 py-3 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2"
                >
                  <input
                    type="radio"
                    name={`question-${question.id}`}
                    className="mt-0.5 size-5 shrink-0 accent-(--accent)"
                    checked={answers[question.id] === index}
                    onChange={() => choose(question.id, index)}
                  />
                  <span className="min-w-0 break-words whitespace-pre-wrap">{option}</span>
                </label>
              ))}
            </div>
            <div className="mt-3 min-h-9">
              {isAnswered(question.id) ? (
                <Button variant="ghost" size="sm" onClick={() => choose(question.id, null)}>
                  Clear my answer
                </Button>
              ) : null}
            </div>
          </fieldset>

          <div className="flex items-center justify-between gap-3">
            <Button
              variant="secondary"
              disabled={current === 0}
              onClick={() => setCurrent((c) => Math.max(0, c - 1))}
            >
              <ChevronLeft aria-hidden="true" />
              Previous
            </Button>
            {current < questions.length - 1 ? (
              <Button
                variant="secondary"
                onClick={() => setCurrent((c) => Math.min(questions.length - 1, c + 1))}
              >
                Next
                <ChevronRight aria-hidden="true" />
              </Button>
            ) : (
              <Button onClick={() => setConfirming(true)}>Submit quiz</Button>
            )}
          </div>

          <nav
            aria-label="All questions"
            className="border-border bg-surface rounded-lg border p-4"
          >
            <p className="text-muted mb-3 text-sm">
              {answeredCount} of {questions.length} answered
            </p>
            <ol className="grid grid-cols-[repeat(auto-fill,minmax(2.75rem,1fr))] gap-2">
              {questions.map((q, index) => {
                const done = isAnswered(q.id);
                const unsaved = save.failing && save.questionIds.includes(q.id);
                return (
                  <li key={q.id}>
                    <button
                      type="button"
                      onClick={() => setCurrent(index)}
                      aria-current={index === current ? "step" : undefined}
                      aria-label={`Question ${index + 1}, ${done ? "answered" : "not answered"}${unsaved ? ", not saved yet" : ""}`}
                      className={cn(
                        "border-border-strong relative flex h-11 w-full items-center justify-center rounded-md border text-sm font-semibold tabular-nums",
                        done ? "bg-primary text-on-primary border-primary" : "bg-surface text-text",
                        index === current && "ring-accent ring-offset-surface ring-2 ring-offset-2",
                      )}
                    >
                      {index + 1}
                      {unsaved ? (
                        <span
                          aria-hidden="true"
                          className="bg-danger absolute -top-1 -right-1 size-3 rounded-full"
                        />
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ol>
            <div className="mt-4">
              <Button block onClick={() => setConfirming(true)}>
                Submit quiz
              </Button>
            </div>
          </nav>
        </>
      ) : null}

      {questions.length === 0 && !timeUp && phase === "answering" ? (
        <Alert tone="warning">This quiz has no questions yet. Tell your trainer.</Alert>
      ) : null}

      <Dialog open={confirming && !locked} onOpenChange={setConfirming}>
        <DialogContent
          title="Submit your quiz?"
          description="You cannot change your answers after submitting."
        >
          <div className="flex flex-col gap-4">
            <p>
              You have answered <strong>{answeredCount}</strong> of {questions.length} questions.
            </p>
            {unanswered > 0 ? (
              <Alert tone="warning" live={false}>
                {plural(unanswered, "question is", "questions are")} not answered.
              </Alert>
            ) : null}
            {save.unsaved > 0 ? (
              <Alert tone="warning" live={false}>
                {plural(save.unsaved, "answer is", "answers are")} still being saved. Submitting
                waits for that to finish.
              </Alert>
            ) : null}
            <div className="flex justify-end gap-2">
              <DialogClose asChild>
                <Button variant="secondary">Keep answering</Button>
              </DialogClose>
              <Button onClick={() => void submit("manual")}>Submit</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
