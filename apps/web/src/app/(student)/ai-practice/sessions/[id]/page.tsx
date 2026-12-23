import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { LoadProblem } from "@/components/ui/state";
import { SessionDetailScreen } from "@/features/ai-practice/session-detail";
import { isUuid } from "@/features/home/access";
import { BackButton, featureGate } from "@/features/home/locked";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Practice session" };

export default async function PracticeSessionPage({ params }: { params: Promise<{ id: string }> }) {
  const [me, { id }] = await Promise.all([requireMe(), params]);
  const gate = featureGate(me.features, "ai_practice");
  if (gate) return gate;

  if (!isUuid(id)) {
    return (
      <LoadProblem
        kind="not_found"
        what="practice session"
        action={<BackButton href="/ai-practice" label="AI practice" />}
      />
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Practice session" back={{ href: "/ai-practice", label: "AI practice" }} />
      <SessionDetailScreen sessionId={id} />
    </div>
  );
}
