"use client";

import { useQuery } from "@tanstack/react-query";

import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { QueryState } from "@/components/ui/query-state";
import { api, unwrap } from "@/lib/api/client";

import { formatDateTime, formatDuration } from "../content/shared/format";
import { letter, type ResultRow, type Review } from "./data";

/** One student's answers, question by question, with the key. */
export function AttemptReviewDialog({
  row,
  onClose,
}: {
  row: ResultRow | null;
  onClose: () => void;
}) {
  return (
    <Dialog open={row !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      {row ? (
        <DialogContent
          title={`${row.full_name}'s answers`}
          description={row.email ?? undefined}
          className="sm:max-w-2xl"
        >
          <ReviewBody attemptId={row.attempt_id} />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

function ReviewBody({ attemptId }: { attemptId: string }) {
  const query = useQuery({
    queryKey: ["admin", "attempt-review", attemptId],
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/quizzes/attempts/{attempt_id}/review", {
          params: { path: { attempt_id: attemptId } },
        }),
      ),
  });
  return (
    <QueryState query={query} what="answers">
      {(review) => <ReviewView review={review} />}
    </QueryState>
  );
}

export function ReviewView({ review }: { review: Review }) {
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm">
        <span className="font-semibold">
          Score {review.score ?? "—"} of {review.total ?? "—"}
        </span>
        {review.time_seconds != null ? ` · ${formatDuration(review.time_seconds)}` : ""}
        {review.submitted_at ? ` · submitted ${formatDateTime(review.submitted_at)}` : ""}
        {review.auto_submitted ? " · submitted automatically when time ran out" : ""}
      </p>
      <ol className="flex flex-col gap-3">
        {review.items.map((item) => (
          <li key={item.question_id} className="border-border rounded-lg border p-3">
            <div className="flex items-start justify-between gap-2">
              <p className="font-medium break-words whitespace-pre-wrap">
                <span className="text-muted tabular-nums">{item.position}. </span>
                {item.prompt}
              </p>
              <Badge
                tone={
                  item.is_correct ? "success" : item.selected_index == null ? "neutral" : "danger"
                }
              >
                {item.is_correct
                  ? "Correct"
                  : item.selected_index == null
                    ? "Not answered"
                    : "Wrong"}
              </Badge>
            </div>
            <ol className="mt-2 flex flex-col gap-0.5 text-sm">
              {item.options.map((option, index) => {
                const chosen = index === item.selected_index;
                const correct = index === item.correct_index;
                return (
                  <li
                    key={index}
                    className={
                      correct
                        ? "bg-success-soft rounded-md px-2 py-0.5 font-medium break-words"
                        : chosen
                          ? "bg-danger-soft rounded-md px-2 py-0.5 break-words"
                          : "px-2 py-0.5 break-words"
                    }
                  >
                    {letter(index)}) {option}
                    {chosen ? (
                      <span className="font-semibold"> (student&apos;s answer)</span>
                    ) : null}
                    {correct ? <span className="text-success"> (correct)</span> : null}
                  </li>
                );
              })}
            </ol>
            {item.explanation ? (
              <p className="text-muted mt-2 text-sm break-words whitespace-pre-wrap">
                Explanation: {item.explanation}
              </p>
            ) : null}
          </li>
        ))}
      </ol>
    </div>
  );
}
