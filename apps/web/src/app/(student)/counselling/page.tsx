import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { CounsellingScreen } from "@/features/counselling/counselling-screen";
import { featureGate } from "@/features/home/locked";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Counselling" };

export default async function CounsellingPage() {
  const me = await requireMe();
  const gate = featureGate(me.features, "counselling");
  if (gate) return gate;

  // Slots and bookings change while the page is open, so the screen loads and
  // reloads them in the browser. The API checks the feature again on each call.
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Counselling"
        description="Book a one-to-one session with a trainer, and see the sessions you have."
      />
      <CounsellingScreen />
    </div>
  );
}
