"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Check, Undo2, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Field, Textarea, fieldDescribedBy } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { useSingleMutation } from "@/lib/use-single-mutation";

import {
  bankHref,
  countOf,
  hiddenWarning,
  LIMITS,
  MAX_REVIEW_IDS,
  reviewDoneMessage,
  reviewFailedMessage,
  staffBankKeys,
  type ReviewKind,
  type ReviewResult,
  type ReviewStatus,
} from "./data";

interface ReviewCall {
  ids: string[];
  status: ReviewStatus;
  note?: string;
}

function send(kind: ReviewKind, call: ReviewCall): Promise<ReviewResult> {
  const body = { ids: call.ids, status: call.status, note: call.note?.trim() || null };
  if (kind === "question") {
    return unwrap(api.POST("/api/v1/staff/question-bank/questions/review", { body }));
  }
  if (kind === "company") {
    return unwrap(api.POST("/api/v1/staff/question-bank/companies/review", { body }));
  }
  return unwrap(api.POST("/api/v1/staff/question-bank/rounds/review", { body }));
}

/**
 * Approve, reject or send back to draft. The API changes all of the ids or
 * none. Every list and count of the question bank is refreshed afterwards.
 */
export function useReview(kind: ReviewKind, onDone?: (result: ReviewResult) => void) {
  const client = useQueryClient();
  const toast = useToast();
  return useSingleMutation({
    mutationFn: (call: ReviewCall) => send(kind, call),
    onSuccess: (result) => {
      toast.success(reviewDoneMessage(kind, result));
      onDone?.(result);
    },
    onError: (error) => toast.error(reviewFailedMessage(kind, error)),
    onSettled: () => void client.invalidateQueries({ queryKey: staffBankKeys.all }),
  });
}

/** Shown after an approval that students still cannot see, with the way to fix it. */
export function HiddenWarning({ result }: { result: ReviewResult | null }) {
  const message = result ? hiddenWarning(result) : null;
  if (!message) return null;
  return (
    <Alert tone="warning">
      {message}{" "}
      <Link
        href={bankHref("companies")}
        className="touch-target inline-block font-semibold underline underline-offset-4"
      >
        Go to Companies
      </Link>
    </Alert>
  );
}

/**
 * The three review buttons for one row or for a selection. Rejecting asks for
 * an optional note first. `current` hides the button for the state a single
 * row is already in.
 */
export function ReviewButtons({
  kind,
  ids,
  current,
  size = "md",
  about,
  onDone,
  returnFocusTo,
}: {
  kind: ReviewKind;
  ids: string[];
  current?: ReviewStatus;
  size?: "sm" | "md";
  /** Read out after each button's name, to tell the rows of a list apart. */
  about?: string;
  onDone?: (result: ReviewResult) => void;
  /**
   * Where the keyboard goes when the reject dialog closes and the Reject
   * button can no longer take it (a bulk review empties the selection, which
   * switches the button off).
   */
  returnFocusTo?: () => HTMLElement | null;
}) {
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState("");
  const review = useReview(kind, (result) => {
    setRejecting(false);
    setNote("");
    onDone?.(result);
  });
  const blocked = ids.length === 0 || ids.length > MAX_REVIEW_IDS;
  const busy = (status: ReviewStatus) => review.isPending && review.variables?.status === status;
  const name = about ? <span className="sr-only"> {about}</span> : null;
  const noteTooLong = note.length > LIMITS.note;

  return (
    <>
      {current !== "approved" ? (
        <Button
          size={size}
          disabled={blocked || review.isPending}
          loading={busy("approved")}
          onClick={() => review.mutate({ ids, status: "approved" })}
        >
          <Check aria-hidden="true" />
          Approve{name}
        </Button>
      ) : null}
      {current !== "rejected" ? (
        <Button
          size={size}
          variant="secondary"
          disabled={blocked || review.isPending}
          onClick={() => setRejecting(true)}
        >
          <X aria-hidden="true" />
          Reject{name}
        </Button>
      ) : null}
      {current !== "draft" ? (
        <Button
          size={size}
          variant="secondary"
          disabled={blocked || review.isPending}
          loading={busy("draft")}
          onClick={() => review.mutate({ ids, status: "draft" })}
        >
          <Undo2 aria-hidden="true" />
          Back to draft{name}
        </Button>
      ) : null}

      <Dialog open={rejecting} onOpenChange={setRejecting}>
        <DialogContent
          title={`Reject ${countOf(kind, ids.length)}?`}
          description="Students will not see it. A rejected row is never brought back by an import. You can send it back to draft later."
          initialFocus={() => document.getElementById(`reject-note-${kind}`)}
          returnFocusTo={returnFocusTo}
        >
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!noteTooLong) review.mutate({ ids, status: "rejected", note });
            }}
          >
            <Field
              id={`reject-note-${kind}`}
              label="Note"
              optional
              hint="Why it was rejected, for the other reviewers."
              error={
                noteTooLong
                  ? `Keep the note under ${LIMITS.note.toLocaleString()} characters.`
                  : undefined
              }
            >
              <Textarea
                id={`reject-note-${kind}`}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                aria-invalid={noteTooLong || undefined}
                aria-describedby={fieldDescribedBy(
                  `reject-note-${kind}`,
                  "hint",
                  noteTooLong ? "error" : undefined,
                )}
              />
            </Field>
            {review.isError &&
            !(review.error instanceof ApiError && review.error.kind === "not_found") ? (
              <Alert tone="danger">{reviewFailedMessage(kind, review.error)}</Alert>
            ) : null}
            <div className="flex justify-end gap-2">
              <DialogClose asChild>
                <Button variant="secondary">Cancel</Button>
              </DialogClose>
              <Button type="submit" variant="danger" loading={busy("rejected")}>
                Reject
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
