"use client";

import Link from "next/link";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { api, unwrap } from "@/lib/api/client";

import { leaveIfDeviceError } from "../home/access";

import { opportunityProblem, type JobExplanation } from "./logic";

function Points({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <h3 className="text-sm font-semibold">{title}</h3>
      <ul className="mt-1 list-disc pl-5 text-sm">
        {items.map((item) => (
          <li key={item} className="break-words">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** "Why this fits and how to improve my chances": asked for, never made on its own. */
export function FitExplanation({
  jobId,
  initial,
  canExplain,
  available,
}: {
  jobId: string;
  initial: JobExplanation | null;
  canExplain: boolean;
  available: boolean;
}) {
  const [told, setTold] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function ask() {
    setBusy(true);
    setProblem(null);
    try {
      setTold(
        await unwrap(
          api.POST("/api/v1/opportunities/{job_id}/explanation", {
            params: { path: { job_id: jobId } },
          }),
        ),
      );
    } catch (error) {
      if (!leaveIfDeviceError(error)) setProblem(opportunityProblem(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="flex flex-col gap-3 p-4">
      <h2 className="font-semibold">Why this fits and how to improve my chances</h2>
      {told ? (
        <>
          <p className="text-sm break-words">{told.summary}</p>
          <Points title="Why it fits" items={told.why_it_fits} />
          <Points title="Gaps" items={told.gaps} />
          <Points title="What to do next" items={told.next_steps} />
          <p className="text-muted text-sm">
            Written by AI from your career profile and this listing only. Check it against the
            listing before you rely on it.
          </p>
        </>
      ) : !canExplain ? (
        <p className="text-sm">
          Save a career profile and tick &ldquo;Use my resume to suggest opportunities&rdquo; to ask
          for this.{" "}
          <Link href="/opportunities/profile" className="text-accent underline underline-offset-4">
            Open my career profile
          </Link>
        </p>
      ) : !available ? (
        <p className="text-sm">
          This is coming soon. The skills above are already compared for you.
        </p>
      ) : (
        <>
          <p className="text-muted text-sm">
            An AI compares your career profile with this listing. Your name and contact details are
            never sent. You can ask a few times a day.
          </p>
          {problem ? <Alert tone="danger">{problem}</Alert> : null}
          <div>
            <Button size="sm" variant="secondary" loading={busy} onClick={() => void ask()}>
              Explain this match
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}
