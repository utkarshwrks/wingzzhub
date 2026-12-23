"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck, ListChecks, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import Link from "next/link";
import { useCallback, useRef, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";

import { codeOf, messageOf } from "../content/shared/api-errors";
import { plural } from "../content/shared/format";
import { sortByIds } from "../content/shared/reorder";
import { ReorderList } from "../content/shared/reorder-list";
import { useOptimistic } from "../content/shared/use-optimistic";
import { letter, quizKeys, type Question, type QuestionBody, type Quiz } from "./data";
import { QuestionForm } from "./question-form";

export const DISCARD_QUESTION = "Discard what you typed for this question?";

const shorten = (text: string, max = 60) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

/** True when the edit changes what counts as correct, so scores already given are out of date. */
export function keyChanged(before: Question, after: QuestionBody): boolean {
  return (
    before.correct_index !== after.correct_index ||
    before.options.length !== after.options.length ||
    before.options.some((option, index) => option !== after.options[index])
  );
}

export function useRescore(quiz: Quiz, onDone?: () => void) {
  const client = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: () =>
      unwrap(
        api.POST("/api/v1/staff/quizzes/{quiz_id}/rescore", {
          params: { path: { quiz_id: quiz.id } },
        }),
      ),
    onSuccess: (result) => {
      void client.invalidateQueries({ queryKey: quizKeys.results(quiz.id) });
      toast.success(
        `${plural(result.rescored, "submitted attempt")} rescored with the current key.`,
      );
      onDone?.();
    },
    onError: (error) => toast.error(messageOf(error)),
  });
}

export function QuestionsTab({ quiz }: { quiz: Quiz }) {
  const client = useQueryClient();
  const toast = useToast();
  const key = quizKeys.questions(quiz.id);
  const path = { quiz_id: quiz.id };
  const [form, setForm] = useState<{ question: Question | null } | null>(null);
  // Whether the open question form holds text that has not been saved.
  const typed = useRef(false);
  const noteTyped = useCallback((dirty: boolean) => {
    typed.current = dirty;
  }, []);
  /** Escape, a tap outside, the X and Cancel all come here: ask before throwing text away. */
  const closeForm = () => {
    if (typed.current && !window.confirm(DISCARD_QUESTION)) return;
    typed.current = false;
    setForm(null);
  };
  const [needsRescore, setNeedsRescore] = useState(false);
  const started = quiz.attempt_count + quiz.preview_count > 0;

  const query = useQuery({
    queryKey: key,
    queryFn: () =>
      unwrap(api.GET("/api/v1/staff/quizzes/{quiz_id}/questions", { params: { path } })),
  });
  const rescore = useRescore(quiz, () => setNeedsRescore(false));

  const refreshQuiz = () =>
    client.invalidateQueries({ queryKey: quizKeys.quiz(quiz.id), exact: true });

  const reorder = useOptimistic<Question[], string[]>({
    queryKey: key,
    mutationFn: (ids) =>
      unwrap(
        api.POST("/api/v1/staff/quizzes/{quiz_id}/questions/reorder", {
          params: { path },
          body: { question_ids: ids },
        }),
      ),
    apply: (questions, ids) =>
      sortByIds(questions, ids, (q) => q.id).map((q, index) => ({ ...q, position: index + 1 })),
    failed: (error) =>
      codeOf(error) === "invalid_request"
        ? "The questions changed in the meantime. They have been reloaded; please reorder again."
        : "The new order could not be saved. The old order is back.",
  });

  const save = async (body: QuestionBody) => {
    const editing = form?.question ?? null;
    if (editing) {
      await unwrap(
        api.PUT("/api/v1/staff/quizzes/{quiz_id}/questions/{question_id}", {
          params: { path: { ...path, question_id: editing.id } },
          body,
        }),
      );
      if (quiz.submitted_count > 0 && keyChanged(editing, body)) setNeedsRescore(true);
    } else {
      await unwrap(
        api.POST("/api/v1/staff/quizzes/{quiz_id}/questions", { params: { path }, body }),
      );
      if (quiz.submitted_count > 0) setNeedsRescore(true);
    }
    await Promise.all([client.invalidateQueries({ queryKey: key }), refreshQuiz()]);
    toast.success(editing ? "Question saved." : "Question added.");
    typed.current = false;
    setForm(null);
  };

  const remove = async (question: Question) => {
    try {
      await unwrap(
        api.DELETE("/api/v1/staff/quizzes/{quiz_id}/questions/{question_id}", {
          params: { path: { ...path, question_id: question.id } },
        }),
      );
      await Promise.all([client.invalidateQueries({ queryKey: key }), refreshQuiz()]);
      toast.success(`Question ${question.position} was deleted.`);
    } catch (error) {
      toast.error(
        codeOf(error) === "quiz_has_attempts"
          ? "This quiz has been started, so questions cannot be deleted: the saved answers to them would be lost. Correct the question instead."
          : messageOf(error),
      );
      throw error;
    }
  };

  return (
    <section aria-labelledby="questions-heading" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="questions-heading" className="text-xl font-semibold">
          Questions
        </h2>
        <div className="flex flex-wrap gap-2">
          {quiz.submitted_count > 0 ? (
            <Button
              variant="secondary"
              loading={rescore.isPending}
              onClick={() => rescore.mutate()}
            >
              <RefreshCw aria-hidden="true" />
              Rescore
            </Button>
          ) : null}
          <Button asChild variant="secondary">
            <Link href={`/admin/quizzes/${quiz.id}?tab=paste`}>Paste many</Link>
          </Button>
          <Button onClick={() => setForm({ question: null })}>
            <Plus aria-hidden="true" />
            Add question
          </Button>
        </div>
      </div>

      {needsRescore ? (
        <Alert tone="warning" title="Scores are out of date">
          The questions or the answer key changed after {plural(quiz.submitted_count, "attempt")}{" "}
          {quiz.submitted_count === 1 ? "was" : "were"} submitted. Scores stay as they were until
          you rescore.
          <div className="mt-2">
            <Button size="sm" loading={rescore.isPending} onClick={() => rescore.mutate()}>
              Rescore now
            </Button>
          </div>
        </Alert>
      ) : started ? (
        <Alert tone="info" live={false}>
          This quiz has been started ({plural(quiz.attempt_count, "student attempt")},{" "}
          {plural(quiz.preview_count, "staff preview")}). Questions can be corrected but not
          deleted. After correcting an answer key, press Rescore to update the scores already given.
        </Alert>
      ) : null}

      <QueryState
        query={query}
        what="questions"
        isEmpty={(questions) => questions.length === 0}
        empty={
          <EmptyState
            icon={<ListChecks aria-hidden="true" />}
            title="No questions yet"
            description="Add questions one by one, or paste many at once. A quiz needs at least one question before it can be published."
          />
        }
      >
        {(questions) => (
          <ReorderList
            label="Questions"
            items={questions}
            getId={(question) => question.id}
            getName={(question) => `question ${question.position}`}
            onReorder={(ids) => reorder.mutate(ids)}
            className="gap-3"
          >
            {(question) => (
              <QuestionCard
                question={question}
                onEdit={() => setForm({ question })}
                onDelete={() => remove(question)}
              />
            )}
          </ReorderList>
        )}
      </QueryState>

      <Dialog open={form !== null} onOpenChange={(open) => (open ? undefined : closeForm())}>
        {form ? (
          <DialogContent
            title={form.question ? `Edit question ${form.question.position}` : "New question"}
            className="sm:max-w-xl"
          >
            <QuestionForm
              question={form.question ?? undefined}
              hasAttempts={quiz.attempt_count > 0}
              onSubmit={save}
              onDirtyChange={noteTyped}
            />
          </DialogContent>
        ) : null}
      </Dialog>
    </section>
  );
}

