"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useFieldArray, useForm, useWatch } from "react-hook-form";
import { z } from "zod";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DialogClose } from "@/components/ui/dialog";
import { Checkbox, Input } from "@/components/ui/field";

import { applyFieldErrors, messageOf } from "../content/shared/api-errors";
import { TextareaField } from "../content/shared/fields";
import { LETTERS, letter, type Question, type QuestionBody } from "./data";

export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 6;

/** Shape and friendly messages only. The API validates everything again. */
export const questionSchema = z
  .object({
    prompt: z
      .string()
      .trim()
      .min(1, "Enter the question.")
      .max(2000, "Keep the question under 2,000 characters."),
    options: z
      .array(
        z.object({
          text: z
            .string()
            .trim()
            .min(1, "Enter this option, or remove it.")
            .max(500, "Keep each option under 500 characters."),
        }),
      )
      .min(MIN_OPTIONS, "A question needs at least 2 options.")
      .max(MAX_OPTIONS, "A question can have at most 6 options."),
    correct: z.number().int(),
    explanation: z.string().trim().max(2000, "Keep the explanation under 2,000 characters."),
  })
  .refine((values) => values.correct >= 0 && values.correct < values.options.length, {
    path: ["correct"],
    message: "Choose which option is correct.",
  });

export type QuestionValues = z.infer<typeof questionSchema>;

export function questionBody(values: QuestionValues): QuestionBody {
  return {
    prompt: values.prompt,
    options: values.options.map((option) => option.text),
    correct_index: values.correct,
    explanation: values.explanation || null,
  };
}

/** Where the correct answer is after the option at `from` moves to `to`. */
export function correctAfterMove(correct: number, from: number, to: number): number {
  if (correct === from) return to;
  if (from < correct && to >= correct) return correct - 1;
  if (from > correct && to <= correct) return correct + 1;
  return correct;
}

/** Where the correct answer is after the option at `removed` is taken out (-1: it was the correct one). */
export function correctAfterRemove(correct: number, removed: number): number {
  if (correct === removed) return -1;
  return correct > removed ? correct - 1 : correct;
}

/**
 * Add or edit one question. When students have already answered the quiz,
 * the option order is locked until the admin says they understand the risk:
 * answers are stored as option positions.
 */
