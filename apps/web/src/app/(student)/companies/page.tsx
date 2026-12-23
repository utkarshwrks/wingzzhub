import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { CompanyList } from "@/features/question-bank/company-views";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Companies" };

export default async function CompaniesPage() {
  const me = await requireMe();
  const gate = featureGate(me.features, "companies");
  if (gate) return gate;

  const api = await serverApi();
  const loaded = await load(() => call(() => api.GET("/api/v1/companies")));
  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="company list"
        lockedTitle="Company guides are for enrolled students"
      />
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Companies"
        description="How each company hires: the rounds, what they test, and tips."
      />
      <CompanyList companies={loaded.data.items} />
    </div>
  );
}
