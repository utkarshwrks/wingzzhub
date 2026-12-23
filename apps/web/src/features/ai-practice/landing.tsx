"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronRight, History, MessagesSquare, Mic } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";

import { formatDateTime } from "../home/format";

import {
  aiKeys,
  aiRetry,
  listSessions,
  type AiStatus,
  type SessionItem,
  type SessionPage,
  type UsageToday,
} from "./api";
import { AiGate, useAiProblems } from "./gate";
import { KIND_LABEL, usageFor, usageText } from "./parts";
import { HISTORY_PAGE, type LandingSeed } from "./seed";

const PAGE = HISTORY_PAGE;
const MAX_PAGE = 100;

/** A session left before anything was said has nothing to show. */
export function visibleSessions(items: SessionItem[]): SessionItem[] {
  return items.filter((item) => !(item.status === "abandoned" && item.student_turns === 0));
}

export function sessionTitle(item: SessionItem): string {
  if (item.kind === "extempore") return item.topic ?? "Extempore";
  const role = item.role ?? "Mock interview";
  return item.company_name ? `${role} · ${item.company_name}` : role;
}

export function sessionHref(item: SessionItem): string {
  return item.kind === "mock_interview" && item.status === "active"
    ? `/ai-practice/interview/${item.id}`
    : `/ai-practice/sessions/${item.id}`;
}

const STATUS_BADGE = {
  finished: { tone: "success", label: "Feedback ready" },
  active: { tone: "info", label: "In progress" },
  abandoned: { tone: "neutral", label: "Left unfinished" },
} as const;

function ToolCard({
  icon,
  title,
  description,
  usage,
  href,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  usage: UsageToday | null;
  href: string;
  action: string;
}) {
  const none = usage !== null && usage.remaining !== null && usage.remaining <= 0;
  return (
    <Card>
      <CardBody className="flex h-full flex-col gap-3">
        <div className="flex items-center gap-3">
          <span className="bg-accent-soft text-on-accent-soft flex size-11 shrink-0 items-center justify-center rounded-full [&_svg]:size-5">
            {icon}
          </span>
          <h2 className="text-lg font-semibold">{title}</h2>
        </div>
        <p className="text-muted">{description}</p>
        <p className="text-sm font-medium">{usageText(usage)}</p>
        <div className="mt-auto pt-1">
          {none ? (
            <p className="text-muted text-sm">
              You have used today&apos;s practice sessions. Come back tomorrow.
            </p>
          ) : (
            <Button asChild size="lg" block>
              <Link href={href}>{action}</Link>
            </Button>
          )}
        </div>
      </CardBody>
    </Card>
  );
}

function HistoryList({ initial }: { initial?: SessionPage }) {
  const [limit, setLimit] = useState(PAGE);
  // When this screen opened: what the server sent is that old, and no older.
  const [openedAt] = useState(() => Date.now());
  const sessions = useQuery({
    queryKey: aiKeys.sessions(limit),
    queryFn: () => listSessions(limit),
    placeholderData: keepPreviousData,
    retry: aiRetry,
    // The server sent the first page only.
    initialData: limit === PAGE ? initial : undefined,
    initialDataUpdatedAt: openedAt,
  });
  // "Coming soon" from this call replaces the whole tool, as from any other.
  const toProblem = useAiProblems();
  const error = sessions.error;
  useEffect(() => {
    if (error) toProblem(error);
  }, [error, toProblem]);

  return (
    <QueryState
      query={sessions}
      what="practice history"
      isEmpty={(page) => visibleSessions(page.items).length === 0}
      empty={
        <EmptyState
          icon={<History aria-hidden="true" />}
          title="No practice sessions yet"
          description="When you finish a mock interview or an extempore round, it appears here with its feedback."
        />
      }
    >
      {(page) => (
        <div className="flex flex-col gap-3">
          <ul className="flex flex-col gap-2">
            {visibleSessions(page.items).map((item) => {
              const badge = STATUS_BADGE[item.status];
              return (
                <li key={item.id}>
                  <Link
                    href={sessionHref(item)}
                    className="border-border bg-surface hover:bg-surface-2 flex min-h-16 items-center gap-3 rounded-lg border p-3"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium break-words">{sessionTitle(item)}</span>
                      <span className="text-muted block text-sm">
                        {KIND_LABEL[item.kind]} · {formatDateTime(item.started_at)}
                      </span>
                    </span>
                    <Badge tone={badge.tone}>{badge.label}</Badge>
                    <ChevronRight className="text-muted size-5 shrink-0" aria-hidden="true" />
                  </Link>
                </li>
              );
            })}
          </ul>
          {page.page.total > page.items.length && limit < MAX_PAGE ? (
            <div>
              <Button
                variant="secondary"
                loading={sessions.isFetching}
                onClick={() => setLimit((current) => Math.min(current + PAGE, MAX_PAGE))}
              >
                Show more
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </QueryState>
  );
}

export function Landing({ status, sessions }: { status: AiStatus; sessions?: SessionPage }) {
  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-4 sm:grid-cols-2">
        <ToolCard
          icon={<MessagesSquare aria-hidden="true" />}
          title="Mock interview"
          description={`Answer up to ${status.limits.interview_max_questions} interview questions for a job role you choose, by voice or by typing, then get feedback.`}
          usage={usageFor(status, "mock_interview")}
          href="/ai-practice/interview"
          action="Start a mock interview"
        />
        <ToolCard
          icon={<Mic aria-hidden="true" />}
          title="Extempore"
          description="Get a topic, take a moment to prepare, speak on it, and see your pace, filler words and feedback."
          usage={usageFor(status, "extempore")}
          href="/ai-practice/extempore"
          action="Start extempore practice"
        />
      </div>
      <section aria-labelledby="ai-history" className="flex flex-col gap-3">
        <h2 id="ai-history" className="text-lg font-semibold">
          Your practice history
        </h2>
        <HistoryList initial={sessions} />
      </section>
    </div>
  );
}

export function LandingScreen({ initial }: { initial?: LandingSeed }) {
  return (
    <AiGate initialStatus={initial?.status}>
      {(status) => <Landing status={status} sessions={initial?.sessions} />}
    </AiGate>
  );
}
