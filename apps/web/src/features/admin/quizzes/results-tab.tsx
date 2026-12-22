"use client";

import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Eye, RefreshCw, RotateCcw, Trophy } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-dialog";
import { Pagination } from "@/components/ui/pagination";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { DataTable, type Column } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";

import { messageOf } from "../content/shared/api-errors";
import { formatDateTime, formatDuration, plural } from "../content/shared/format";
import { AttemptReviewDialog } from "./attempt-review";
import { quizKeys, type Quiz, type ResultRow } from "./data";
import { useRescore } from "./questions-tab";

export const RESULTS_PAGE_SIZE = 50;

const columns: Column<ResultRow>[] = [
  {
    id: "student",
    header: "Student",
    primary: true,
    cell: (row) => (
      <Link href={`/admin/students/${row.user_id}`} className="underline-offset-4 hover:underline">
        {row.full_name}
      </Link>
    ),
  },
  {
    id: "rank",
    header: "Rank",
    cell: (row) => (row.submitted_at ? (row.rank ?? "—") : <Badge tone="info">In progress</Badge>),
  },
  {
    id: "score",
    header: "Score",
    align: "right",
    cell: (row) => (row.submitted_at ? `${row.score ?? 0} / ${row.total ?? 0}` : "—"),
  },
  {
    id: "time",
    header: "Time taken",
    align: "right",
    cell: (row) => (row.time_seconds != null ? formatDuration(row.time_seconds) : "—"),
  },
  {
    id: "submitted",
    header: "Submitted",
    cell: (row) =>
      row.submitted_at ? (
        <>
          {formatDateTime(row.submitted_at)}
          {row.auto_submitted ? <span className="text-muted"> (time ran out)</span> : null}
        </>
      ) : (
        `Started ${formatDateTime(row.started_at)}`
      ),
  },
  { id: "email", header: "Email", cell: (row) => row.email ?? "—", className: "break-all" },
  { id: "phone", header: "Phone", cell: (row) => row.phone ?? "—", desktopOnly: true },
];

export function ResultsTab({ quiz, page }: { quiz: Quiz; page: number }) {
  const client = useQueryClient();
  const toast = useToast();
  const [reviewing, setReviewing] = useState<ResultRow | null>(null);
  const path = { quiz_id: quiz.id };
  const rescore = useRescore(quiz);

  const query = useQuery({
    queryKey: quizKeys.resultsPage(quiz.id, page),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/staff/quizzes/{quiz_id}/results", {
          params: {
            path,
            query: { limit: RESULTS_PAGE_SIZE, offset: (page - 1) * RESULTS_PAGE_SIZE },
          },
        }),
      ),
    placeholderData: keepPreviousData,
  });

  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: quizKeys.results(quiz.id) }),
      client.invalidateQueries({ queryKey: quizKeys.quiz(quiz.id), exact: true }),
      client.invalidateQueries({ queryKey: quizKeys.lists }),
    ]);

  const reset = async (row: ResultRow) => {
    try {
      await unwrap(
        api.DELETE("/api/v1/admin/quizzes/{quiz_id}/attempts/{attempt_id}", {
          params: { path: { ...path, attempt_id: row.attempt_id } },
        }),
      );
      await refresh();
      toast.success(`${row.full_name}'s attempt was reset. They can take the quiz again.`);
    } catch (error) {
      toast.error(messageOf(error));
      throw error;
    }
  };

  const clearPreviews = async () => {
    try {
      const result = await unwrap(
        api.DELETE("/api/v1/admin/quizzes/{quiz_id}/preview-attempts", { params: { path } }),
      );
      await refresh();
      toast.success(`${plural(result.removed, "staff preview")} cleared.`);
    } catch (error) {
      toast.error(messageOf(error));
      throw error;
    }
  };

  return (
    <section aria-labelledby="results-heading" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="results-heading" className="text-xl font-semibold">
            Results
          </h2>
          <p className="text-muted text-sm">
            Ranked by score, then by the faster time. Staff previews are not counted.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            onClick={() => void query.refetch()}
            loading={query.isRefetching}
          >
            <RefreshCw aria-hidden="true" />
            Refresh
          </Button>
          {quiz.submitted_count > 0 ? (
            <Button
              variant="secondary"
              loading={rescore.isPending}
              onClick={() => rescore.mutate()}
            >
              Rescore
            </Button>
          ) : null}
          {quiz.preview_count > 0 ? (
            <ConfirmButton
              variant="secondary"
              title="Clear staff previews?"
              description={`This deletes the ${plural(quiz.preview_count, "attempt")} made by admins and trainers to try the quiz. Students' attempts are not touched.`}
              confirmLabel="Clear previews"
              onConfirm={clearPreviews}
            >
              Clear staff previews ({quiz.preview_count})
            </ConfirmButton>
          ) : null}
          {quiz.attempt_count > 0 ? (
            <Button asChild variant="secondary">
              <a href={`/api/v1/admin/quizzes/${quiz.id}/results/export`} download>
                <Download aria-hidden="true" />
                Export CSV
              </a>
            </Button>
          ) : null}
        </div>
      </div>

      <QueryState
        query={query}
        what="results"
        isEmpty={(data) => data.page.total === 0}
        empty={
          <EmptyState
            icon={<Trophy aria-hidden="true" />}
            title="No attempts yet"
            description={
              quiz.state === "draft"
                ? "The quiz is a draft, so students cannot take it yet."
                : "Results appear here as students take the quiz."
            }
          />
        }
      >
        {(data) => (
          <div className="flex flex-col gap-3" aria-busy={query.isPlaceholderData || undefined}>
            {data.items.length === 0 ? (
              <EmptyState
                title="Nothing on this page"
                action={
                  <Button asChild variant="secondary">
                    <Link href={`/admin/quizzes/${quiz.id}?tab=results`}>Go to the first page</Link>
                  </Button>
                }
              />
            ) : null}
            <DataTable
              caption={`Results of ${quiz.title}`}
              columns={columns}
              rows={data.items}
              rowKey={(row) => row.attempt_id}
              actions={(row) => (
                <>
                  {row.submitted_at ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-label={`View ${row.full_name}'s answers`}
                      onClick={() => setReviewing(row)}
                    >
                      <Eye aria-hidden="true" />
                      Answers
                    </Button>
                  ) : null}
                  <ConfirmButton
                    size="sm"
                    variant="secondary"
                    aria-label={`Reset ${row.full_name}'s attempt`}
                    title={`Reset ${row.full_name}'s attempt?`}
                    description={
                      row.submitted_at
                        ? `This deletes the attempt with its answers and its score of ${row.score ?? 0} out of ${row.total ?? 0}, so ${row.full_name} can take the quiz again while it is open. This cannot be undone.`
                        : `This deletes the attempt that is in progress, with the answers saved so far, so ${row.full_name} can start again while the quiz is open. This cannot be undone.`
                    }
                    confirmLabel="Reset attempt"
                    onConfirm={() => reset(row)}
                  >
                    <RotateCcw aria-hidden="true" />
                    Reset
                  </ConfirmButton>
                </>
              )}
            />
            <Pagination
              page={page}
              pageSize={RESULTS_PAGE_SIZE}
              total={data.page.total}
              href={(target) =>
                target > 1
                  ? `/admin/quizzes/${quiz.id}?tab=results&page=${target}`
                  : `/admin/quizzes/${quiz.id}?tab=results`
              }
            />
          </div>
        )}
      </QueryState>

      <AttemptReviewDialog row={reviewing} onClose={() => setReviewing(null)} />
    </section>
  );
}
