"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";

import { codeOf, messageOf } from "../content/shared/api-errors";
import { plural } from "../content/shared/format";
import { quizKeys, type Quiz } from "./data";

/** What the delete dialog says and offers, from the quiz's counts and whether the server refused a plain delete. */
export function deletePlan(
  quiz: Pick<Quiz, "question_count" | "attempt_count" | "submitted_count" | "is_published">,
  refused: boolean,
): { forced: boolean; description: string; confirmLabel: string; offerUnpublish: boolean } {
  const forced = refused || quiz.attempt_count > 0;
  if (!forced) {
    return {
      forced,
      description: `This deletes the quiz with its ${plural(quiz.question_count, "question")} and their answer keys. No student has attempted it. This cannot be undone.`,
      confirmLabel: "Delete quiz",
      offerUnpublish: false,
    };
  }
  const attempts = plural(quiz.attempt_count, "student attempt");
  return {
    forced,
    description: `Students have attempted this quiz. Deleting it also deletes ${attempts} (${quiz.submitted_count} submitted) with every answer and score, and the quiz's ${plural(quiz.question_count, "question")}. Results cannot be recovered.`,
    confirmLabel: `Delete quiz and ${attempts}`,
    offerUnpublish: quiz.is_published,
  };
}

export function DeleteQuizDialog({
  quiz,
  open,
  onOpenChange,
  onDeleted,
}: {
  quiz: Quiz;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={`Delete ${quiz.title}?`}>
        <Body quiz={quiz} onClose={() => onOpenChange(false)} onDeleted={onDeleted} />
      </DialogContent>
    </Dialog>
  );
}

function Body({
  quiz,
  onClose,
  onDeleted,
}: {
  quiz: Quiz;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const path = { quiz_id: quiz.id };

  const remove = useMutation({
    mutationFn: (force: boolean) =>
      unwrap(api.DELETE("/api/v1/admin/quizzes/{quiz_id}", { params: { path, query: { force } } })),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: quizKeys.lists });
      toast.success(`${quiz.title} was deleted.`);
      onDeleted();
    },
    onError: (error) => {
      // Somebody attempted it since this page loaded: get the real numbers before asking again.
      if (codeOf(error) === "quiz_has_attempts") {
        void client.invalidateQueries({ queryKey: quizKeys.quiz(quiz.id) });
      }
    },
  });
  const unpublish = useMutation({
    mutationFn: () =>
      unwrap(
        api.PATCH("/api/v1/admin/quizzes/{quiz_id}", {
          params: { path },
          body: { is_published: false },
        }),
      ),
    onSuccess: (saved) => {
      client.setQueryData(quizKeys.quiz(quiz.id), saved);
      void client.invalidateQueries({ queryKey: quizKeys.lists });
      toast.success(`${quiz.title} is now a draft. Students no longer see it; results are kept.`);
      onClose();
    },
  });

  const refused = codeOf(remove.error) === "quiz_has_attempts";
  const plan = deletePlan(quiz, refused);
  const failure = unpublish.error ?? (refused ? null : remove.error);

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm">{plan.description}</p>
      {plan.forced ? (
        <Alert tone="warning" live={false}>
          {plan.offerUnpublish
            ? "To take the quiz away from students and keep the results, unpublish it instead."
            : "The quiz is already a draft, so students cannot see it. Deleting is only needed to remove the results too."}
        </Alert>
      ) : null}
      {failure ? <Alert tone="danger">{messageOf(failure)}</Alert> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <DialogClose asChild>
          <Button variant="secondary">Cancel</Button>
        </DialogClose>
        {plan.offerUnpublish ? (
          <Button loading={unpublish.isPending} onClick={() => unpublish.mutate()}>
            Unpublish instead
          </Button>
        ) : null}
        <Button
          variant="danger"
          loading={remove.isPending}
          disabled={unpublish.isPending}
          onClick={() => remove.mutate(plan.forced)}
        >
          {plan.confirmLabel}
        </Button>
      </div>
    </div>
  );
}
