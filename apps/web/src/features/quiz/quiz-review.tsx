import { Check, CircleCheck, CircleX, Clock, X } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody } from "@/components/ui/card";
import type { components } from "@/lib/api/schema";
import { cn } from "@/lib/utils";

import { formatDateTime, formatDuration } from "../home/format";

type QuizReview = components["schemas"]["QuizReview"];
type ReviewItem = components["schemas"]["ReviewItem"];

function ReviewQuestion({ item, showKey }: { item: ReviewItem; showKey: boolean }) {
  const answered = item.selected_index !== null;
  return (
    <li className="border-border bg-surface rounded-lg border p-4">
      <div className="flex items-start justify-between gap-3">
        <h3 className="text-muted text-sm font-semibold">Question {item.position}</h3>
        {!answered ? (
          <Badge>Not answered</Badge>
        ) : item.is_correct ? (
          <Badge tone="success">
            <CircleCheck aria-hidden="true" />
            Correct
          </Badge>
        ) : (
          <Badge tone="danger">
            <CircleX aria-hidden="true" />
            Wrong
          </Badge>
        )}
      </div>
      <p className="mt-1 font-medium break-words whitespace-pre-wrap">{item.prompt}</p>
      <ul className="mt-3 flex flex-col gap-2">
        {item.options.map((option, index) => {
          const mine = item.selected_index === index;
          // The key is only marked when the API has sent it.
          const correct = showKey && item.correct_index === index;
          return (
            <li
              key={index}
              className={cn(
                "border-border flex items-start gap-2.5 rounded-md border px-3 py-2 text-sm",
                mine && item.is_correct && "border-success bg-success-soft",
                mine && !item.is_correct && "border-danger bg-danger-soft",
                correct && !mine && "border-success",
              )}
            >
              <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center">
                {mine && item.is_correct ? (
                  <Check className="text-success size-5" aria-hidden="true" />
                ) : mine ? (
                  <X className="text-danger size-5" aria-hidden="true" />
                ) : correct ? (
                  <Check className="text-success size-5" aria-hidden="true" />
                ) : null}
              </span>
              <span className="min-w-0 flex-1 break-words whitespace-pre-wrap">{option}</span>
              {mine || correct ? (
                <span className="text-muted shrink-0 text-xs font-semibold">
                  {mine ? "Your answer" : null}
                  {mine && correct ? " · " : null}
                  {correct ? "Correct answer" : null}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
      {showKey && item.explanation ? (
        <p className="bg-surface-2 mt-3 rounded-md p-3 text-sm break-words whitespace-pre-wrap">
          <span className="font-semibold">Explanation: </span>
          {item.explanation}
        </p>
      ) : null}
    </li>
  );
}

/**
 * The result, then every question with what the student chose and whether it
 * was right. Correct answers and explanations appear only when the API sends
 * them, which is after the quiz has closed for everyone.
 */
export function QuizReviewView({ review }: { review: QuizReview }) {
  const showKey = review.key_available;
  return (
    <div className="flex flex-col gap-5">
      <Card>
        <CardBody className="flex flex-wrap items-end gap-x-8 gap-y-3">
          <div>
            <p className="text-muted text-sm">Your score</p>
            <p className="text-3xl font-bold tabular-nums">
              {review.score ?? "—"}
              <span className="text-muted text-xl font-semibold"> / {review.total ?? "—"}</span>
            </p>
          </div>
          <div>
            <p className="text-muted text-sm">Time taken</p>
            <p className="flex items-center gap-1.5 text-lg font-semibold">
              <Clock className="text-muted size-5" aria-hidden="true" />
              {formatDuration(review.time_seconds)}
            </p>
          </div>
          {review.submitted_at ? (
            <div>
              <p className="text-muted text-sm">Submitted</p>
              <p className="text-lg font-semibold">{formatDateTime(review.submitted_at)}</p>
            </div>
          ) : null}
        </CardBody>
      </Card>

      {review.auto_submitted ? (
        <Alert tone="info" live={false}>
          Time ran out, so the quiz was submitted for you with the answers saved by then.
        </Alert>
      ) : null}

      <section aria-labelledby="review-heading" className="flex flex-col gap-3">
        <h2 id="review-heading" className="text-lg font-semibold">
          Your answers
        </h2>
        {showKey ? null : (
          <Alert tone="info" title="Correct answers come later" live={false}>
            You can see which of your answers were right. The correct answers and explanations will
            be shown here when the quiz closes, on {formatDateTime(review.key_available_at)}.
          </Alert>
        )}
        {review.items.length === 0 ? (
          <p className="text-muted">This quiz has no questions to review.</p>
        ) : (
          <ol className="flex flex-col gap-3">
            {review.items.map((item) => (
              <ReviewQuestion key={item.question_id} item={item} showKey={showKey} />
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
