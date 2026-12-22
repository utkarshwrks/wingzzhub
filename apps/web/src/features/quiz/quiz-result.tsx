"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";

import { QueryState } from "@/components/ui/query-state";
import { Skeleton } from "@/components/ui/state";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";

import { leaveIfDeviceError } from "../home/access";

import { QuizReviewView } from "./quiz-review";

function getReview(attemptId: string) {
  return unwrap(
    api.GET("/api/v1/quizzes/attempts/{attempt_id}/review", {
      params: { path: { attempt_id: attemptId } },
    }),
  );
}

/**
 * Loads the review of one attempt. If the attempt ran out of time and was
 * never handed in, it is handed in first (the server scores whatever was
 * saved before the deadline) and the review is asked for again.
 */
async function loadReview(attemptId: string) {
  try {
    return await getReview(attemptId);
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== "attempt_not_submitted") throw error;
    await unwrap(
      api.POST("/api/v1/quizzes/attempts/{attempt_id}/submit", {
        params: { path: { attempt_id: attemptId } },
      }),
    );
    return getReview(attemptId);
  }
}

export function QuizResult({ attemptId }: { attemptId: string }) {
  const query = useQuery({
    queryKey: ["quiz-review", attemptId],
    queryFn: () => loadReview(attemptId),
    // The key appears when the quiz closes; a revisit should pick it up.
    staleTime: 0,
  });

  const { error } = query;
  useEffect(() => {
    if (error) leaveIfDeviceError(error);
  }, [error]);

  return (
    <QueryState
      query={query}
      what="result"
      loading={
        <div role="status" aria-label="Loading your result" className="flex flex-col gap-3">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      }
    >
      {(review) => <QuizReviewView review={review} />}
    </QueryState>
  );
}
