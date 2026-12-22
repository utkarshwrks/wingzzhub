import { Trophy } from "lucide-react";
import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/state";
import { formatDateTime, LEVEL_LABEL } from "@/features/home/format";
import { featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { QuizPicker } from "@/features/leaderboard/quiz-picker";
import { Ranking } from "@/features/leaderboard/ranking";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Leaderboard" };

export default async function LeaderboardPage({
  searchParams,
}: {
  searchParams: Promise<{ quiz?: string | string[] }>;
}) {
  const [me, { quiz: asked }] = await Promise.all([requireMe(), searchParams]);
  const gate = featureGate(me.features, "leaderboard");
  if (gate) return gate;

  const api = await serverApi();
  const loaded = await load(async () => {
    const quizzes = await call(() =>
      api.GET("/api/v1/leaderboard/quizzes", { params: { query: { limit: 100 } } }),
    );
    // An unknown or mistyped quiz in the address falls back to the newest one.
    const selected = quizzes.items.find((q) => q.id === asked) ?? quizzes.items[0] ?? null;
    const board = selected
      ? await call(() =>
          api.GET("/api/v1/leaderboard/quizzes/{quiz_id}", {
            params: { path: { quiz_id: selected.id }, query: { limit: 50 } },
          }),
        )
      : null;
    return { quizzes: quizzes.items, selected, board };
  });

  const header = (
    <PageHeader title="Leaderboard" description="Ranked by score, then by the faster time." />
  );
  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="leaderboard"
        lockedTitle="The leaderboard is for enrolled students"
      />
    );
  }

  const { quizzes, selected, board } = loaded.data;
  if (!selected || !board) {
    return (
      <div className="flex flex-col gap-5">
        {header}
        <EmptyState
          icon={<Trophy aria-hidden="true" />}
          title="No leaderboards yet"
          description="A leaderboard appears here once a quiz in one of your courses has opened."
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {header}
      <QuizPicker
        selected={selected.id}
        quizzes={quizzes.map((q) => ({
          id: q.id,
          label: `${q.title} · ${q.course_title}${q.level ? ` · ${LEVEL_LABEL[q.level]}` : ""}`,
        }))}
      />
      <p className="text-muted text-sm">
        {selected.is_closed
          ? `Closed on ${formatDateTime(selected.ends_at)}. This ranking is final.`
          : `Open until ${formatDateTime(selected.ends_at)}. The ranking can still change.`}
        {selected.my_score !== null && selected.my_total !== null
          ? ` Your score: ${selected.my_score} / ${selected.my_total}.`
          : ""}
      </p>
      <Ranking board={board} />
    </div>
  );
}
