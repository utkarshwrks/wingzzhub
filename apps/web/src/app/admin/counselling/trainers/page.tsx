import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { ADMIN_COUNSELLING_TABS } from "@/features/admin/counselling/admin-only/admin-tabs";
import { CounsellingTabs } from "@/features/admin/counselling/counselling-tabs";
import { TrainersScreen } from "@/features/admin/counselling/trainers-screen";
import { requireAdmin } from "@/features/admin/require-role";

export const metadata: Metadata = { title: "Counselling trainers" };

/** Admins only. */
export default async function CounsellingTrainersPage() {
  await requireAdmin();
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Counselling" description="Who takes sessions, and who can be booked." />
      <CounsellingTabs current="trainers" adminTabs={ADMIN_COUNSELLING_TABS} />
      <TrainersScreen />
    </div>
  );
}
