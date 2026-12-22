import type { Metadata } from "next";
import { Suspense } from "react";

import { Skeleton } from "@/components/ui/state";
import { FeesScreen } from "@/features/admin/fees/fees-screen";
import { requireAdmin } from "@/features/admin/require-role";

export const metadata: Metadata = { title: "Fees" };

export default async function FeesPage() {
  await requireAdmin();
  // The screen keeps its filters in the address bar, which it reads in the browser.
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <FeesScreen />
    </Suspense>
  );
}
