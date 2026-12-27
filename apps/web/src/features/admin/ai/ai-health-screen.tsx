"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { Progress } from "@/components/ui/progress";
import { QueryState } from "@/components/ui/query-state";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";

import { messageOf } from "../content/shared/api-errors";
import { formatDateTime } from "../format";

type Health = components["schemas"]["AiHealth"];

export const FEATURE_LABEL: Record<string, string> = {
  writing_review: "Writing reviews",
  gd_review: "GD bot replies",
  embedding: "Embedding calls (search by meaning)",
};
export const SOURCE_LABEL: Record<string, string> = {
  gd_topic: "GD topic",
  writing_prompt: "Writing prompt",
  word: "Word",
  case_study: "Case study",
};
const OUTCOME_LABEL: Record<string, string> = {
  ok: "Answered",
  cap_reached: "Stopped by a daily cap",
  crowded: "Turned away: busy",
};

/** "12 of 30 (40%)" as a share for the bar, never above 100. */
export function usageShare(used: number, cap: number): number {
  if (cap <= 0) return used > 0 ? 100 : 0;
  return Math.min(100, Math.round((used / cap) * 100));
}

function Count({ label, value, tone }: { label: string; value: number; tone?: "danger" }) {
  return (
    <Card className="p-4">
      <p
        className={`text-2xl font-semibold tabular-nums ${tone && value > 0 ? "text-danger" : ""}`}
      >
        {value}
      </p>
      <p className="text-muted text-sm">{label}</p>
    </Card>
  );
}

function Setup({ health }: { health: Health }) {
  return (
    <section aria-labelledby="ai-setup" className="flex flex-col gap-2">
      <h2 id="ai-setup" className="text-lg font-semibold">
        Set-up
      </h2>
      <ul className="flex flex-col gap-1.5 text-sm">
        <li className="flex flex-wrap items-center gap-2">
          <Badge tone={health.text_configured ? "success" : "warning"}>
            {health.text_configured ? "On" : "Off"}
          </Badge>
          Text generation
          {health.text_providers.length > 0 ? `: ${health.text_providers.join(", ")}` : ""}
          {health.text_configured
            ? ""
            : ". AI reviews show as “Coming soon” until a provider key is set."}
        </li>
        <li className="flex flex-wrap items-center gap-2">
          <Badge tone={health.embedding_provider ? "success" : "neutral"}>
            {health.embedding_provider ? "On" : "Off"}
          </Badge>
          Search by meaning
          {health.embedding_provider
            ? `: ${health.embedding_provider}`
            : ". Search uses matching words only."}
        </li>
        <li className="flex flex-wrap items-center gap-2">
          <Badge tone={health.worker_configured ? "success" : "warning"}>
            {health.worker_configured ? "On" : "Off"}
          </Badge>
          Background indexer
          {health.worker_configured ? "" : ". Use “Run the indexer now” until its key is set."}
        </li>
      </ul>
      {health.embedding ? (
        <p className="text-muted text-sm">
          Vectors in use: {health.embedding.active_model} (version {health.embedding.active_version}
          ).
          {health.embedding.moving
            ? ` Moving to ${health.embedding.target_model} (version ${health.embedding.target_version}) in the background; the old vectors keep serving until it is done.`
            : ""}
        </p>
      ) : null}
    </section>
  );
}

