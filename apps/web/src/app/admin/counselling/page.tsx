import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/state";
import { ADMIN_COUNSELLING_TABS } from "@/features/admin/counselling/admin-only/admin-tabs";
import { CounsellingTabs } from "@/features/admin/counselling/counselling-tabs";
import { SessionsScreen } from "@/features/admin/counselling/sessions-screen";
import { requireStaff } from "@/features/admin/require-role";

export const metadata: Metadata = { title: "Counselling" };

/** Open to admins and trainers: the sessions booked with the person signed in. */
export default async function CounsellingSessionsPage() {
  const me = await requireStaff();
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Counselling" description="One-to-one sessions students book with you." />
      <CounsellingTabs
        current="sessions"
        adminTabs={me.role === "admin" ? ADMIN_COUNSELLING_TABS : undefined}
      />
      {/* The screen keeps its filters in the address bar, which it reads in the browser. */}
      <Suspense fallback={<Skeleton className="h-64 w-full" />}>
        <SessionsScreen />
      </Suspense>
    </div>
  );
}
