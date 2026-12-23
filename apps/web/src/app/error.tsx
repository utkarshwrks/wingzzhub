"use client";

import { PageError } from "@/components/ui/page-error";

/** Shown when a page could not be loaded. Distinct from "not found". */
export default function ErrorScreen({ reset }: { error: Error; reset: () => void }) {
  return (
    <main id="main" className="flex min-h-[70dvh] items-center justify-center">
      <PageError reset={reset} />
    </main>
  );
}
