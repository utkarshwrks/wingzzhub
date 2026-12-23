"use client";

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { FileText, Play, Send, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-dialog";
import { Field, Textarea, fieldDescribedBy } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { QueryState } from "@/components/ui/query-state";
import { Skeleton } from "@/components/ui/state";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { isSubmissionFileLink } from "@/lib/security";

import { useUnsavedGuard } from "../content/shared/use-unsaved-guard";
import { errorMessage, formatDateTime } from "../format";
import { adminKeys, type Schemas } from "../queries";

import { KIND_LABEL, STATUS_LABEL, STATUS_TONE } from "./filters";
import { SubmissionLink } from "./submission-link";

type QueueItem = Schemas["QueueItem"];

const BACK = { href: "/admin/reviews", label: "Review queue" };
export const FEEDBACK_MAX = 10_000;

/**
 * Feedback being written, by submission id. It is kept in the signed-in
 * session's query client, not in a module variable: moving to the queue and
 * back does not lose it, it is never written to browser storage, and it is
 * wiped with everything else when the user signs out (the client is cleared),
 * so the next account on this browser can never see it.
 */
const DRAFTS_KEY = ["admin", "review-draft"] as const;
const draftKey = (id: string) => [...DRAFTS_KEY, id] as const;

export const reviewDrafts = {
  get(client: QueryClient, id: string): string | undefined {
    return client.getQueryData<string>(draftKey(id));
  },
  set(client: QueryClient, id: string, text: string): void {
    // Nothing watches these entries, so without this they would be dropped after a few minutes.
    client.setQueryDefaults(DRAFTS_KEY, { gcTime: Infinity, staleTime: Infinity });
    client.setQueryData(draftKey(id), text);
  },
  drop(client: QueryClient, id: string): void {
    client.removeQueries({ queryKey: draftKey(id), exact: true });
  },
};

function fileSize(bytes: number | null): string {
  if (bytes === null) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function ResumeFile({ item }: { item: QueueItem }) {
  const [link, setLink] = useState<string | null>(null);
  const open = useMutation({
    mutationFn: () =>
      unwrap(
        api.POST("/api/v1/staff/submissions/{submission_id}/file-link", {
          params: { path: { submission_id: item.id } },
        }),
      ),
    onSuccess: (result) => {
      // Only a file link on our own site, under the API, is ever opened.
      const path = isSubmissionFileLink(result.url) ? result.url : null;
      setLink(path);
      if (path) window.open(path, "_blank", "noopener,noreferrer");
    },
  });

  return (
    <div className="flex flex-col gap-2">
      <p className="break-all">
        <span className="font-medium">{item.file_name ?? "Resume"}</span>
        {item.size_bytes !== null ? (
          <span className="text-muted"> · {fileSize(item.size_bytes)}</span>
        ) : null}
      </p>
      <div>
        <Button variant="secondary" loading={open.isPending} onClick={() => open.mutate()}>
          <FileText aria-hidden="true" />
          Open resume
        </Button>
      </div>
      {open.isError ? <Alert tone="danger">{errorMessage(open.error)}</Alert> : null}
      {open.isSuccess && !link ? (
        <Alert tone="danger">The file link was not valid. Please try again.</Alert>
      ) : null}
      {link ? (
        <p className="text-sm" role="status">
          The resume opens in a new tab. If nothing opened,{" "}
          <a
            href={link}
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent underline underline-offset-4"
          >
            open it here
          </a>
          . The link works for a few minutes, only for you.
        </p>
      ) : null}
    </div>
  );
}

/** What was sent, by whom. Plain text and safe links only. */
export function SubmissionCard({ item }: { item: QueueItem }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{KIND_LABEL[item.kind]}</CardTitle>
        <Badge tone={STATUS_TONE[item.status]}>{STATUS_LABEL[item.status]}</Badge>
      </CardHeader>
      <CardBody className="flex flex-col gap-4">
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-muted">Student</dt>
            <dd className="font-medium">{item.student_name}</dd>
            <dd className="text-muted break-all">{item.student_email}</dd>
          </div>
          <div>
            <dt className="text-muted">Course</dt>
            <dd className="font-medium">{item.course_title ?? "Not linked to a course"}</dd>
          </div>
          <div>
            <dt className="text-muted">Received</dt>
            <dd className="font-medium">{formatDateTime(item.created_at)}</dd>
          </div>
          {item.reviewer_name ? (
            <div>
              <dt className="text-muted">
                {item.status === "reviewed" ? "Reviewed by" : "Being reviewed by"}
              </dt>
              <dd className="font-medium">
                {item.reviewer_name}
                {item.reviewed_at ? ` on ${formatDateTime(item.reviewed_at)}` : ""}
              </dd>
            </div>
          ) : null}
        </dl>
        {item.kind === "linkedin" ? <SubmissionLink url={item.url} /> : <ResumeFile item={item} />}
      </CardBody>
    </Card>
  );
}

function FeedbackForm({ item, onSaved }: { item: QueueItem; onSaved: (item: QueueItem) => void }) {
  const toast = useToast();
  const client = useQueryClient();
  const [text, setText] = useState(() => reviewDrafts.get(client, item.id) ?? item.feedback ?? "");
  const [touched, setTouched] = useState(false);
  const path = { params: { path: { submission_id: item.id } } };

  const start = useMutation({
    mutationFn: () => unwrap(api.POST("/api/v1/staff/submissions/{submission_id}/start", path)),
    onSuccess: (next) => {
      toast.success("Marked as being reviewed by you.");
      onSaved(next);
    },
  });
  const send = useMutation({
    mutationFn: (feedback: string) =>
      unwrap(
        api.POST("/api/v1/staff/submissions/{submission_id}/review", {
          ...path,
          body: { feedback },
        }),
      ),
    onSuccess: (next) => {
      reviewDrafts.drop(client, item.id);
      setText(next.feedback ?? "");
      setTouched(false);
      toast.success(
        item.status === "reviewed"
          ? "Feedback updated. The student sees the new text."
          : "Feedback sent. The student can read it now.",
      );
      onSaved(next);
    },
  });

  const trimmed = text.trim();
  const reviewed = item.status === "reviewed";
  const unsent = trimmed !== (item.feedback ?? "").trim();
  // Leaving (the "Review queue" link, any menu link, closing the tab) with
  // feedback that was typed and not sent asks first.
  useUnsavedGuard(
    unsent && trimmed.length > 0 && !send.isPending,
    "The feedback you wrote has not been sent. Leave anyway?",
  );
  const apiField =
    send.error instanceof ApiError
      ? send.error.details.find((d) => d.field === "feedback")?.message
      : undefined;
  const error =
    trimmed.length > FEEDBACK_MAX
      ? `Feedback can be at most ${FEEDBACK_MAX.toLocaleString("en-IN")} characters.`
      : touched && trimmed.length === 0
        ? "Write some feedback before sending."
        : apiField;
  const hint = "Plain text. The student sees exactly what you write, with your line breaks.";

  return (
    <Card>
      <CardHeader>
        <CardTitle>Feedback</CardTitle>
        {item.status === "pending" ? (
          <Button
            variant="secondary"
            size="sm"
            loading={start.isPending}
            onClick={() => start.mutate()}
          >
            <Play aria-hidden="true" />
            Start review
          </Button>
        ) : null}
      </CardHeader>
      <CardBody>
        <form
          noValidate
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (trimmed.length === 0 || trimmed.length > FEEDBACK_MAX || send.isPending) return;
            send.mutate(trimmed);
          }}
        >
          {item.status === "pending" ? (
            <p className="text-muted text-sm">
              &quot;Start review&quot; shows the student and the rest of the team that you are
              looking at this. You can also write and send feedback straight away.
            </p>
          ) : null}
          {start.isError ? <Alert tone="danger">{errorMessage(start.error)}</Alert> : null}
          {send.isError && !apiField ? (
            <Alert tone="danger" title="The feedback was not sent">
              {errorMessage(send.error)} What you wrote is still here.
            </Alert>
          ) : null}
          <Field id="feedback" label="Feedback for the student" hint={hint} error={error}>
            <Textarea
              id="feedback"
              rows={10}
              value={text}
              aria-invalid={Boolean(error)}
              aria-describedby={`${fieldDescribedBy("feedback", hint, error) ?? ""} feedback-count`.trim()}
              onChange={(event) => {
                setText(event.target.value);
                reviewDrafts.set(client, item.id, event.target.value);
                if (send.isError) send.reset();
              }}
            />
          </Field>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p id="feedback-count" className="text-muted text-sm tabular-nums">
              {trimmed.length.toLocaleString("en-IN")} / {FEEDBACK_MAX.toLocaleString("en-IN")}{" "}
              characters
              {unsent && trimmed.length > 0 ? " · not sent yet" : ""}
            </p>
            <Button type="submit" loading={send.isPending} disabled={reviewed && !unsent}>
              <Send aria-hidden="true" />
              {reviewed ? "Update feedback" : "Send feedback"}
            </Button>
          </div>
          {reviewed ? (
            <p className="text-muted text-sm">
              This submission is reviewed. Changing the text replaces the feedback the student sees
              and records you as the reviewer.
            </p>
          ) : (
            <p className="text-muted text-sm">
              Sending marks the submission as reviewed. You can still change the feedback later.
            </p>
          )}
        </form>
      </CardBody>
    </Card>
  );
}

