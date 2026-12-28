import { Gamepad2 } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/state";
import { BackButton, featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { WordList } from "@/features/notice-board/notice-board-view";
import { weekHref, weekLabel, weekParam } from "@/features/notice-board/week";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Words of the week" };

export default async function BoardWordsPage({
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
      api.GET("/api/v1/notice-board", { params: { query: { week: weekParam(week), limit: 1 } } }),
    ),
  );
  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="word list"
        lockedTitle="The notice board is for enrolled students"
      />
    );
  }
  const data = loaded.data;
  const words = data.board?.words ?? [];
  const isCurrent = data.week_start === data.current_week;
  const canPlay = isCurrent && me.features.some((f) => f.key === "fun_fact" && f.allowed);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Words of the week"
        description={weekLabel(data.week_start)}
        actions={
          canPlay && words.length > 0 ? (
            <Button asChild>
              <Link href="/fun-fact?mode=week">
                <Gamepad2 aria-hidden="true" />
                Play
              </Link>
            </Button>
          ) : undefined
        }
      />
      {words.length === 0 ? (
        <EmptyState
          title="No words for this week"
          description="Check the notice board again soon."
        />
      ) : (
        <Card className="p-4 sm:p-6">
          <WordList words={words} />
        </Card>
      )}
      <div>
        <BackButton
          href={weekHref(data.week_start, data.current_week)}
          label="Back to the notice board"
        />
      </div>
    </div>
  );
}
