"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect } from "react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LoadProblem, Skeleton } from "@/components/ui/state";
import { ApiError } from "@/lib/api/errors";

import { formatDateTime } from "../home/format";

import { aiKeys, aiRetry, getSession, type SessionDetail, type Turn } from "./api";
import { ExtemporeFeedbackView, InterviewFeedbackView } from "./feedback";
import { AiGate, useAiProblems } from "./gate";
import { sessionTitle } from "./landing";
import { KIND_LABEL, PlainText } from "./parts";

export function questionsOf(turns: Turn[]): string[] {
  return turns.filter((turn) => turn.speaker === "interviewer").map((turn) => turn.content);
}

const backToPractice = (
  <Button asChild variant="secondary">
    <Link href="/ai-practice">Back to AI practice</Link>
  </Button>
);

/** What was said, in order. Student and model text alike are plain text. */
export function Transcript({ session }: { session: SessionDetail }) {
  if (session.turns.length === 0) {
    return <p className="text-muted">Nothing was said in this session.</p>;
  }
  return (
    <ol className="flex flex-col gap-3">
      {session.turns.map((turn, index) => {
        const interviewer = turn.speaker === "interviewer";
        const question = questionsOf(session.turns.slice(0, index + 1)).length;
        return (
          <li
            key={turn.position}
            className={
              interviewer
                ? "border-border bg-surface-2 rounded-lg border p-3"
                : "border-border bg-surface rounded-lg border p-3 sm:ml-8"
            }
          >
            <p className="text-muted mb-1 text-sm font-semibold">
              {interviewer
                ? `Interviewer · Question ${question}`
                : session.kind === "extempore"
                  ? "Your speech"
                  : "You"}
            </p>
            <PlainText>{turn.content}</PlainText>
          </li>
        );
      })}
    </ol>
  );
}

function Detail({ sessionId }: { sessionId: string }) {
  const toProblem = useAiProblems();
  const session = useQuery({
    queryKey: aiKeys.session(sessionId),
    queryFn: () => getSession(sessionId),
    retry: aiRetry,
  });
  const error = session.error;
  useEffect(() => {
    if (error) toProblem(error);
  }, [error, toProblem]);

  if (session.isPending) {
    return (
      <div role="status" aria-label="Loading this session" className="flex flex-col gap-3">
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (session.data === undefined) {
    const kind = session.error instanceof ApiError ? session.error.kind : "unavailable";
    const gone = kind === "not_found" || kind === "forbidden" || kind === "invalid";
    return (
      <LoadProblem
        kind={gone ? "not_found" : "unavailable"}
        what="practice session"
        action={
          gone ? (
            backToPractice
          ) : (
            <Button onClick={() => void session.refetch()} loading={session.isRefetching}>
              Try again
            </Button>
          )
        }
      />
    );
  }

  const data = session.data;
  const feedback =
    data.kind === "mock_interview" ? data.interview_feedback : data.extempore_feedback;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-semibold break-words">{sessionTitle(data)}</h2>
        <p className="text-muted flex flex-wrap items-center gap-2 text-sm">
          <span>
            {KIND_LABEL[data.kind]} · {formatDateTime(data.started_at)}
          </span>
          {data.status === "active" ? <Badge tone="info">In progress</Badge> : null}
          {data.status === "abandoned" ? <Badge>Left unfinished</Badge> : null}
        </p>
      </div>

      {data.status === "active" && data.kind === "mock_interview" ? (
        <Alert tone="info" live={false}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>This interview is still open.</span>
            <Button asChild variant="secondary">
              <Link href={`/ai-practice/interview/${data.id}`}>Continue this interview</Link>
            </Button>
          </div>
        </Alert>
      ) : null}

      <section aria-labelledby="ai-transcript" className="flex flex-col gap-3">
        <h3 id="ai-transcript" className="text-lg font-semibold">
          {data.kind === "extempore" ? "What you said" : "The conversation"}
        </h3>
        <Transcript session={data} />
      </section>

      {data.interview_feedback ? (
        <InterviewFeedbackView
          feedback={data.interview_feedback}
          questions={questionsOf(data.turns)}
        />
      ) : null}
      {data.extempore_feedback ? (
        <ExtemporeFeedbackView feedback={data.extempore_feedback} />
      ) : null}
      {!feedback && data.status !== "active" ? (
        <p className="text-muted">This session ended without feedback.</p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button asChild>
          <Link
            href={data.kind === "extempore" ? "/ai-practice/extempore" : "/ai-practice/interview"}
          >
            Practise again
          </Link>
        </Button>
        {backToPractice}
      </div>
    </div>
  );
}

export function SessionDetailScreen({ sessionId }: { sessionId: string }) {
  return <AiGate>{() => <Detail sessionId={sessionId} />}</AiGate>;
}
