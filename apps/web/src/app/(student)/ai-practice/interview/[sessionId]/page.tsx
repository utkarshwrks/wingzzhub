import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { LoadProblem } from "@/components/ui/state";
import { InterviewSessionScreen } from "@/features/ai-practice/interview-session";
import { isUuid } from "@/features/home/access";
import { BackButton, featureGate } from "@/features/home/locked";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Mock interview" };

export default async function MockInterviewSessionPage({
  params,
}: {
  params: Promise<{ sessionId: string }>;
}) {
  const [me, { sessionId }] = await Promise.all([requireMe(), params]);
  const gate = featureGate(me.features, "ai_practice");
  if (gate) return gate;

  if (!isUuid(sessionId)) {
    return (
      <LoadProblem
        kind="not_found"
        what="interview"
        action={<BackButton href="/ai-practice" label="AI practice" />}
      />
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Mock interview" back={{ href: "/ai-practice", label: "AI practice" }} />
      <InterviewSessionScreen sessionId={sessionId} />
    </div>
  );
}
