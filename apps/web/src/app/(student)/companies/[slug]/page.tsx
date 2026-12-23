import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { BackButton, featureGate, PageProblem } from "@/features/home/locked";
import { load, notFoundError } from "@/features/home/server-load";
import { CompanyGuide } from "@/features/question-bank/company-views";
import { SLUG_PATTERN } from "@/features/question-bank/format";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Company guide" };

export default async function CompanyPage({ params }: { params: Promise<{ slug: string }> }) {
  const [me, { slug }] = await Promise.all([requireMe(), params]);
  const gate = featureGate(me.features, "companies");
  if (gate) return gate;

  const api = await serverApi();
  const loaded = await load(() => {
    // A mistyped address is "not found" without asking the API.
    if (slug.length > 60 || !SLUG_PATTERN.test(slug)) throw notFoundError("Company not found.");
    return call(() => api.GET("/api/v1/companies/{slug}", { params: { path: { slug } } }));
  });
  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="company"
        lockedTitle="Company guides are for enrolled students"
        action={<BackButton href="/companies" label="All companies" />}
      />
    );
  }

  const company = loaded.data;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={company.name} back={{ href: "/companies", label: "All companies" }} />
      <CompanyGuide company={company} />
    </div>
  );
}