/** One submission: what was sent, the feedback form, and (admins only) delete. */
export function ReviewScreen({ id, canDelete }: { id: string; canDelete: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const client = useQueryClient();
  const submission = useQuery({
    queryKey: adminKeys.submission(id),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/staff/submissions/{submission_id}", {
          params: { path: { submission_id: id } },
        }),
      ),
  });

  const saved = (next: QueueItem) => {
    client.setQueryData(adminKeys.submission(id), next);
    void client.invalidateQueries({ queryKey: adminKeys.queue });
    void client.invalidateQueries({ queryKey: adminKeys.overview });
  };

  const remove = useMutation({
    mutationFn: () =>
      unwrap(
        api.DELETE("/api/v1/admin/submissions/{submission_id}", {
          params: { path: { submission_id: id } },
        }),
      ),
    onSuccess: () => {
      reviewDrafts.drop(client, id);
      void client.invalidateQueries({ queryKey: adminKeys.queue });
      void client.invalidateQueries({ queryKey: adminKeys.overview });
      toast.success("Submission deleted.");
      router.push("/admin/reviews");
    },
  });

  return (
    <QueryState
      query={submission}
      what="submission"
      loading={
        <div role="status" aria-label="Loading submission" className="flex flex-col gap-5">
          <PageHeader title="Review" back={BACK} />
          <Skeleton className="h-44 w-full" />
          <Skeleton className="h-72 w-full" />
        </div>
      }
    >
      {(item) => (
        <div className="flex flex-col gap-5">
          <PageHeader title={`${KIND_LABEL[item.kind]} from ${item.student_name}`} back={BACK} />
          <SubmissionCard item={item} />
          <FeedbackForm item={item} onSaved={saved} />
          {canDelete ? (
            <Card>
              <CardHeader>
                <CardTitle>Delete</CardTitle>
              </CardHeader>
              <CardBody className="flex flex-col gap-3">
                <p className="text-muted text-sm">
                  For submissions sent by mistake. Only admins can delete.
                </p>
                <div>
                  <ConfirmButton
                    title="Delete this submission?"
                    description={`The ${
                      item.kind === "resume" ? "resume file" : "LinkedIn address"
                    } from ${item.student_name} and any feedback on it are removed for good. The student no longer sees it. This cannot be undone.`}
                    confirmLabel="Delete submission"
                    error={remove.isError ? errorMessage(remove.error) : undefined}
                    onOpenChange={(open) => (open ? undefined : remove.reset())}
                    onConfirm={() => remove.mutateAsync()}
                  >
                    <Trash2 aria-hidden="true" />
                    Delete submission
                  </ConfirmButton>
                </div>
              </CardBody>
            </Card>
          ) : null}
        </div>
      )}
    </QueryState>
  );
}