export function AiHealthScreen() {
  const client = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ["admin", "ai-health"] as const,
    queryFn: () => unwrap(api.GET("/api/v1/admin/ai/health")),
    refetchInterval: 60_000,
  });
  const refresh = () => client.invalidateQueries({ queryKey: ["admin", "ai-health"] });

  const act = async (key: string, run: () => Promise<string>) => {
    setBusy(key);
    try {
      const done = await run();
      await refresh();
      toast.success(done);
    } catch (error) {
      toast.error(messageOf(error));
    } finally {
      setBusy(null);
    }
  };
  const runIndexer = () =>
    act("run", async () => {
      const result = await unwrap(api.POST("/api/v1/admin/ai/index/run", { body: { limit: 20 } }));
      return result.claimed === 0
        ? "Nothing was waiting."
        : `Indexed ${result.done} of ${result.claimed}${result.failed ? `, ${result.failed} failed` : ""}.`;
    });
  const retry = (jobId: string) =>
    act(jobId, async () => {
      await unwrap(
        api.POST("/api/v1/admin/ai/index-jobs/{job_id}/retry", {
          params: { path: { job_id: jobId } },
        }),
      );
      return "Queued again.";
    });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="AI health"
        description="The search index, what failed, and today's AI use against the daily caps. The caps are changed in Settings. No student text is kept in these records."
        actions={
          <Button variant="secondary" loading={busy === "run"} onClick={() => void runIndexer()}>
            <RefreshCw aria-hidden="true" />
            Run the indexer now
          </Button>
        }
      />
      <QueryState query={query} what="AI health">
        {(health) => (
          <>
            <Setup health={health} />

            <section aria-labelledby="ai-usage" className="flex flex-col gap-3">
              <h2 id="ai-usage" className="text-lg font-semibold">
                Today&apos;s use
              </h2>
              <ul className="grid gap-3 lg:grid-cols-3">
                {health.usage.map((row) => {
                  const share = usageShare(row.used, row.cap);
                  return (
                    <li key={row.feature}>
                      <Card className="flex h-full flex-col gap-2 p-4">
                        <p className="font-medium">{FEATURE_LABEL[row.feature] ?? row.feature}</p>
                        <p className="text-xl font-semibold tabular-nums">
                          {row.used}
                          <span className="text-muted text-base font-normal"> of {row.cap}</span>
                        </p>
                        <Progress
                          value={share}
                          label={`${FEATURE_LABEL[row.feature] ?? row.feature}: ${share}% of today's cap`}
                        />
                        <p className="text-muted text-sm">
                          Each student: up to {row.per_student} a day
                        </p>
                        {share >= 100 ? <Badge tone="warning">Cap reached for today</Badge> : null}
                      </Card>
                    </li>
                  );
                })}
              </ul>
              {health.providers.length > 0 ? (
                <p className="text-muted text-sm">
                  Requests to providers today:{" "}
                  {health.providers
                    .map((row) => `${row.provider} ${row.model}: ${row.requests}`)
                    .join(" · ")}
                </p>
              ) : null}
            </section>

            <section aria-labelledby="ai-index" className="flex flex-col gap-3">
              <h2 id="ai-index" className="text-lg font-semibold">
                Search index
              </h2>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
                <Count label="Waiting" value={health.queue.pending} />
                <Count label="Running" value={health.queue.running} />
                <Count label="Failed" value={health.queue.failed} tone="danger" />
                <Count label="Items indexed" value={health.chunks.sources} />
                <Count label="Chunks with a vector" value={health.chunks.with_vector} />
              </div>
              {health.queue.oldest_pending_at ? (
                <p className="text-muted text-sm">
                  Oldest waiting since {formatDateTime(health.queue.oldest_pending_at)}.
                </p>
              ) : null}
              {health.failed_jobs.length === 0 ? (
                <p className="text-muted text-sm">Nothing has failed.</p>
              ) : (
                <>
                  <Alert tone="warning" title="Some items could not be indexed">
                    They are left out of search until they succeed. Retry them here; if they keep
                    failing, check the provider key and its daily limits.
                  </Alert>
                  <ul className="flex flex-col gap-2">
                    {health.failed_jobs.map((job) => (
                      <li key={job.id}>
                        <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
                          <div className="min-w-0">
                            <p className="font-medium">
                              {SOURCE_LABEL[job.source_type] ?? job.source_type}
                            </p>
                            <p className="text-muted text-sm break-words">
                              {job.attempts} {job.attempts === 1 ? "try" : "tries"} · last{" "}
                              {formatDateTime(job.updated_at)}
                              {job.last_error ? ` · ${job.last_error}` : ""}
                            </p>
                          </div>
                          <Button
                            size="sm"
                            variant="secondary"
                            loading={busy === job.id}
                            disabled={busy !== null && busy !== job.id}
                            aria-label={`Retry indexing this ${SOURCE_LABEL[job.source_type] ?? "item"} (failed ${formatDateTime(job.updated_at)})`}
                            onClick={() => void retry(job.id)}
                          >
                            Retry
                          </Button>
                        </Card>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>

            <section aria-labelledby="ai-calls" className="flex flex-col gap-3">
              <h2 id="ai-calls" className="text-lg font-semibold">
                Calls in the last 24 hours
              </h2>
              {health.calls_24h.length === 0 ? (
                <p className="text-muted text-sm">No AI calls yet.</p>
              ) : (
                <ul className="flex flex-col gap-1.5 text-sm">
                  {health.calls_24h.map((row) => (
                    <li
                      key={`${row.feature}:${row.outcome}`}
                      className="border-border flex flex-wrap justify-between gap-x-4 border-b py-1.5"
                    >
                      <span>
                        {FEATURE_LABEL[row.feature] ?? row.feature}:{" "}
                        {OUTCOME_LABEL[row.outcome] ?? `Failed (${row.outcome})`}
                      </span>
                      <span className="text-muted tabular-nums">
                        {row.calls} {row.calls === 1 ? "call" : "calls"} · about {row.average_ms} ms
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </QueryState>
    </div>
  );
}
