"use client";

import { useEffect, useState } from "react";

/**
 * Sits inside a loading placeholder and stays silent. If the wait passes
 * about eight seconds it says so, calmly, and offers to try again; a person
 * should never be left looking at placeholders with no word and no way out.
 *
 * Announced politely to screen readers when it appears.
 */
export function SlowNotice({
  after = 8000,
  onRetry,
  className,
}: {
  /** Milliseconds of waiting before the line appears. */
  after?: number;
  /** Defaults to loading the page again. */
  onRetry?: () => void;
  className?: string;
}) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), after);
    return () => window.clearTimeout(timer);
  }, [after]);

  return (
    <div role="status" aria-live="polite" className={className}>
      {slow ? (
        <p className="text-muted motion-safe:animate-rise flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          This is taking longer than usual. You can wait, or
          <button
            type="button"
            onClick={onRetry ?? (() => window.location.reload())}
            className="text-accent decoration-accent/40 hover:decoration-accent touch-target inline-flex items-center font-semibold underline underline-offset-4"
          >
            try again
          </button>
        </p>
      ) : null}
    </div>
  );
}
