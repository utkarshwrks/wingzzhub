import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { FeesView } from "@/features/fees/fees-view";
import { featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "My fees" };

const PAGE_SIZE = 10;

export default async function FeesPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  const [me, { page: asked }] = await Promise.all([requireMe(), searchParams]);
  const gate = featureGate(me.features, "fees");
  if (gate) return gate;

  const page = Math.max(1, Number.parseInt(typeof asked === "string" ? asked : "1", 10) || 1);
  const api = await serverApi();
  const loaded = await load(() =>
    Promise.all([
      call(() => api.GET("/api/v1/me/fees")),
      call(() =>
        api.GET("/api/v1/me/payments", {
          params: { query: { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE } },
        }),
      ),
    ]),
  );
  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="fee summary"
        lockedTitle="Fees are shown to enrolled students"
      />
    );
  }

  const [fees, payments] = loaded.data;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="My fees" description="What you owe, what you have paid, and when." />
      <FeesView
        fees={fees}
        payments={payments.items}
        paymentsPage={payments.page}
        page={page}
        pageSize={PAGE_SIZE}
      />
    </div>
  );
}
