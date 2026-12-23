import type { Metadata } from "next";
import { Suspense } from "react";

import { QueryProvider } from "@/app/providers";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/state";
import { featureGate, PageProblem } from "@/features/home/locked";
import { load, seed } from "@/features/home/server-load";
import { bankQuery, parseBankFilters } from "@/features/question-bank/filters";
import { QuestionBankScreen } from "@/features/question-bank/question-bank-screen";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Question bank" };

export default async function QuestionBankPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [me, query] = await Promise.all([requireMe(), searchParams]);
  const gate = featureGate(me.features, "question_bank");
  if (gate) return gate;

  // The filters as the screen itself will read them from the address.
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    for (const one of Array.isArray(value) ? value : [value]) {
      if (one !== undefined) params.append(name, one);
    }
  }
  const filters = parseBankFilters(params);

  const api = await serverApi();
  // All three asked at once. The first page of questions is a head start
  // only: if it cannot be had, the screen asks for it in the browser.
  const [loaded, firstPage] = await Promise.all([
    load(() =>
      Promise.all([
        call(() => api.GET("/api/v1/question-bank/filters")),
        call(() => api.GET("/api/v1/question-bank/summary")),
      ]),
    ),
    seed(() =>
      call(() =>
        api.GET("/api/v1/question-bank/questions", {
          params: { query: bankQuery(filters, null) },
        }),
      ),
    ),
  ]);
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
        <QueryProvider>
          <QuestionBankScreen
            options={options}
            initialSummary={summary}
            initialList={firstPage ? { filters, page: firstPage } : undefined}
          />
        </QueryProvider>
      </Suspense>
    </div>
  );
}
