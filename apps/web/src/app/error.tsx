"use client";

import { Button } from "@/components/ui/button";
import { LoadProblem } from "@/components/ui/state";

/** Shown when a page could not be loaded. Distinct from "not found". */
export default function ErrorScreen({ reset }: { error: Error; reset: () => void }) {
  return (
    <main id="main" className="flex min-h-[70dvh] items-center justify-center">
      <LoadProblem
        kind="unavailable"
        what="page"
        action={<Button onClick={reset}>Try again</Button>}
      />
    </main>
  );
}
