"use client";

import { useRouter } from "next/navigation";
import { startTransition } from "react";

import { Button } from "@/components/ui/button";
import { LoadProblem } from "@/components/ui/state";

/**
 * Shown inside the app frame when a student page could not be loaded. It says
 * "could not load", never "not found", and the retry asks the server again.
 */
export default function StudentError({ reset }: { error: Error; reset: () => void }) {
  const router = useRouter();
  const retry = () =>
    startTransition(() => {
      router.refresh();
      reset();
    });
  return (
    <LoadProblem
      kind="unavailable"
      what="page"
      action={<Button onClick={retry}>Try again</Button>}
    />
  );
}
