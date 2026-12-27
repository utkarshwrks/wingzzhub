import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { NoticeBoardView } from "@/features/notice-board/notice-board-view";
import { weekParam } from "@/features/notice-board/week";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Notice board" };

const DESCRIPTION = "Topics of the week: GD topics, reading practice and new words.";

export default async function NoticeBoardPage({
  searchParams,
}: {
  searchParams: Promise<{ week?: string | string[] }>;
}) {
  const [me, { week }] = await Promise.all([requireMe(), searchParams]);
  const gate = featureGate(me.features, "notice_board");
  if (gate) return gate;

  const api = await serverApi();
  const loaded = await load(() =>
    call(() =>
      api.GET("/api/v1/notice-board", { params: { query: { week: weekParam(week), limit: 26 } } }),
    ),
  );
  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="notice board"
        lockedTitle="The notice board is for enrolled students"
      />
    );
  }
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Notice board" description={DESCRIPTION} />
      <NoticeBoardView data={loaded.data} />
    </div>
  );
}
