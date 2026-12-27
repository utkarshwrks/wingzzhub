"use client";

import { Bot } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { api, unwrap } from "@/lib/api/client";

import { leaveIfDeviceError } from "../home/access";

import { KIND_LABEL, writingProblem, type AttemptDetail } from "./logic";
import { ReviewView } from "./review-view";

const loading = () => (
  <p role="status" className="text-muted text-sm">
    Loading…
  </p>
);
// The editor and the timed flow are fetched only for an attempt that is still being written.
const Editor = dynamic(() => import("./editor").then((module) => module.Editor), { loading });
const PpdtFlow = dynamic(() => import("./ppdt-flow").then((module) => module.PpdtFlow), {
  loading,
});

/** One attempt: the timed PPDT flow, the editor, or what was submitted with its review. */
export function AttemptScreen({ detail }: { detail: AttemptDetail }) {
  const { attempt } = detail;
  if (attempt.status === "submitted") return <SubmittedView detail={detail} />;
  // A revision is written without the clock and without the picture.
  if (attempt.kind === "ppdt" && !attempt.revision_of) return <PpdtFlow detail={detail} />;
  return <Editor detail={detail} />;
}

function ReviewPanel({ detail }: { detail: AttemptDetail }) {
  const router = useRouter();
  const { attempt } = detail;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  if (detail.review) return <ReviewView review={detail.review} />;

  const heading = (
    <h2 className="flex flex-wrap items-center gap-2 text-xl font-semibold">
      AI review
      <Badge tone="info">
        <Bot aria-hidden="true" />
        Written by AI
      </Badge>
    </h2>
  );
  if (!detail.ai_review_available) {
    return (
      <section className="flex flex-col gap-2">
        {heading}
        <Alert tone="info" title="Coming soon">
          AI review is not switched on yet. Your writing is saved, and you can ask for a review here
          once it is ready.
        </Alert>
      </section>
    );
  }
  if ((attempt.word_count ?? 0) < detail.min_review_words) {
    return (
      <section className="flex flex-col gap-2">
        {heading}
        <p className="text-muted text-sm">
          This is too short to review. A review needs at least {detail.min_review_words} words.
        </p>
      </section>
    );
  }

  async function ask() {
    setBusy(true);
    setProblem(null);
    try {
      await unwrap(
        api.POST("/api/v1/writing/attempts/{attempt_id}/review", {
          params: { path: { attempt_id: attempt.id } },
        }),
      );
      router.refresh();
    } catch (error) {
      if (leaveIfDeviceError(error)) return;
      setProblem(writingProblem(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="flex flex-col items-start gap-2">
      {heading}
      <p className="text-muted text-sm">
        One review for each submission. It takes a few seconds, and it can be wrong.
      </p>
      {problem ? <Alert tone="warning">{problem}</Alert> : null}
      <Button loading={busy} onClick={() => void ask()}>
        Get my AI review
      </Button>
    </section>
  );
}

function RevisionPanel({ detail }: { detail: AttemptDetail }) {
  const router = useRouter();
  const { attempt } = detail;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  if (attempt.revision_of) {
    return (
      <p className="text-sm">
        This is your revision.{" "}
        <Link className="text-accent underline" href={`/writing/${attempt.revision_of}`}>
          Open the first attempt
        </Link>
      </p>
    );
  }
  if (detail.revision_id) {
    return (
      <Link
        href={`/writing/${detail.revision_id}`}
        className={buttonVariants({ variant: "secondary" })}
      >
        Open my revision
      </Link>
    );
  }
  if (!detail.review) return null;

  async function begin() {
    setBusy(true);
    setProblem(null);
    try {
      const revision = await unwrap(
        api.POST("/api/v1/writing/attempts/{attempt_id}/revision", {
          params: { path: { attempt_id: attempt.id } },
        }),
      );
      router.push(`/writing/${revision.attempt.id}`);
    } catch (error) {
      if (leaveIfDeviceError(error)) return;
      setProblem(writingProblem(error));
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col items-start gap-2">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      <Button variant="secondary" loading={busy} onClick={() => void begin()}>
        Write one revision
      </Button>
      <p className="text-muted text-sm">
        You can revise once, starting from this text
        {attempt.kind === "ppdt" ? ", without the clock or the picture" : ""}.
      </p>
    </div>
  );
}

function SubmittedView({ detail }: { detail: AttemptDetail }) {
  const { attempt } = detail;
  return (
    <div className="flex flex-col gap-6">
      <Card className="flex flex-col gap-3 p-4">
        <p className="text-muted flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <Badge>{KIND_LABEL[attempt.kind]}</Badge>
          {attempt.revision_of ? <Badge tone="info">Revision</Badge> : null}
          <Badge tone="success">Submitted</Badge>
          <span>
            {attempt.word_count ?? 0} {attempt.word_count === 1 ? "word" : "words"}
          </span>
        </p>
        {attempt.late ? (
          <p className="text-sm">Time ran out, so what was last saved was submitted.</p>
        ) : null}
        {attempt.kind === "ppdt" && (attempt.characters.length > 0 || attempt.action) ? (
          <div className="text-sm">
            <p className="font-medium">Your notes</p>
            <ul className="list-disc pl-5">
              {attempt.characters.map((person, index) => (
                <li key={index}>
                  {person.sex}, about {person.age} years, mood {person.mood}
                </li>
              ))}
            </ul>
            {attempt.action ? <p className="break-words">Action: {attempt.action}</p> : null}
          </div>
        ) : null}
        {attempt.body ? (
          <p className="break-words whitespace-pre-wrap">{attempt.body}</p>
        ) : (
          <p className="text-muted">Nothing was written.</p>
        )}
      </Card>

      {detail.model_answer ? (
        <details className="border-border bg-surface rounded-lg border p-4">
          <summary className="min-h-11 cursor-pointer font-semibold">
            Model answer from your trainer
          </summary>
          <p className="mt-2 break-words whitespace-pre-wrap">{detail.model_answer}</p>
        </details>
      ) : null}

      <ReviewPanel detail={detail} />
      <RevisionPanel detail={detail} />
    </div>
  );
}
