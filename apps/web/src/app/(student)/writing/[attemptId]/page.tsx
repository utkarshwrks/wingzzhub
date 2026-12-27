import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { AttemptScreen } from "@/features/writing/attempt-screen";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Writing" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function WritingAttemptPage({
  params,
}: {
  params: Promise<{ attemptId: string }>;
}) {
  const [me, { attemptId }] = await Promise.all([requireMe(), params]);
  const gate = featureGate(me.features, "writing");
  if (gate) return gate;
  if (!UUID.test(attemptId)) {
    return <PageProblem problem="not_found" what="this attempt" lockedTitle="" />;
  }

  const api = await serverApi();
  const loaded = await load(() =>
    call(() =>
      api.GET("/api/v1/writing/attempts/{attempt_id}", {
        params: { path: { attempt_id: attemptId } },
      }),
    ),
  );
  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="this attempt"
        lockedTitle="Writing is for enrolled students"
      />
    );
  }
  const detail = loaded.data;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={detail.prompt.title}
        back={{
          href: `/writing?tab=${detail.attempt.status === "submitted" ? "mine" : detail.attempt.kind}`,
          label: "Writing",
        }}
      />
      {/* A new key when the attempt is submitted or reviewed, so the screen starts clean. */}
      <AttemptScreen
        key={`${detail.attempt.id}:${detail.attempt.status}:${detail.review ? "r" : ""}`}
        detail={detail}
      />
    </div>
  );
}
