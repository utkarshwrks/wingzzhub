"use client";

import { useMutation } from "@tanstack/react-query";
import { Bookmark, BookmarkCheck, CircleCheck, Eye } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";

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
}: {
  question: QuestionItem;
  /** The fixed wording from the API, shown on every card. */
  label: string;
  onProgress: (question: QuestionItem, patch: ProgressPatch) => void;
  onRevealed: (question: QuestionItem) => void;
  /** The API said this question no longer exists for students. */
  onGone: (question: QuestionItem) => void;
}) {
  const [answer, setAnswer] = useState<QuestionAnswer | null>(null);

  const reveal = useMutation({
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
  const about = <span className="sr-only">: {short}</span>;

  return (
    <QuestionView
      label={answer?.label ?? label}
      question={question}
      answer={answer}
      actions={
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            {answer ? null : question.has_answer ? (
              <Button loading={reveal.isPending} onClick={() => reveal.mutate()}>
                <Eye aria-hidden="true" />
                Show answer{about}
              </Button>
            ) : (
              <p className="text-muted flex min-h-11 items-center text-sm">
                No answer has been written for this question yet.
              </p>
            )}
            <Button
              variant="secondary"
              aria-pressed={question.known}
              onClick={() => onProgress(question, { known: !question.known })}
            >
              {question.known ? <CircleCheck className="text-success" aria-hidden="true" /> : null}I
              know this{about}
            </Button>
            <Button
              variant="secondary"
              aria-pressed={question.bookmarked}
              onClick={() => onProgress(question, { bookmarked: !question.bookmarked })}
            >
              {question.bookmarked ? (
                <BookmarkCheck className="text-accent" aria-hidden="true" />
              ) : (
                <Bookmark aria-hidden="true" />
              )}
              {question.bookmarked ? "Bookmarked" : "Bookmark"}
              {about}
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
