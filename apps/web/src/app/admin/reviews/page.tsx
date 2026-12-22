import type { Metadata } from "next";
import { Suspense } from "react";

import { Skeleton } from "@/components/ui/state";
import { requireStaff } from "@/features/admin/require-role";
import { QueueScreen } from "@/features/admin/reviews/queue-screen";

export const metadata: Metadata = { title: "Reviews" };

/** Open to admins and trainers. */
export default async function ReviewsPage() {
  await requireStaff();
  // The screen keeps its filters in the address bar, which it reads in the browser.
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <QueueScreen />
    </Suspense>
  );
}
