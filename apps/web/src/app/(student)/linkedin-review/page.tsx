import type { Metadata } from "next";

import { QueryProvider } from "@/app/providers";
import { Card, CardBody } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { lockedCopy } from "@/features/home/access";
import { featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { LinkedInForm } from "@/features/reviews/linkedin-form";
import { SubmissionList } from "@/features/reviews/submission-list";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "LinkedIn review" };

export default async function LinkedInReviewPage() {
  const me = await requireMe();
  // Someone with a course is never told to "enrol" for a section their course does not include.
  const enrolled = me.enrollments.some((e) => e.has_access);
  const gate = featureGate(me.features, "linkedin_review", enrolled);
  if (gate) return gate;

  const api = await serverApi();
  const loaded = await load(() => call(() => api.GET("/api/v1/reviews/linkedin")));
  if (!loaded.ok) {
    const lock = lockedCopy(
      me.features.find((f) => f.key === "linkedin_review"),
      enrolled,
      "LinkedIn review is for enrolled students",
    );
    return (
      <PageProblem
        problem={loaded.problem}
        what="LinkedIn review"
        lockedTitle={lock.title}
        lockedDescription={lock.description}
      />
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="LinkedIn review"
        description="Send your profile link and a trainer will tell you how to improve it."
      />
      <Card>
        <CardBody>
          <QueryProvider>
            <LinkedInForm />
          </QueryProvider>
        </CardBody>
      </Card>
      <section aria-labelledby="linkedin-history" className="flex flex-col gap-3">
        <h2 id="linkedin-history" className="text-lg font-semibold">
          Your submissions
        </h2>
        <SubmissionList
          submissions={loaded.data}
          emptyTitle="No profiles sent yet"
          emptyDescription="When you send your profile link, it appears here with the trainer's feedback."
        />
      </section>
    </div>
  );
}
