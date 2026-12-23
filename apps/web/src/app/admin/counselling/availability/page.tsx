import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { AvailabilityEditor } from "@/features/admin/counselling/availability-editor";
import { CounsellingTabs } from "@/features/admin/counselling/counselling-tabs";
import { requireStaff } from "@/features/admin/require-role";

export const metadata: Metadata = { title: "My availability" };

/** Open to admins and trainers: their own profile, weekly hours and time off. */
export default async function CounsellingAvailabilityPage() {
  const me = await requireStaff();
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Counselling"
        description="When students can book you, and the link they join with."
      />
      <CounsellingTabs current="availability" admin={me.role === "admin"} />
      <AvailabilityEditor scope={{ kind: "self" }} />
    </div>
  );
}
