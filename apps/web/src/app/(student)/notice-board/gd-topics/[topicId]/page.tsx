import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { featureNavState } from "@/components/shell/nav";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { isUuid } from "@/features/home/access";
import { BackButton, featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "GD topic" };

export default async function GdTopicPage({ params }: { params: Promise<{ topicId: string }> }) {
  const [me, { topicId }] = await Promise.all([requireMe(), params]);
  if (!isUuid(topicId)) notFound();
  const gate = featureGate(me.features, "notice_board");
  if (gate) return gate;

  const back = <BackButton href="/notice-board" label="Back to the notice board" />;
  const api = await serverApi();
  const loaded = await load(() =>
    call(() =>
      api.GET("/api/v1/notice-board/gd-topics/{topic_id}", {
        params: { path: { topic_id: topicId } },
      }),
    ),
  );
  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="GD topic"
        lockedTitle="The notice board is for enrolled students"
        action={back}
      />
    );
  }
  const topic = loaded.data;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={topic.title} description="Group discussion topic" />
      <Card className="p-4 sm:p-6">
        <Badge>{topic.category}</Badge>
        <h2 className="mt-3 text-lg font-semibold">Background</h2>
        {topic.background ? (
          <p className="mt-1.5 break-words whitespace-pre-wrap">{topic.background}</p>
        ) : (
          <p className="text-muted mt-1.5 text-sm">
            No background has been added. Think about both sides before the discussion.
          </p>
        )}
      </Card>
      <div className="flex flex-wrap items-center gap-3">
        {me.features.some((f) => f.key === "gd_brainstorm" && featureNavState(f) === "open") ? (
          <Link href={`/gd?topic=${topic.id}`} className={buttonVariants()}>
            Brainstorm with the bot
          </Link>
        ) : null}
        {back}
      </div>
    </div>
  );
}
