"use client";

import { Bookmark, BookmarkCheck, CircleCheck, Eye } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { useSingleMutation } from "@/lib/use-single-mutation";

import { leaveIfDeviceError } from "../home/access";

import type { QuestionAnswer, QuestionItem } from "./format";
import { QuestionView } from "./question-view";

export type ProgressPatch = { known: boolean } | { bookmarked: boolean };

/**
 * A question in the student's list: the question itself, a button that asks
 * the API for the answer (the list never contains it), and the student's own
 * two marks.
 */
export function QuestionCard({
  question,
  label,
  onProgress,
  onRevealed,
  onGone,
  disabled = false,
}: {
  question: QuestionItem;
  /** The fixed wording from the API, shown on every card. */
  label: string;
  onProgress: (question: QuestionItem, patch: ProgressPatch) => void;
  onRevealed: (question: QuestionItem) => void;
  /** The API said this question no longer exists for students. */
  onGone: (question: QuestionItem) => void;
  /**
   * The list is changing to another set of filters and this card may be about
   * to leave: nothing on it can be pressed until the new list is in.
   */
  disabled?: boolean;
}) {
  const [answer, setAnswer] = useState<QuestionAnswer | null>(null);

  const reveal = useSingleMutation({
    mutationFn: () =>
      unwrap(
        api.POST("/api/v1/question-bank/questions/{question_id}/reveal", {
          params: { path: { question_id: question.id } },
        }),
      ),
    onSuccess: (result) => {
      setAnswer(result);
      onRevealed(question);
    },
    onError: (error) => {
      if (leaveIfDeviceError(error)) return;
      if (error instanceof ApiError && error.kind === "not_found") onGone(question);
    },
  });

  const short = question.prompt.replace(/\s+/g, " ").slice(0, 60);
  // Each button's whole name, so a screen reader hears one clean phrase.
  const named = (action: string) => `${action}, question: ${short}`;

  return (
    <QuestionView
      label={answer?.label ?? label}
      question={question}
      answer={answer}
      actions={
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            {answer ? null : question.has_answer ? (
              <Button
                loading={reveal.isPending}
                disabled={disabled}
                aria-label={named("Show answer")}
                onClick={() => reveal.mutate()}
              >
                <Eye aria-hidden="true" />
                Show answer
              </Button>
            ) : (
              <p className="text-muted flex min-h-11 items-center text-sm">
                No answer has been written for this question yet.
              </p>
            )}
            <Button
              variant="secondary"
              aria-pressed={question.known}
              disabled={disabled}
              aria-label={named("I know this")}
              onClick={() => onProgress(question, { known: !question.known })}
            >
              {question.known ? <CircleCheck className="text-success" aria-hidden="true" /> : null}
              {"I know this"}
            </Button>
            <Button
              variant="secondary"
              aria-pressed={question.bookmarked}
              disabled={disabled}
              aria-label={named(question.bookmarked ? "Bookmarked" : "Bookmark")}
              onClick={() => onProgress(question, { bookmarked: !question.bookmarked })}
            >
              {question.bookmarked ? (
                <BookmarkCheck className="text-accent" aria-hidden="true" />
              ) : (
                <Bookmark aria-hidden="true" />
              )}
              {question.bookmarked ? "Bookmarked" : "Bookmark"}
            </Button>
          </div>
          {reveal.isError &&
          !(reveal.error instanceof ApiError && reveal.error.kind === "not_found") ? (
            <p role="alert" className="text-danger text-sm font-medium">
              We could not load the answer. Please try again.
            </p>
          ) : null}
          {!answer && question.revealed ? (
            <p className="text-muted text-sm">You have seen this answer before.</p>
          ) : null}
        </div>
      }
    />
  );
}
