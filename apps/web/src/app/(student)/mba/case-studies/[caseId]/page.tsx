import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { MbaFileButton } from "@/features/corners/mba-file-button";
import { isUuid } from "@/features/home/access";
import { formatBytes } from "@/features/home/format";
import { BackButton, featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Case study" };

export default async function CaseStudyPage({ params }: { params: Promise<{ caseId: string }> }) {
  const [me, { caseId }] = await Promise.all([requireMe(), params]);
  if (!isUuid(caseId)) notFound();
  const gate = featureGate(me.features, "mba_corner");
  if (gate) return gate;

  const back = <BackButton href="/mba" label="Back to the MBA corner" />;
  const api = await serverApi();
  const loaded = await load(() =>
    call(() =>
      api.GET("/api/v1/mba/case-studies/{case_id}", { params: { path: { case_id: caseId } } }),
    ),
  );
  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="case study"
        lockedTitle="The MBA corner is for MBA students"
        lockedDescription="Contact WINGZ Academy to join the MBA course."
        action={back}
      />
    );
  }
  const study = loaded.data;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={study.title} description="Case study" />
      <Card className="p-4 sm:p-6">
        <Badge>{study.topic}</Badge>
        <p className="mt-3 font-semibold break-words whitespace-pre-wrap">{study.summary}</p>
        {study.body ? (
          <p className="mt-3 leading-relaxed break-words whitespace-pre-wrap">{study.body}</p>
        ) : null}
        {study.has_pdf ? (
          <div className="border-border mt-4 border-t pt-4">
            <MbaFileButton kind="case-studies" id={study.id} title={study.title} />
            <p className="text-muted mt-1.5 text-sm break-all">
              {[study.pdf_name, formatBytes(study.pdf_size_bytes)].filter(Boolean).join(" · ")}
            </p>
          </div>
        ) : null}
      </Card>
      {study.questions.length > 0 ? (
        <Card className="p-4 sm:p-6">
          <h2 className="text-lg font-semibold">Discussion questions</h2>
          <ol className="mt-2 list-decimal pl-5">
            {study.questions.map((question, index) => (
              <li key={index} className="py-1 break-words">
                {question}
              </li>
            ))}
          </ol>
        </Card>
      ) : null}
      <div>{back}</div>
    </div>
  );
}
