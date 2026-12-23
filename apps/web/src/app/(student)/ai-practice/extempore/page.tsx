import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { ExtemporeScreen } from "@/features/ai-practice/extempore";
import { featureGate } from "@/features/home/locked";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Extempore practice" };

export default async function ExtemporePage() {
  const me = await requireMe();
  const gate = featureGate(me.features, "ai_practice");
  if (gate) return gate;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Extempore practice"
        description="Speak on a topic you have not seen before, then see your pace, filler words and feedback."
        back={{ href: "/ai-practice", label: "AI practice" }}
      />
      <ExtemporeScreen />
    </div>
  );
}
