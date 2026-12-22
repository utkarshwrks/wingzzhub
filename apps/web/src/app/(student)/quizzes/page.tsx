import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { QuizList } from "@/features/quiz/quiz-list";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Quizzes" };

const PAGE_SIZE = 20;

export default async function QuizzesPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  const [me, { page: asked }] = await Promise.all([requireMe(), searchParams]);
  const gate = featureGate(me.features, "quiz");
  if (gate) return gate;

  const page = Math.max(1, Number.parseInt(typeof asked === "string" ? asked : "1", 10) || 1);
  const api = await serverApi();
  const loaded = await load(() =>
    call(() =>
      api.GET("/api/v1/quizzes", {
        params: { query: { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE } },
      }),
    ),
  );
  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="quiz list"
        lockedTitle="Quizzes are for enrolled students"
      />
    );
  }

  const { items, page: meta } = loaded.data;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Quizzes"
        description="One attempt each. The timer starts when you press Start."
      />
      <QuizList quizzes={items} />
      <Pagination
        page={page}
        pageSize={PAGE_SIZE}
        total={meta.total}
        href={(target) => (target === 1 ? "/quizzes" : `/quizzes?page=${target}`)}
      />
    </div>
  );
}
