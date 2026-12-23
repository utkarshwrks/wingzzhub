import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/state";
import { featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { QuestionBankScreen } from "@/features/question-bank/question-bank-screen";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Question bank" };

export default async function QuestionBankPage() {
  const me = await requireMe();
  const gate = featureGate(me.features, "question_bank");
  if (gate) return gate;

  const api = await serverApi();
  const loaded = await load(() =>
    Promise.all([
      call(() => api.GET("/api/v1/question-bank/filters")),
      call(() => api.GET("/api/v1/question-bank/summary")),
    ]),
  );
  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="question bank"
        lockedTitle="The question bank is for enrolled students"
      />
    );
  }

  const [options, summary] = loaded.data;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Question bank"
        description="Questions to practise, by company and topic. Try each one before you look at the answer."
      />
      {/* The filters live in the address bar, which the screen reads in the browser. */}
      <Suspense fallback={<Skeleton className="h-96 w-full" />}>
        <QuestionBankScreen options={options} initialSummary={summary} />
      </Suspense>
    </div>
  );
}
