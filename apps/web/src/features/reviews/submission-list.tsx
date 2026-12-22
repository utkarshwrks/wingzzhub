import { Inbox } from "lucide-react";

import { Badge, type BadgeProps } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/state";
import type { components } from "@/lib/api/schema";

import { ExternalLink } from "../home/external-link";
import { formatDateTime } from "../home/format";

type MySubmission = components["schemas"]["MySubmission"];

const STATUS: Record<MySubmission["status"], { label: string; tone: BadgeProps["tone"] }> = {
  pending: { label: "Waiting for review", tone: "warning" },
  in_review: { label: "Being reviewed", tone: "info" },
  reviewed: { label: "Reviewed", tone: "success" },
};

/** Past submissions, newest first as the API returns them, with the trainer's feedback. */
export function SubmissionList({
  submissions,
  emptyTitle,
  emptyDescription,
}: {
  submissions: MySubmission[];
  emptyTitle: string;
  emptyDescription: string;
}) {
  if (submissions.length === 0) {
    return (
      <EmptyState
        icon={<Inbox aria-hidden="true" />}
        title={emptyTitle}
        description={emptyDescription}
      />
    );
  }
  return (
    <ul className="flex flex-col gap-3">
      {submissions.map((submission) => {
        const status = STATUS[submission.status];
        return (
          <li key={submission.id} className="border-border bg-surface rounded-lg border p-4">
            <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
              <h3 className="min-w-0 font-semibold break-all">
                {submission.kind === "linkedin" ? (
                  <ExternalLink href={submission.url}>
                    {submission.url ?? "LinkedIn profile"}
                  </ExternalLink>
                ) : (
                  (submission.file_name ?? "Resume")
                )}
              </h3>
              <Badge tone={status.tone}>{status.label}</Badge>
            </div>
            <p className="text-muted mt-1 text-sm">
              Sent {formatDateTime(submission.created_at)}
              {submission.course_title ? ` · ${submission.course_title}` : ""}
            </p>
            {submission.feedback ? (
              <div className="bg-surface-2 mt-3 rounded-md p-3">
                <p className="text-sm font-semibold">
                  Trainer feedback
                  {submission.reviewed_at ? (
                    <span className="text-muted font-normal">
                      {" "}
                      · {formatDateTime(submission.reviewed_at)}
                    </span>
                  ) : null}
                </p>
                <p className="mt-1 text-sm break-words whitespace-pre-wrap">
                  {submission.feedback}
                </p>
              </div>
            ) : (
              <p className="text-muted mt-3 text-sm">
                {submission.status === "reviewed"
                  ? "Reviewed. No written feedback was left."
                  : "Feedback will appear here when a trainer has reviewed it."}
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
