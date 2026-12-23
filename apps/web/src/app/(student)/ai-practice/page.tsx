import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { LandingScreen } from "@/features/ai-practice/landing";
import { featureGate } from "@/features/home/locked";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "AI practice" };

export default async function AiPracticePage() {
  const me = await requireMe();
  const gate = featureGate(me.features, "ai_practice");
  if (gate) return gate;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="AI practice"
        description="Practise interviews and speaking with an AI coach, and get feedback straight away."
      />
      <LandingScreen />
    </div>
  );
}
