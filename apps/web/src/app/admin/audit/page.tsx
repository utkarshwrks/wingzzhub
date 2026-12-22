import type { Metadata } from "next";
import { Suspense } from "react";

import { Skeleton } from "@/components/ui/state";
import { AuditScreen } from "@/features/admin/audit/audit-screen";
import { requireAdmin } from "@/features/admin/require-role";

export const metadata: Metadata = { title: "Audit log" };

export default async function AuditPage() {
  await requireAdmin();
  // The screen keeps its filters in the address bar, which it reads in the browser.
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <AuditScreen />
    </Suspense>
  );
}
