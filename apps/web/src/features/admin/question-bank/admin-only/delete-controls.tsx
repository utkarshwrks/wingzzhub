"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-dialog";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { useSingleMutation } from "@/lib/use-single-mutation";

import { codeOf, messageOf } from "../../content/shared/api-errors";
import { plural } from "../../format";
import {
  bankHref,
  refreshAfterDelete,
  staffBankKeys,
  type StaffCompany,
  type StaffCompanyDetail,
  type StaffRound,
} from "../data";
import { useRound } from "../round-context";

/*
 * Deleting is for admins only, and so is this file: it sits in an
 * `admin-only` folder, which only a server page under `src/app/admin` may
 * import, and only in a branch that has checked the role. The page hands the
 * rendered control to the screen as a slot, so the screens a trainer loads
 * never import this code (`tests/unit/admin-only-imports.test.ts`). The API
 * refuses anyone else whatever the page shows.
 */

/** Deletes one question, with the marks students made on it. */
export function DeleteQuestionButton({ id, onDeleted }: { id: string; onDeleted: () => void }) {
  const client = useQueryClient();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  return (
    <ConfirmButton
      variant="secondary"
      title="Delete this question?"
      description="The question is deleted with every mark students made on it. This cannot be undone. If its file is imported again it comes back as a new draft; to keep it out for good, reject it instead."
      confirmLabel="Delete question"
      error={error}
      onOpenChange={() => setError(null)}
      onConfirm={async () => {
        try {
          await unwrap(
            api.DELETE("/api/v1/admin/question-bank/questions/{question_id}", {
              params: { path: { question_id: id } },
            }),
          );
        } catch (failure) {
          setError(messageOf(failure));
          throw failure;
        }
        toast.success("The question was deleted.");
        // Leave first, then refresh the lists: the deleted question itself is
        // never asked for again.
        onDeleted();
        refreshAfterDelete(client, staffBankKeys.question(id));
      }}
    >
      <Trash2 aria-hidden="true" />
      Delete
    </ConfirmButton>
  );
}

/** Deletes one round. Its questions stay, without a round. */
export function DeleteRoundButton({ round }: { round: StaffRound }) {
  const client = useQueryClient();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  return (
    <ConfirmButton
      variant="secondary"
      size="sm"
      title={`Delete ${round.name}?`}
      description={
        round.question_count > 0
          ? `The round is deleted. Its ${plural(round.question_count, "question")} stay in the bank, without a round. This cannot be undone.`
          : "The round is deleted. This cannot be undone."
      }
      confirmLabel="Delete round"
      error={error}
      onOpenChange={() => setError(null)}
      onConfirm={async () => {
        try {
          await unwrap(
            api.DELETE("/api/v1/admin/question-bank/rounds/{round_id}", {
              params: { path: { round_id: round.id } },
            }),
          );
        } catch (failure) {
          setError(messageOf(failure));
          throw failure;
        }
        toast.success(`${round.name} was deleted.`);
        await client.invalidateQueries({ queryKey: staffBankKeys.all });
      }}
    >
      <Trash2 aria-hidden="true" />
      Delete<span className="sr-only"> {round.name}</span>
    </ConfirmButton>
  );
}

/** How many questions a company has, in every state. */
export function questionTotal(company: Pick<StaffCompany, "questions">): number {
  const { draft, approved, rejected } = company.questions;
  return draft + approved + rejected;
}

/**
 * Deletes a company. The first try is a plain delete. When the API refuses
 * because the company still has questions, a second and stronger question is
 * asked, naming how many would go, and only then is the delete sent again
 * with `force`.
 */
export function DeleteCompanyButton({
  company,
  onDeleted,
}: {
  company: StaffCompany;
  onDeleted: () => void;
}) {
  const client = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);

  const remove = useSingleMutation({
    mutationFn: (force: boolean) =>
      unwrap(
        api.DELETE("/api/v1/admin/question-bank/companies/{company_id}", {
          params: { path: { company_id: company.id }, query: { force } },
        }),
      ),
    onSuccess: () => {
      toast.success(`${company.name} was deleted.`);
      setOpen(false);
      // Leave first, then refresh the lists: the deleted company itself is
      // never asked for again.
      onDeleted();
      refreshAfterDelete(client, staffBankKeys.company(company.id));
    },
    onError: (error) => {
      // Get the real number of questions before asking the stronger question.
      if (codeOf(error) === "company_has_questions") {
        void client.invalidateQueries({ queryKey: staffBankKeys.company(company.id) });
      }
    },
  });

  const refused = codeOf(remove.error) === "company_has_questions";
  const questions = questionTotal(company);
  const rounds = company.rounds.draft + company.rounds.approved + company.rounds.rejected;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) remove.reset();
      }}
    >
      <Button variant="secondary" onClick={() => setOpen(true)}>
        <Trash2 aria-hidden="true" />
        Delete company
      </Button>
      <DialogContent
        title={refused ? `Delete ${company.name} and its questions?` : `Delete ${company.name}?`}
      >
        <div className="flex flex-col gap-4">
          {refused ? (
            <>
              <Alert
                tone="danger"
                title={`This company still has ${plural(questions, "question")}.`}
              >
                Deleting the company also deletes{" "}
                {questions === 1 ? "that question" : `all ${questions} questions`} and every mark
                students made on them. This cannot be undone.
              </Alert>
              <p className="text-sm">
                To hide the company and keep its questions, close this and reject the company
                instead.
              </p>
            </>
          ) : (
            <p className="text-sm">
              This deletes the company guide and its {plural(rounds, "round")}. This cannot be
              undone. If its file is imported again it comes back as a new draft; to keep it out for
              good, reject it instead.
            </p>
          )}
          {remove.isError && !refused ? (
            <Alert tone="danger">{messageOf(remove.error)}</Alert>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button variant="secondary">Cancel</Button>
            </DialogClose>
            <Button
              variant="danger"
              loading={remove.isPending}
              onClick={() => remove.mutate(refused)}
            >
              {refused ? `Delete company and ${plural(questions, "question")}` : "Delete company"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The delete button of the question page, as the server page hands it to the screen. */
export function DeleteQuestionControl({ id }: { id: string }) {
  const router = useRouter();
  return <DeleteQuestionButton id={id} onDeleted={() => router.push(bankHref("questions"))} />;
}

/**
 * The delete button of the company page. The company is the one the page has
 * already loaded: it is read from the same cache entry, never fetched here.
 */
export function DeleteCompanyControl({ id }: { id: string }) {
  const router = useRouter();
  const company = useQuery<StaffCompanyDetail>({
    queryKey: staffBankKeys.company(id),
    enabled: false,
  });
  if (!company.data) return null;
  return (
    <DeleteCompanyButton
      company={company.data}
      onDeleted={() => router.push(bankHref("companies"))}
    />
  );
}

/** The delete button of one round card. The card says which round through `RoundContext`. */
export function DeleteRoundControl() {
  const round = useRound();
  return round ? <DeleteRoundButton round={round} /> : null;
}
