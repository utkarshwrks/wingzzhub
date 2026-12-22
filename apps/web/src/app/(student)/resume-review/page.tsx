import type { Metadata } from "next";

import { Card, CardBody } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { ResumeUploader } from "@/features/reviews/resume-uploader";
import { SubmissionList } from "@/features/reviews/submission-list";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Resume review" };

export default async function ResumeReviewPage() {
  const me = await requireMe();
  const gate = featureGate(me.features, "resume_review");
  if (gate) return gate;

  const api = await serverApi();
  const loaded = await load(() => call(() => api.GET("/api/v1/reviews/resume")));
  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="resume review"
        lockedTitle="Resume review is for enrolled students"
      />
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Resume review"
        description="Upload your resume and a trainer will send you feedback."
      />
      <Card>
        <CardBody>
          <ResumeUploader />
        </CardBody>
      </Card>
      <section aria-labelledby="resume-history" className="flex flex-col gap-3">
        <h2 id="resume-history" className="text-lg font-semibold">
          Your submissions
        </h2>
        <SubmissionList
          submissions={loaded.data}
          emptyTitle="No resumes sent yet"
          emptyDescription="When you send a resume, it appears here with the trainer's feedback."
        />
      </section>
    </div>
  );
}
