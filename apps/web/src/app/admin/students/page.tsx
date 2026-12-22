import type { Metadata } from "next";
import { Suspense } from "react";

import { Skeleton } from "@/components/ui/state";
import { requireAdmin } from "@/features/admin/require-role";
import { StudentsScreen } from "@/features/admin/students/students-screen";

export const metadata: Metadata = { title: "Students" };

export default async function StudentsPage() {
  await requireAdmin();
  // The screen keeps its filters in the address bar, which it reads in the browser.
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <StudentsScreen />
    </Suspense>
  );
}