export function QuestionForm({
  question,
  hasAttempts,
  onSubmit,
  onDirtyChange,
}: {
  question?: Question;
  hasAttempts: boolean;
  /** Saves the question. Throw the API's error to have it shown in the form. */
  onSubmit: (body: QuestionBody) => Promise<unknown>;
  /** Told whenever the form starts or stops holding text that is not saved. */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const [unlocked, setUnlocked] = useState(false);
  const locked = Boolean(question) && hasAttempts && !unlocked;

  const {
    register,
    handleSubmit,
    control,
    setValue,
    setError,
    formState: { errors, isSubmitting, isDirty },
  } = useForm<QuestionValues>({
    resolver: zodResolver(questionSchema),
    defaultValues: {
      prompt: question?.prompt ?? "",
      options: (question?.options ?? ["", "", "", ""]).map((text) => ({ text })),
      correct: question?.correct_index ?? -1,
      explanation: question?.explanation ?? "",
    },
  });
  const options = useFieldArray({ control, name: "options" });
  const correct = useWatch({ control, name: "correct" });
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const submit = handleSubmit(async (values) => {
    setProblem(null);
    try {
      await onSubmit(questionBody(values));
    } catch (error) {
      const placed = applyFieldErrors(error, setError, {
        prompt: "prompt",
        correct_index: "correct",
        explanation: "explanation",
      });
      if (!placed) setProblem(messageOf(error));
    }
  });

  const move = (from: number, to: number) => {
    options.move(from, to);
    setValue("correct", correctAfterMove(correct, from, to), { shouldDirty: true });
  };
  const remove = (index: number) => {
    options.remove(index);
    setValue("correct", correctAfterRemove(correct, index), { shouldDirty: true });
  };

  const optionsError = errors.options?.root?.message ?? errors.options?.message;

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-4">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      {question && hasAttempts ? (
        <Alert tone="warning" title="Students have already answered this quiz" live={false}>
          You can correct the wording or the answer key. After changing the key, press Rescore so
          scores are updated. Answers are stored by position (first option, second option…), so
          moving or removing options would change what students are recorded as having chosen.
          <Checkbox
            className="mt-1"
            label="Let me move and remove options anyway"
            checked={unlocked}
            onChange={(event) => setUnlocked(event.target.checked)}
          />
        </Alert>
      ) : null}

      <TextareaField
        id="question-prompt"
        label="Question"
        rows={3}
        error={errors.prompt?.message}
        {...register("prompt")}
      />

      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">Options</legend>
        <p className="text-muted text-sm">
          {MIN_OPTIONS} to {MAX_OPTIONS} options. Mark the correct one.
        </p>
        <ol className="flex flex-col gap-2">
          {options.fields.map((field, index) => {
            const name = `Option ${letter(index)}`;
            const error = errors.options?.[index]?.text?.message;
            return (
              <li key={field.id} className="flex flex-col gap-1">
                <div className="flex items-center gap-2">
                  <label className="flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 text-sm font-semibold">
                    <input
                      type="radio"
                      name="correct-option"
                      className="size-5 accent-(--accent)"
                      checked={correct === index}
                      onChange={() =>
                        setValue("correct", index, { shouldDirty: true, shouldValidate: true })
                      }
                      aria-label={`${name} is the correct answer`}
                    />
                    <span aria-hidden="true">{LETTERS[index]})</span>
                  </label>
                  <Input
                    aria-label={name}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? `option-${index}-error` : undefined}
                    autoComplete="off"
                    {...register(`options.${index}.text`)}
                  />
                  {locked ? null : (
                    <div className="flex shrink-0">
                      <button
                        type="button"
                        className="text-muted hover:bg-surface-2 inline-flex size-9 items-center justify-center rounded-md disabled:opacity-35"
                        aria-label={`Move ${name} up`}
                        disabled={index === 0}
                        onClick={() => move(index, index - 1)}
                      >
                        <ArrowUp className="size-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="text-muted hover:bg-surface-2 inline-flex size-9 items-center justify-center rounded-md disabled:opacity-35"
                        aria-label={`Move ${name} down`}
                        disabled={index === options.fields.length - 1}
                        onClick={() => move(index, index + 1)}
                      >
                        <ArrowDown className="size-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="text-muted hover:bg-surface-2 inline-flex size-9 items-center justify-center rounded-md disabled:opacity-35"
                        aria-label={`Remove ${name}`}
                        disabled={options.fields.length <= MIN_OPTIONS}
                        onClick={() => remove(index)}
                      >
                        <X className="size-4" aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>
                {error ? (
                  <p id={`option-${index}-error`} className="text-danger text-sm font-medium">
                    {error}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ol>
        {optionsError ? <p className="text-danger text-sm font-medium">{optionsError}</p> : null}
        {errors.correct?.message ? (
          <p className="text-danger text-sm font-medium" role="alert">
            {errors.correct.message}
          </p>
        ) : null}
        {options.fields.length < MAX_OPTIONS ? (
          <div>
            <Button size="sm" variant="secondary" onClick={() => options.append({ text: "" })}>
              <Plus aria-hidden="true" />
              Add option
            </Button>
          </div>
        ) : null}
      </fieldset>

      <TextareaField
        id="question-explanation"
        label="Explanation"
        optional
        hint="Shown to students with the key after the quiz closes."
        rows={2}
        error={errors.explanation?.message}
        {...register("explanation")}
      />

      <div className="flex justify-end gap-2">
        <DialogClose asChild>
          <Button variant="secondary">Cancel</Button>
        </DialogClose>
        <Button type="submit" loading={isSubmitting}>
          {question ? "Save question" : "Add question"}
        </Button>
      </div>
    </form>
  );
}
