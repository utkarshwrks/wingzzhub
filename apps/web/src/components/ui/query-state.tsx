"use client";

import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { ApiError } from "@/lib/api/errors";
import { pointTo } from "@/lib/utils";

import { Alert } from "./alert";
import { Button } from "./button";
import { CardSkeleton } from "./page-skeleton";
import { SlowNotice } from "./slow-notice";
import { EmptyState, LoadProblem } from "./state";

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
 *
 * When data is already on screen and a later reload fails, the data stays,
 * with a small notice above it. A background failure must never throw away
 * what the user is reading, or a form they are half-way through.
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
        <>
          <div role="status" aria-label={`Loading ${what}`} className="flex flex-col gap-3">
            <CardSkeleton />
            <CardSkeleton />
            <CardSkeleton />
          </div>
          <SlowNotice className="mt-3" />
        </>
      )
    );
  }
  // Loaded before, and this is the same thing (not the previous page shown as
  // a placeholder while another loads): keep it up.
  const stale = query.isError && query.data !== undefined && !query.isPlaceholderData;
  if (query.isError && !stale) {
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
  const data = query.data as T;
  return (
    <>
      {stale ? <RefreshProblem query={query} what={what} /> : null}
      {isEmpty?.(data) ? (empty ?? <EmptyState title={`No ${what} yet`} />) : children(data)}
    </>
  );
}

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function RefreshProblem<T>({ query, what }: { query: UseQueryResult<T>; what: string }) {
  const kind = query.error instanceof ApiError ? query.error.kind : "unavailable";
  const gone = kind === "not_found" || kind === "forbidden";
  return (
    <Alert tone="warning" className="mb-4">
      <span className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span>
          {gone
            ? `${sentence(pointTo(what))} may have been removed, or you may no longer have access. You are seeing what was loaded before.`
            : `We could not refresh ${pointTo(what)}. You are seeing what was loaded before.`}
        </span>
        {gone ? null : (
          <Button
            variant="secondary"
            size="sm"
            className="h-11"
            onClick={() => void query.refetch()}
            loading={query.isRefetching}
          >
            Try again
          </Button>
        )}
      </span>
    </Alert>
  );
}
