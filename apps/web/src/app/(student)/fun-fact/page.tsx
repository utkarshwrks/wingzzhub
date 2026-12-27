import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { FunFactGame } from "@/features/fun-fact/fun-fact-game";
import { featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Fun Fact" };

export default async function FunFactPage({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string | string[] }>;
}) {
  const [me, { mode }] = await Promise.all([requireMe(), searchParams]);
  const gate = featureGate(me.features, "fun_fact");
  if (gate) return gate;

  const api = await serverApi();
  const loaded = await load(() => call(() => api.GET("/api/v1/fun-fact")));
  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="Fun Fact"
        lockedTitle="Fun Fact is for enrolled students"
      />
    );
  }
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Fun Fact" description="Quick word games. Ten questions a round." />
      <FunFactGame home={loaded.data} initialMode={mode === "week" ? "week" : "all"} />
    </div>
  );
}
