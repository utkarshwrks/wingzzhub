"use client";

import { useRouter } from "next/navigation";
import { startTransition } from "react";

import { Button } from "./button";
import { LoadProblem } from "./state";

/**
 * What the error boundaries show when a page could not be loaded: "could not
 * load", never "not found", with a way to try again. One component for both
 * boundaries (the whole app, and inside the student frame), so the browser
 * downloads it once.
 *
 * With `refetch`, trying again also asks the server for the page afresh.
 */
export function PageError({ reset, refetch = false }: { reset: () => void; refetch?: boolean }) {
  const router = useRouter();
  const retry = refetch
    ? () =>
        startTransition(() => {
          router.refresh();
          reset();
        })
    : reset;
  return (
    <LoadProblem
      kind="unavailable"
      what="page"
      action={<Button onClick={retry}>Try again</Button>}
    />
  );
}
