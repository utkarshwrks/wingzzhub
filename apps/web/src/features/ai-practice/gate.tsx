"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Hammer } from "lucide-react";
import { useCallback, useEffect, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { EmptyState, LoadProblem, Skeleton } from "@/components/ui/state";
import { ApiError } from "@/lib/api/errors";

import { leaveIfDeviceError } from "../home/access";

import { aiKeys, aiRetry, getStatus, type AiStatus } from "./api";
import { isComingSoon, toProblem, type Problem } from "./errors";

/** The same "Coming soon" screen every unfinished section shows. */
export function ComingSoon() {
  return (
    <EmptyState
      icon={<Hammer aria-hidden="true" />}
      title="AI practice is coming soon"
      description="We are building this section. It will appear here when it is ready."
    />
  );
}

/**
 * Decides between the tool and "Coming soon" from `GET /ai/status`. Nothing
 * of the tool is drawn until the API has said it is available to this person.
 */
export function AiGate({
  children,
  initialStatus,
}: {
  children: (status: AiStatus) => ReactNode;
  /**
   * The API's answer as the server had it when it sent the page, so the tool
   * is drawn at once. It is asked again in the browser straight away
   * (`staleTime: 0`), and that answer replaces this one.
   */
  initialStatus?: AiStatus;
}) {
  const status = useQuery({
    queryKey: aiKeys.status,
    queryFn: getStatus,
    staleTime: 0,
    retry: aiRetry,
    initialData: initialStatus,
  });

  const error = status.error;
  useEffect(() => {
    if (error) leaveIfDeviceError(error);
  }, [error]);

  if (status.isPending) {
    return (
      <div role="status" aria-label="Loading AI practice" className="flex flex-col gap-3">
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }
  if (status.data === undefined) {
    if (isComingSoon(status.error)) return <ComingSoon />;
    const kind = status.error instanceof ApiError ? status.error.kind : "unavailable";
    return (
      <LoadProblem
        kind={kind === "not_found" || kind === "forbidden" ? kind : "unavailable"}
        what="page"
        action={
          <Button onClick={() => void status.refetch()} loading={status.isRefetching}>
            Try again
          </Button>
        }
      />
    );
  }
  if (!status.data.available) return <ComingSoon />;
  return <>{children(status.data)}</>;
}

/**
 * Turns a failed AI call into the problem a screen should show. Two cases are
 * dealt with here for every screen and return null: the account moved to
 * another device (sign out), and "coming soon" (the whole tool is replaced by
 * the coming-soon screen).
 */
export function useAiProblems(): (error: unknown) => Problem | null {
  const queryClient = useQueryClient();
  return useCallback(
    (error: unknown) => {
      if (leaveIfDeviceError(error)) return null;
      if (isComingSoon(error)) {
        queryClient.setQueryData<AiStatus>(aiKeys.status, (current) =>
          current ? { ...current, available: false } : current,
        );
        return null;
      }
      return toProblem(error);
    },
    [queryClient],
  );
}
