"use client";

import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { ApiError } from "@/lib/api/errors";

import { Button } from "./button";
import { EmptyState, LoadProblem, Skeleton } from "./state";

interface QueryStateProps<T> {
  query: UseQueryResult<T>;
  /** The thing being loaded, for messages: "students", "quiz". */
  what: string;
  /** Return true when the loaded data counts as empty. */
  isEmpty?: (data: T) => boolean;
  empty?: ReactNode;
  loading?: ReactNode;
  children: (data: T) => ReactNode;
}

/**
 * The four states of every data screen in one place: loading, failed (with a
 * retry, and "not found" kept separate from "could not load"), empty, loaded.
 */
export function QueryState<T>({
  query,
  what,
  isEmpty,
  empty,
  loading,
  children,
}: QueryStateProps<T>) {
  if (query.isPending) {
    return (
      loading ?? (
        <div role="status" aria-label={`Loading ${what}`} className="flex flex-col gap-3">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      )
    );
  }
  if (query.isError) {
    const kind = query.error instanceof ApiError ? query.error.kind : "unavailable";
    const canRetry = kind !== "not_found" && kind !== "forbidden";
    return (
      <LoadProblem
        kind={kind}
        what={what}
        action={
          canRetry ? (
            <Button onClick={() => void query.refetch()} loading={query.isRefetching}>
              Try again
            </Button>
          ) : undefined
        }
      />
    );
  }
  if (isEmpty?.(query.data)) {
    return empty ?? <EmptyState title={`No ${what} yet`} />;
  }
  return children(query.data);
}
