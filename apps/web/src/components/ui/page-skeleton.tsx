import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

import { PageHeader } from "./page-header";
import { SlowNotice } from "./slow-notice";
import { Skeleton } from "./state";

/** The outline of one card: an icon, a title and a line, as the real ones have. */
export function CardSkeleton({ className, lines = 2 }: { className?: string; lines?: number }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "border-border bg-surface shadow-card flex items-center gap-4 rounded-xl border p-4",
        className,
      )}
    >
      <Skeleton className="size-12 shrink-0 rounded-md" />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <Skeleton className="h-4 w-2/3 max-w-52" />
        {lines > 1 ? <Skeleton className="h-3.5 w-4/5 max-w-72" /> : null}
        {lines > 2 ? <Skeleton className="h-3.5 w-1/3 max-w-40" /> : null}
      </div>
    </div>
  );
}

const SHAPES = {
  /** Two columns of cards: courses, quizzes, companies. */
  cards: (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {[0, 1, 2, 3].map((i) => (
        <CardSkeleton key={i} lines={3} />
      ))}
    </div>
  ),
  /** One column of rows: lists, tables on a phone. */
  list: (
    <div className="flex flex-col gap-3">
      {[0, 1, 2, 3].map((i) => (
        <CardSkeleton key={i} />
      ))}
    </div>
  ),
  /** A form or a single panel with a list under it. */
  panel: (
    <div className="flex flex-col gap-4">
      <div
        aria-hidden="true"
        className="border-border bg-surface shadow-card flex flex-col gap-4 rounded-xl border p-5"
      >
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-11 w-36 rounded-full" />
      </div>
      <CardSkeleton />
      <CardSkeleton />
    </div>
  ),
} as const;

/**
 * What a page shows while its data is on the way: its real title and
 * description at once (when the route knows them), then placeholders with the
 * outline of what is coming, so nothing jumps when it arrives. After a long
 * wait it says so and offers a retry.
 */
export function PageSkeleton({
  title,
  description,
  shape = "cards",
  children,
}: {
  title?: string;
  description?: string;
  shape?: keyof typeof SHAPES;
  /** Replaces the standard placeholders. */
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-5">
      {title ? (
        <PageHeader title={title} description={description} />
      ) : (
        <div aria-hidden="true" className="flex flex-col gap-2.5 pt-1">
          <Skeleton className="h-9 w-48" />
          <Skeleton className="h-4 w-72 max-w-full" />
        </div>
      )}
      <div role="status" aria-label={title ? `Loading ${title}` : "Loading"}>
        {children ?? SHAPES[shape]}
      </div>
      <SlowNotice />
    </div>
  );
}
