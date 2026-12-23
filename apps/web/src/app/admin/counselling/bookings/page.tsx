import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/state";
import { BookingsScreen } from "@/features/admin/counselling/bookings-screen";
import { ADMIN_COUNSELLING_TABS } from "@/features/admin/counselling/admin-only/admin-tabs";
import { CounsellingTabs } from "@/features/admin/counselling/counselling-tabs";
import { requireAdmin } from "@/features/admin/require-role";

export const metadata: Metadata = { title: "All bookings" };

/** Admins only: this list carries students' emails and phone numbers. */
export default async function CounsellingBookingsPage() {
  await requireAdmin();
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Counselling" description="Every session booked with any trainer." />
      <CounsellingTabs current="bookings" adminTabs={ADMIN_COUNSELLING_TABS} />
      {/* The screen keeps its filters in the address bar, which it reads in the browser. */}
      <Suspense fallback={<Skeleton className="h-64 w-full" />}>
        <BookingsScreen />
      </Suspense>
    </div>
  );
}
