"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { QueryState } from "@/components/ui/query-state";
import { LinkTabs } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";

import { levelLabel } from "../content/data";
import { codeOf, messageOf } from "../content/shared/api-errors";
import { formatDateTime, plural } from "../content/shared/format";
import { LocalZoneNote } from "../content/shared/local-zone";
import { PublishButton } from "../content/shared/publish";
import { useOptimistic } from "../content/shared/use-optimistic";
import { BulkPasteTab } from "./bulk-paste";
import { QUIZ_STATES, quizKeys, quizStateOf, type Quiz } from "./data";
import { DeleteQuizDialog } from "./delete-quiz";
import { QuestionsTab } from "./questions-tab";
import { QuizFormDialog } from "./quiz-form";
import { ResultsTab } from "./results-tab";

export type QuizTab = "questions" | "paste" | "results";

export function quizTabHref(quizId: string, tab: QuizTab, page = 1): string {
  const base = `/admin/quizzes/${quizId}`;
  if (tab === "questions") return base;
  return page > 1 ? `${base}?tab=${tab}&page=${page}` : `${base}?tab=${tab}`;
}

/** One sentence on what students experience right now. */
export function quizStatusLine(quiz: Pick<Quiz, "state" | "starts_at" | "ends_at">): string {
  switch (quiz.state) {
    case "draft":
      return "Draft: students do not see this quiz.";
    case "scheduled":
      return `Published. It opens for students on ${formatDateTime(quiz.starts_at)}.`;
    case "live":
      return `Open for students now, until ${formatDateTime(quiz.ends_at)}.`;
    case "closed":
      return `Closed on ${formatDateTime(quiz.ends_at)}. Students can see their answers and the key.`;
  }
}

export function QuizScreen({ quizId, tab, page }: { quizId: string; tab: QuizTab; page: number }) {
  const client = useQueryClient();
  const router = useRouter();
  const toast = useToast();
  const key = quizKeys.quiz(quizId);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const query = useQuery({
    queryKey: key,
    queryFn: () =>
      unwrap(api.GET("/api/v1/staff/quizzes/{quiz_id}", { params: { path: { quiz_id: quizId } } })),
  });

  const publish = useOptimistic<Quiz, boolean>({
    queryKey: key,
    alsoInvalidate: [quizKeys.lists],
    mutationFn: (next) =>
      unwrap(
        api.PATCH("/api/v1/admin/quizzes/{quiz_id}", {
          params: { path: { quiz_id: quizId } },
          body: { is_published: next },
        }),
      ),
    apply: (quiz, next) => {
      const changed = { ...quiz, is_published: next };
      return { ...changed, state: quizStateOf(changed) };
    },
    done: (next) =>
      next ? "The quiz is published." : "The quiz is now a draft. Students no longer see it.",
    failed: (error) =>
      codeOf(error) === "quiz_has_no_questions"
        ? "This quiz has no questions yet. Add at least one question, then publish it."
        : messageOf(error),
  });

  const render = (quiz: Quiz) => (
    <div className="flex flex-col gap-5">
      <PageHeader
        back={{ href: "/admin/quizzes", label: "All quizzes" }}
        title={quiz.title}
        actions={
          <>
            <PublishButton
              published={quiz.is_published}
              name="quiz"
              onToggle={(next) => publish.mutate(next)}
            />
            <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
              <Pencil aria-hidden="true" />
              Edit
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setDeleting(true)}>
              <Trash2 aria-hidden="true" />
              Delete
            </Button>
          </>
        }
      />

      <section
        aria-label="Quiz summary"
        className="border-border bg-surface flex flex-col gap-3 rounded-lg border p-4"
      >
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={QUIZ_STATES[quiz.state].tone}>{QUIZ_STATES[quiz.state].label}</Badge>
          <p className="text-sm">{quizStatusLine(quiz)}</p>
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-3 lg:grid-cols-6">
          {(
            [
              ["Course", quiz.course_title],
              ["For", levelLabel(quiz.level)],
              ["Opens", formatDateTime(quiz.starts_at)],
              ["Closes", formatDateTime(quiz.ends_at)],
              ["Time allowed", plural(quiz.duration_minutes, "minute")],
              ["Attempts", `${quiz.submitted_count} submitted of ${quiz.attempt_count} started`],
            ] as const
          ).map(([term, value]) => (
            <div key={term} className="min-w-0">
              <dt className="text-muted">{term}</dt>
              <dd className="font-medium break-words">{value}</dd>
            </div>
          ))}
        </dl>
        <LocalZoneNote />
      </section>

      <LinkTabs
        label="Quiz sections"
        current={quizTabHref(quizId, tab)}
        tabs={[
          {
            href: quizTabHref(quizId, "questions"),
            label: "Questions",
            count: quiz.question_count,
          },
          { href: quizTabHref(quizId, "paste"), label: "Paste questions" },
          {
            href: quizTabHref(quizId, "results"),
            label: "Results",
            count: quiz.attempt_count,
          },
        ]}
      />

      {tab === "questions" ? <QuestionsTab quiz={quiz} /> : null}
      {tab === "paste" ? <BulkPasteTab quiz={quiz} /> : null}
      {tab === "results" ? <ResultsTab quiz={quiz} page={page} /> : null}

      <QuizFormDialog
        open={editing}
        onOpenChange={setEditing}
        quiz={quiz}
        onSaved={(saved) => {
          client.setQueryData(key, saved);
          void client.invalidateQueries({ queryKey: quizKeys.lists });
          toast.success("Quiz saved.");
          setEditing(false);
        }}
      />
      <DeleteQuizDialog
        quiz={quiz}
        open={deleting}
        onOpenChange={setDeleting}
        onDeleted={() => router.replace("/admin/quizzes")}
      />
    </div>
  );

  // Once loaded, the screen stays up even if a later reload fails: pasted text is never dropped.
  if (query.data) return render(query.data);
  return (
    <QueryState query={query} what="quiz">
      {render}
    </QueryState>
  );
}
