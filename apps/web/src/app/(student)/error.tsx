"use client";

import { PageError } from "@/components/ui/page-error";

/**
 * Shown inside the app frame when a student page could not be loaded. It says
 * "could not load", never "not found", and the retry asks the server again.
 */
export default function StudentError({ reset }: { error: Error; reset: () => void }) {
  return <PageError reset={reset} refetch />;
}
