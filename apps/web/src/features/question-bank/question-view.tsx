"use client";

import { Calculator, Check, X } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

import { KIND_LABEL, questionFacts, type QuestionAnswer, type QuestionItem } from "./format";
import { SourceLine } from "./source-line";

export type ViewQuestion = Pick<
  QuestionItem,
  | "company_name"
  | "round_name"
  | "topic"
  | "kind"
  | "difficulty"
  | "year_reported"
  | "source_url"
  | "source_name"
  | "prompt"
  | "options"
>;

export type ViewAnswer = Pick<
  QuestionAnswer,
  "correct_index" | "model_answer" | "working" | "verified"
>;

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** The fixed wording the API sends with every question, shown word for word. */
export function QuestionLabel({ label, className }: { label: string; className?: string }) {
  return (
    <p
      data-question-label=""
      className={cn(
        "bg-info-soft text-info self-start rounded-md px-2.5 py-1 text-xs font-semibold",
        className,
      )}
    >
      {label}
    </p>
  );
}

/**
 * One question as a student sees it. Everything is shown as plain text, with
 * line breaks kept (pseudocode). The answer part appears only when an answer
 * is passed in: the list never carries one, it comes from the reveal call.
 *
 * A student may pick an option to check themselves. The pick is kept here, in
 * the page only, and is never sent anywhere.
 */
export function QuestionView({
  label,
  question,
  answer,
  actions,
  footer,
}: {
  label: string;
  question: ViewQuestion;
  /** null until the answer has been revealed. */
  answer: ViewAnswer | null;
  /** Buttons shown under the question (show answer, bookmark). */
  actions?: ReactNode;
  footer?: ReactNode;
}) {
  const id = useId();
  const [picked, setPicked] = useState<number | null>(null);
  const options = question.options ?? [];
  const correct = answer?.correct_index ?? null;
  const judged = answer !== null && correct !== null && picked !== null;

  return (
    <article
      aria-labelledby={`${id}-prompt`}
      className="border-border bg-surface shadow-card flex flex-col gap-3 rounded-lg border p-4"
    >
      <QuestionLabel label={label} />
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <Badge tone="neutral">{KIND_LABEL[question.kind] ?? question.kind}</Badge>
        <p className="text-muted min-w-0 break-words">{questionFacts(question).join(" · ")}</p>
      </div>
      <p id={`${id}-prompt`} className="font-medium break-words whitespace-pre-wrap">
        {question.prompt}
      </p>

      {options.length > 0 ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="text-muted mb-2 text-sm">
            Options. Pick one to check yourself; your pick is not saved.
          </legend>
          {options.map((option, index) => {
            const isCorrect = answer !== null && correct === index;
            const isWrongPick = judged && picked === index && correct !== index;
            return (
              <label
                key={index}
                className={cn(
                  "border-border flex min-h-11 cursor-pointer items-start gap-3 rounded-md border px-3 py-2.5",
                  isCorrect && "border-success bg-success-soft",
                  isWrongPick && "border-danger bg-danger-soft",
                )}
              >
                <input
                  type="radio"
                  name={`${id}-option`}
                  className="mt-1 size-4 shrink-0 accent-(--accent)"
                  checked={picked === index}
                  onChange={() => setPicked(index)}
                />
                <span className="min-w-0 flex-1 break-words whitespace-pre-wrap">
                  <span className="font-semibold">{LETTERS[index]}. </span>
                  {option}
                </span>
                {isCorrect ? (
                  <Badge tone="success">
                    <Check aria-hidden="true" />
                    Correct answer
                  </Badge>
                ) : null}
                {isWrongPick ? (
                  <Badge tone="danger">
                    <X aria-hidden="true" />
                    Your pick
                  </Badge>
                ) : null}
              </label>
            );
          })}
        </fieldset>
      ) : null}

      {actions}

      {answer ? (
        <section aria-label="Answer" className="border-border flex flex-col gap-3 border-t pt-3">
          {judged ? (
            <p role="status" className="text-sm font-semibold">
              {picked === correct
                ? "You picked the right answer."
                : `Not this time. The right answer is ${LETTERS[correct]}.`}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-semibold">Answer</h3>
            {answer.verified ? (
              <Badge tone="success">
                <Calculator aria-hidden="true" />
                Checked by calculation
              </Badge>
            ) : null}
          </div>
          {correct !== null && options[correct] !== undefined ? (
            <p className="break-words whitespace-pre-wrap">
              <span className="font-semibold">{LETTERS[correct]}. </span>
              {options[correct]}
            </p>
          ) : null}
          {answer.model_answer ? (
            <p className="break-words whitespace-pre-wrap">{answer.model_answer}</p>
          ) : null}
          {answer.working ? (
            <div>
              <h4 className="text-muted text-sm font-semibold">Working</h4>
              <p className="mt-1 break-words whitespace-pre-wrap">{answer.working}</p>
            </div>
          ) : null}
          {!answer.model_answer && !answer.working && correct === null ? (
            <p className="text-muted text-sm">No answer has been written for this question yet.</p>
          ) : null}
        </section>
      ) : null}

      <SourceLine url={question.source_url} name={question.source_name} />
      {footer}
    </article>
  );
}