/** One question with its options and the answer key in view. */
export function QuestionCard({
  question,
  onEdit,
  onDelete,
}: {
  question: Question;
  onEdit?: () => void;
  onDelete?: () => Promise<unknown>;
}) {
  return (
    <div className="border-border bg-surface rounded-lg border p-4">
      <p className="font-medium break-words whitespace-pre-wrap">
        <span className="text-muted tabular-nums">{question.position}. </span>
        {question.prompt}
      </p>
      <ol className="mt-2 flex flex-col gap-1 text-sm">
        {question.options.map((option, index) => {
          const correct = index === question.correct_index;
          return (
            <li
              key={index}
              className={
                correct
                  ? "bg-success-soft flex items-start gap-2 rounded-md px-2 py-1 font-medium"
                  : "flex items-start gap-2 px-2 py-1"
              }
            >
              <span className="shrink-0 tabular-nums">{letter(index)})</span>
              <span className="min-w-0 flex-1 break-words">{option}</span>
              {correct ? (
                <Badge tone="success">
                  <CircleCheck aria-hidden="true" />
                  Correct
                </Badge>
              ) : null}
            </li>
          );
        })}
      </ol>
      {question.correct_index == null ? (
        <p className="text-danger mt-2 text-sm font-medium">
          This question has no answer key. Edit it and choose the correct option.
        </p>
      ) : null}
      {question.explanation ? (
        <p className="text-muted mt-2 text-sm break-words whitespace-pre-wrap">
          Explanation: {question.explanation}
        </p>
      ) : null}
      {onEdit || onDelete ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {onEdit ? (
            <Button
              size="sm"
              variant="secondary"
              aria-label={`Edit question ${question.position}`}
              onClick={onEdit}
            >
              <Pencil aria-hidden="true" />
              Edit
            </Button>
          ) : null}
          {onDelete ? (
            <ConfirmButton
              size="sm"
              variant="secondary"
              aria-label={`Delete question ${question.position}`}
              title={`Delete question ${question.position}?`}
              description={`This deletes “${shorten(question.prompt)}” with its options and answer key. This cannot be undone.`}
              confirmLabel="Delete question"
              onConfirm={onDelete}
            >
              <Trash2 aria-hidden="true" />
              Delete
            </ConfirmButton>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
