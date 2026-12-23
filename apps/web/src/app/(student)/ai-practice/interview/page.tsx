import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { InterviewSetupScreen } from "@/features/ai-practice/interview-setup";
import { featureGate } from "@/features/home/locked";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Mock interview" };

export default async function MockInterviewPage() {
  const me = await requireMe();
  const gate = featureGate(me.features, "ai_practice");
  if (gate) return gate;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Mock interview"
        description="Choose a job role and, if you like, a company. The AI interviewer asks one question at a time."
        back={{ href: "/ai-practice", label: "AI practice" }}
      />
      <InterviewSetupScreen />
    </div>
  );
}
