import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/ui/page-header";
import { GdSessionView } from "@/features/gd/gd-session";
import { isUuid } from "@/features/home/access";
import { featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "GD notes" };

export default async function GdSessionPage({
  params,
}: {
  params: Promise<{ sessionId: string }>;
}) {
  const [me, { sessionId }] = await Promise.all([requireMe(), params]);
  if (!isUuid(sessionId)) notFound();
  const gate = featureGate(me.features, "gd_brainstorm");
  if (gate) return gate;

  const api = await serverApi();
  const loaded = await load(() =>
    call(() =>
      api.GET("/api/v1/gd/sessions/{session_id}", {
        params: { path: { session_id: sessionId } },
      }),
    ),
  );
  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="this session"
        lockedTitle="GD brainstorming is for enrolled students"
      />
    );
  }
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={loaded.data.topic_title}
        description="Brainstorming with the bot"
        back={{ href: "/gd?tab=notes", label: "My GD notes" }}
      />
      <GdSessionView session={loaded.data} />
    </div>
  );
}
