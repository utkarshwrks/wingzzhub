import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { isUuid } from "@/features/home/access";
import { featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { FitExplanation } from "@/features/opportunities/fit-explanation";
import { ApplyLink, SkillList, SourceLine } from "@/features/opportunities/job-card";
import {
  closesIn,
  KIND_LABEL,
  placeOf,
  postedAgo,
  STRENGTH_LABEL,
  STRENGTH_TONE,
  strengthOf,
} from "@/features/opportunities/logic";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Opening" };

export default async function OpportunityPage({ params }: { params: Promise<{ id: string }> }) {
  const [me, { id }] = await Promise.all([requireMe(), params]);
  if (!isUuid(id)) notFound();
  const gate = featureGate(me.features, "opportunities");
  if (gate) return gate;

  const api = await serverApi();
  const loaded = await load(() =>
    call(() => api.GET("/api/v1/opportunities/{job_id}", { params: { path: { job_id: id } } })),
  );
  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="this opening"
        lockedTitle="Internships and jobs are for enrolled students"
      />
    );
  }
  const job = loaded.data;
  const now = new Date();
  const strength = strengthOf(job.strength);
  const closes = closesIn(job.closes_at, now);
  const back = job.kind === "internship" ? "/opportunities" : "/opportunities?tab=jobs";

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={job.title}
        description={`${job.company} · ${KIND_LABEL[job.kind]} · ${placeOf(job)}`}
        back={{ href: back, label: "Internships and jobs" }}
      />
      <Card className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          {strength ? (
            <Badge tone={STRENGTH_TONE[strength]}>{STRENGTH_LABEL[strength]}</Badge>
          ) : (
            <Badge>Recent</Badge>
          )}
          {job.salary_text ? <Badge>{job.salary_text}</Badge> : null}
          {job.countries.length > 0 ? (
            <Badge>Open to {job.countries.slice(0, 4).join(", ")}</Badge>
          ) : null}
        </div>
        <SkillList label="You have" skills={job.matched_skills} tone="success" />
        <SkillList label="To build" skills={job.missing_skills} />
        <p className="text-muted flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span>{postedAgo(job.posted_at, now)}</span>
          {closes ? <span>{closes}</span> : null}
          <SourceLine job={job} />
        </p>
        <div>
          <ApplyLink job={job} size="md" />
        </div>
        <p className="text-muted text-sm">
          Applying happens on the employer&apos;s own page. WINGZHub never applies for you and never
          sends your resume to anyone.
        </p>
      </Card>

      <FitExplanation
        jobId={job.id}
        initial={job.explanation}
        canExplain={job.can_explain}
        available={job.explain_available}
      />

      <Card className="flex flex-col gap-2 p-4">
        <h2 className="font-semibold">About this opening</h2>
        <p className="text-sm break-words whitespace-pre-line">{job.description}</p>
      </Card>
    </div>
  );
}
