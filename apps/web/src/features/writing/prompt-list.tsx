"use client";

import { Clock, Image as ImageIcon, PenLine } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/state";
import { api, unwrap } from "@/lib/api/client";

import { leaveIfDeviceError } from "../home/access";

import { KIND_LABEL, LEVEL_LABEL, writingProblem, type Kind, type PromptCard } from "./logic";

const PPDT_STEPS =
  "PPDT is timed by the server: 30 seconds to look at the picture, 1 minute to note the characters and the action, and 4 minutes to write the story. The picture is shown once.";

function Status({ prompt }: { prompt: PromptCard }) {
  const attempt = prompt.attempt;
  if (!attempt) return null;
  if (attempt.status === "draft") return <Badge tone="warning">In progress</Badge>;
  if (attempt.revision_status === "draft")
    return <Badge tone="warning">Revision in progress</Badge>;
  if (attempt.has_review) return <Badge tone="success">Reviewed</Badge>;
  return <Badge tone="info">Submitted</Badge>;
}

/** The prompts of one kind. Starting one makes the attempt on the server, then opens it. */
export function PromptList({ kind, prompts }: { kind: Kind; prompts: PromptCard[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  async function start(prompt: PromptCard) {
    setBusy(prompt.id);
    setProblem(null);
    try {
      const detail = await unwrap(
        api.POST("/api/v1/writing/prompts/{prompt_id}/attempt", {
          params: { path: { prompt_id: prompt.id } },
        }),
      );
      router.push(`/writing/${detail.attempt.id}`);
    } catch (error) {
      if (leaveIfDeviceError(error)) return;
      setProblem(writingProblem(error));
      setBusy(null);
    }
  }

  if (prompts.length === 0) {
    return (
      <EmptyState
        icon={<PenLine aria-hidden="true" />}
        title={`No ${KIND_LABEL[kind]} prompts yet`}
        description="Your trainers have not published any. Check again soon."
      />
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {kind === "ppdt" ? <Alert tone="info">{PPDT_STEPS}</Alert> : null}
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      <ul className="flex flex-col gap-3">
        {prompts.map((prompt) => {
          const attempt = prompt.attempt;
          const open = attempt?.revision_status === "draft" ? attempt.revision_id : attempt?.id;
          const resume = attempt?.status === "draft" || attempt?.revision_status === "draft";
          // The spoken name starts with the words on the button, then says which prompt.
          const openText = resume ? "Continue" : "Open my attempt";
          const startText = prompt.time_limit_minutes ? "Start (the timer begins)" : "Start";
          return (
            <li key={prompt.id}>
              <Card className="flex flex-col gap-2 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="min-w-0 font-semibold break-words">{prompt.title}</h2>
                  <Status prompt={prompt} />
                </div>
                <p className="text-muted flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <span>{LEVEL_LABEL[prompt.level]}</span>
                  <span>
                    {prompt.min_words} to {prompt.max_words} words
                  </span>
                  {prompt.time_limit_minutes ? (
                    <span className="inline-flex items-center gap-1">
                      <Clock className="size-4" aria-hidden="true" />
                      {prompt.time_limit_minutes} minutes
                    </span>
                  ) : null}
                  {prompt.has_picture && kind !== "ppdt" ? (
                    <span className="inline-flex items-center gap-1">
                      <ImageIcon className="size-4" aria-hidden="true" />
                      With a picture
                    </span>
                  ) : null}
                </p>
                {prompt.instructions ? (
                  <p className="line-clamp-3 text-sm break-words whitespace-pre-line">
                    {prompt.instructions}
                  </p>
                ) : null}
                <div className="mt-1">
                  {open ? (
                    <Link
                      href={`/writing/${open}`}
                      className={buttonVariants({ variant: "secondary", size: "sm" })}
                      aria-label={`${openText}: ${prompt.title}`}
                    >
                      {openText}
                    </Link>
                  ) : (
                    <Button
                      size="sm"
                      loading={busy === prompt.id}
                      disabled={busy !== null && busy !== prompt.id}
                      aria-label={`${startText}: ${prompt.title}`}
                      onClick={() => void start(prompt)}
                    >
                      {startText}
                    </Button>
                  )}
                </div>
              </Card>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
