import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { OutboxSection } from "@/features/admin/settings/outbox-section";
import { SettingsScreen } from "@/features/admin/settings/settings-screen";
import { requireAdmin } from "@/features/admin/require-role";

export const metadata: Metadata = { title: "Settings" };

/** Admins only. */
export default async function SettingsPage() {
  await requireAdmin();
  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        title="Settings"
        description="The limits you can tune, and the emails WINGZHub sends."
      />
      <SettingsScreen />
      <OutboxSection />
    </div>
  );
}
