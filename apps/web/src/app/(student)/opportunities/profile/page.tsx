import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { ProfileEditor } from "@/features/opportunities/profile-editor";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "My career profile" };

export default async function CareerProfilePage() {
  const me = await requireMe();
  const gate = featureGate(me.features, "opportunities");
  if (gate) return gate;

  const api = await serverApi();
  const loaded = await load(() => call(() => api.GET("/api/v1/opportunities/profile")));
  const header = (
    <PageHeader
      title="My career profile"
      description="What openings are matched against. It is made from your resume, you check it before it is used, and only you can see it."
      back={{ href: "/opportunities", label: "Internships and jobs" }}
    />
  );
  if (!loaded.ok) {
    return (
      <div className="flex flex-col gap-5">
        {header}
        <PageProblem
          problem={loaded.problem}
          what="your career profile"
          lockedTitle="Internships and jobs are for enrolled students"
        />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-5">
      {header}
      <ProfileEditor initial={loaded.data} />
    </div>
  );
}
