"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useFieldArray, useForm, useWatch } from "react-hook-form";
import { z } from "zod";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox, Input } from "@/components/ui/field";
import {
  DIFFICULTIES,
  DIFFICULTY_LABEL,
  KIND_LABEL,
  QUESTION_KINDS,
} from "@/features/question-bank/format";
import { api, unwrap } from "@/lib/api/client";
import { useSingleFlight } from "@/lib/use-single-mutation";

import { applyFieldErrors, codeOf, messageOf } from "../content/shared/api-errors";
import { SelectField, TextField, TextareaField } from "../content/shared/fields";
import { isHttpsUrl } from "../content/shared/url";
import { useUnsavedGuard } from "../content/shared/use-unsaved-guard";
import type { Schemas } from "../queries";

import { LIMITS, staffBankKeys, type StaffQuestion } from "./data";
import { useCompanyOptions } from "./questions-tab";

const LETTERS = "ABCDEFGH";
const many = (n: number) => n.toLocaleString("en-IN");

/** Shape and friendly messages only. The API checks everything again. */
export const questionSchema = z
  .object({
    company_id: z.string(),
    round_id: z.string(),
    topic: z
      .string()
      .trim()
      .min(1, "Enter a topic.")
      .max(LIMITS.topic, `Keep the topic under ${LIMITS.topic} characters.`),
    kind: z.enum(QUESTION_KINDS, "Choose a type."),
    difficulty: z.enum(DIFFICULTIES, "Choose a difficulty."),
    year_reported: z
      .string()
      .trim()
      .refine(
        (v) =>
          v === "" ||
          (/^\d{4}$/.test(v) && Number(v) >= LIMITS.minYear && Number(v) <= LIMITS.maxYear),
        `Enter a year from ${LIMITS.minYear} to ${LIMITS.maxYear}, or leave this empty.`,
      ),
    source_url: z
      .string()
      .trim()
      .max(LIMITS.url, "This link is too long.")
      .refine(isHttpsUrl, "Enter the full link to the source. It must start with https://"),
    source_name: z
      .string()
      .trim()
      .max(LIMITS.sourceName, `Keep the source name under ${LIMITS.sourceName} characters.`),
    prompt: z
      .string()
      .max(LIMITS.prompt, `Keep the question under ${many(LIMITS.prompt)} characters.`)
      .refine((v) => v.trim().length > 0, "Enter the question."),
    options: z
      .array(
        z.object({
          text: z
            .string()
            .trim()
            .min(1, "Enter this option, or remove it.")
            .max(LIMITS.option, `Keep each option under ${many(LIMITS.option)} characters.`),
        }),
      )
      .max(LIMITS.maxOptions, `A question can have at most ${LIMITS.maxOptions} options.`),
    /** The position of the correct option as text, or "" when none is marked. */
    correct: z.string(),
    model_answer: z
      .string()
      .max(LIMITS.answer, `Keep the answer under ${many(LIMITS.answer)} characters.`),
    working: z
      .string()
      .max(LIMITS.answer, `Keep the working under ${many(LIMITS.answer)} characters.`),
    verified: z.boolean(),
  })
  .superRefine((values, ctx) => {
    if (values.options.length === 1) {
      ctx.addIssue({
        code: "custom",
        path: ["correct"],
        message: `Add at least ${LIMITS.minOptions} options, or remove them all to make this an open question.`,
      });
    } else if (values.correct !== "" && Number(values.correct) >= values.options.length) {
      ctx.addIssue({
        code: "custom",
        path: ["correct"],
        message: "Mark one of the options as the correct one.",
      });
    }
  });

export type QuestionValues = z.infer<typeof questionSchema>;

export const BLANK_QUESTION: QuestionValues = {
  company_id: "",
  round_id: "",
  topic: "",
  kind: "aptitude",
  difficulty: "medium",
  year_reported: "",
  source_url: "",
  source_name: "",
  prompt: "",
  options: [],
  correct: "",
  model_answer: "",
  working: "",
  verified: false,
};

export function valuesOfQuestion(q: StaffQuestion): QuestionValues {
  return {
    company_id: q.company_id ?? "",
    round_id: q.round_id ?? "",
    topic: q.topic,
    kind: q.kind,
    difficulty: q.difficulty,
    year_reported: q.year_reported === null ? "" : String(q.year_reported),
    source_url: q.source_url,
    source_name: q.source_name,
    prompt: q.prompt,
    options: (q.options ?? []).map((text) => ({ text })),
    correct: q.options && q.correct_index !== null ? String(q.correct_index) : "",
    model_answer: q.model_answer,
    working: q.working,
    verified: q.verified,
  };
}

/** The form's answer part as the API stores it: no options means no correct option. */
function answerOf(values: QuestionValues): {
  options: string[] | null;
  correct_index: number | null;
} {
  const options = values.options.map((o) => o.text);
  if (options.length === 0) return { options: null, correct_index: null };
  return { options, correct_index: values.correct === "" ? null : Number(values.correct) };
}

/** The body for adding a question by hand. It is always saved as a draft. */
export function createQuestionBody(values: QuestionValues): Schemas["CreateQuestion"] {
  const company = values.company_id || null;
  return {
    company_id: company,
    round_id: company ? values.round_id || null : null,
    topic: values.topic,
    kind: values.kind,
    difficulty: values.difficulty,
    year_reported: values.year_reported === "" ? null : Number(values.year_reported),
    source_url: values.source_url,
    source_name: values.source_name,
    prompt: values.prompt,
    ...answerOf(values),
    model_answer: values.model_answer,
    working: values.working,
    verified: values.verified,
  };
}

/**
 * Only the fields that changed. An edit marks the question as edited by a
 * reviewer, so nothing is sent when nothing changed. Clearing the options
 * sends `correct_index: null` with them.
 */
export function updateQuestionBody(
  original: StaffQuestion,
  values: QuestionValues,
): Schemas["UpdateQuestion"] {
  const next = createQuestionBody({ ...values, company_id: original.company_id ?? "" });
  const body: Schemas["UpdateQuestion"] = {};
  if (next.round_id !== original.round_id) body.round_id = next.round_id;
  if (next.topic !== original.topic) body.topic = next.topic;
  if (next.kind !== original.kind) body.kind = next.kind;
  if (next.difficulty !== original.difficulty) body.difficulty = next.difficulty;
  if (next.year_reported !== original.year_reported) body.year_reported = next.year_reported;
  if (next.source_url !== original.source_url) body.source_url = next.source_url;
  if (next.source_name !== original.source_name) body.source_name = next.source_name;
  if (next.prompt !== original.prompt) body.prompt = next.prompt;
  if (next.model_answer !== original.model_answer) body.model_answer = next.model_answer;
  if (next.working !== original.working) body.working = next.working;
  if (next.verified !== original.verified) body.verified = next.verified;
  const optionsChanged =
    JSON.stringify(next.options ?? null) !== JSON.stringify(original.options ?? null);
  const correct = next.correct_index ?? null;
  if (optionsChanged) {
    body.options = next.options ?? null;
    body.correct_index = correct;
  } else if (correct !== original.correct_index) {
    body.correct_index = correct;
  }
  return body;
}

const SERVER_FIELDS = {
  company_id: "company_id",
  round_id: "round_id",
  topic: "topic",
  kind: "kind",
  difficulty: "difficulty",
  year_reported: "year_reported",
  source_url: "source_url",
  source_name: "source_name",
  prompt: "prompt",
  options: "correct",
  correct_index: "correct",
  model_answer: "model_answer",
  working: "working",
} as const;

/**
 * Every editable field of a question. `original` is given when editing: the
 * company of a question cannot be changed, so it is shown but not offered.
 */
export function QuestionForm({
  original,
  submitLabel,
  onSubmit,
}: {
  original?: StaffQuestion;
  submitLabel: string;
  /** Throw to show the failure on the form. */
  onSubmit: (values: QuestionValues) => Promise<void>;
}) {
  const {
    register,
    handleSubmit,
    control,
    setValue,
    setError,
    reset,
    formState: { errors, isSubmitting, isDirty },
  } = useForm<QuestionValues>({
    resolver: zodResolver(questionSchema),
    defaultValues: original ? valuesOfQuestion(original) : BLANK_QUESTION,
  });
  const options = useFieldArray({ control, name: "options" });
  const correct = useWatch({ control, name: "correct" });
  const chosenCompany = useWatch({ control, name: "company_id" });
  const roundId = useWatch({ control, name: "round_id" });
  const companyId = original ? (original.company_id ?? "") : chosenCompany;
  const companies = useCompanyOptions();
  const rounds = useQuery({
    queryKey: staffBankKeys.roundsOf(companyId),
    queryFn: async () => {
      const page = await unwrap(
        api.GET("/api/v1/staff/question-bank/rounds", {
          params: { query: { company_id: companyId, limit: 100 } },
        }),
      );
      return page.items.map((r) => ({ id: r.id, name: r.name }));
    },
    enabled: companyId !== "",
    staleTime: 60_000,
  });
  useUnsavedGuard(isDirty && !isSubmitting, "You have changes that are not saved. Leave anyway?");

  const setCorrect = (value: string) =>
    setValue("correct", value, { shouldDirty: true, shouldValidate: true });

  function removeOption(index: number) {
    const marked = correct === "" ? null : Number(correct);
    options.remove(index);
    if (marked === null) return;
    if (marked === index || options.fields.length <= 1) setCorrect("");
    else if (marked > index) setCorrect(String(marked - 1));
  }

  function clearOptions() {
    options.replace([]);
    // An open question has no correct option.
    setCorrect("");
  }

  const once = useSingleFlight();
  const submit = handleSubmit((values) =>
    once(async () => {
      try {
        await onSubmit(values);
        reset(values);
      } catch (error) {
        if (codeOf(error) === "question_exists") {
          setError("prompt", {
            type: "server",
            message:
              "This question is already in the bank for this company. Open the existing one instead of adding it again.",
          });
          return;
        }
        if (!applyFieldErrors(error, setError, SERVER_FIELDS)) {
          setError("root", { message: messageOf(error) });
        }
      }
    }),
  );

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-5">
      <div className="grid gap-4 sm:grid-cols-2">
        {original ? (
          <div className="flex flex-col gap-1.5">
            <p className="text-sm font-medium">Company</p>
            <p className="flex min-h-11 items-center">{original.company_name ?? "General"}</p>
            <p className="text-muted text-sm">The company of a question cannot be changed.</p>
          </div>
        ) : (
          <SelectField
            id="qf-company"
            label="Company"
            hint="Choose General for a question that belongs to no company."
            error={errors.company_id?.message}
            {...register("company_id", { onChange: () => setValue("round_id", "") })}
          >
            <option value="">General (no company)</option>
            {(companies.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </SelectField>
        )}
        <SelectField
          id="qf-round"
          label="Round"
          optional
          disabled={companyId === ""}
          hint={companyId === "" ? "Rounds belong to a company." : undefined}
          error={errors.round_id?.message}
          {...register("round_id")}
          // Controlled on purpose. The question's own round is on the list
          // from the start as a placeholder option; when the company's rounds
          // arrive that option is swapped for the real one, and an
          // uncontrolled select would fall back to "No round" at that moment.
          value={roundId}
        >
          <option value="">No round</option>
          {roundId && !(rounds.data ?? []).some((r) => r.id === roundId) ? (
            <option value={roundId}>{original?.round_name ?? "Selected round"}</option>
          ) : null}
          {(rounds.data ?? []).map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </SelectField>
        <TextField
          id="qf-topic"
          label="Topic"
          maxLength={LIMITS.topic}
          error={errors.topic?.message}
          {...register("topic")}
        />
        <SelectField id="qf-kind" label="Type" error={errors.kind?.message} {...register("kind")}>
          {QUESTION_KINDS.map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </SelectField>
        <SelectField
          id="qf-difficulty"
          label="Difficulty"
          error={errors.difficulty?.message}
          {...register("difficulty")}
        >
          {DIFFICULTIES.map((d) => (
            <option key={d} value={d}>
              {DIFFICULTY_LABEL[d]}
            </option>
          ))}
        </SelectField>
        <TextField
          id="qf-year"
          label="Year reported"
          optional
          inputMode="numeric"
          maxLength={4}
          hint="The year the source gives for the drive or interview."
          error={errors.year_reported?.message}
          {...register("year_reported")}
        />
        <TextField
          id="qf-source-url"
          label="Source link"
          type="url"
          inputMode="url"
          placeholder="https://"
          hint="The exact page where the question was read. A question without a source is not stored."
          error={errors.source_url?.message}
          {...register("source_url")}
        />
        <TextField
          id="qf-source-name"
          label="Source name"
          optional
          maxLength={LIMITS.sourceName}
          hint="For example: GeeksforGeeks interview experience, 2024."
          error={errors.source_name?.message}
          {...register("source_name")}
        />
      </div>

      <TextareaField
        id="qf-prompt"
        label="Question"
        rows={6}
        hint="Plain text. Line breaks are kept, so pseudocode can be typed as it is."
        error={errors.prompt?.message}
        className="font-mono text-sm"
        {...register("prompt")}
      />

      <fieldset className="flex flex-col gap-3">
        <legend className="text-sm font-medium">Options</legend>
        <p id="qf-options-hint" className="text-muted text-sm">
          {options.fields.length === 0
            ? "This is an open question (HR, essay, coding): it has no options."
            : `Between ${LIMITS.minOptions} and ${LIMITS.maxOptions} options. Mark the correct one.`}
        </p>
        {options.fields.map((field, index) => {
          const error = errors.options?.[index]?.text?.message;
          return (
            <div key={field.id} className="flex flex-col gap-1">
              <div className="flex items-center gap-2">
                <label className="flex min-h-11 shrink-0 cursor-pointer items-center gap-2 pr-1">
                  <input
                    type="radio"
                    name="qf-correct"
                    className="size-5 accent-(--accent)"
                    checked={correct === String(index)}
                    onChange={() => setCorrect(String(index))}
                  />
                  <span className="font-semibold">{LETTERS[index]}</span>
                  <span className="sr-only">is the correct option</span>
                </label>
                <Input
                  aria-label={`Option ${LETTERS[index]}`}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? `qf-option-${index}-error` : undefined}
                  {...register(`options.${index}.text`)}
                />
                <Button
                  variant="ghost"
                  size="icon"
                  className="shrink-0"
                  aria-label={`Remove option ${LETTERS[index]}`}
                  onClick={() => removeOption(index)}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </div>
              {error ? (
                <p id={`qf-option-${index}-error`} className="text-danger text-sm font-medium">
                  {error}
                </p>
              ) : null}
            </div>
          );
        })}
        {errors.correct?.message ? (
          <p role="alert" className="text-danger text-sm font-medium">
            {errors.correct.message}
          </p>
        ) : null}
        {errors.options?.message || errors.options?.root?.message ? (
          <p role="alert" className="text-danger text-sm font-medium">
            {errors.options.message ?? errors.options.root?.message}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            size="sm"
            className="h-11"
            disabled={options.fields.length >= LIMITS.maxOptions}
            onClick={() =>
              // The first press gives the two options a question needs at least.
              options.append(
                options.fields.length === 0 ? [{ text: "" }, { text: "" }] : { text: "" },
              )
            }
          >
            <Plus aria-hidden="true" />
            {options.fields.length === 0 ? "Add options" : "Add option"}
          </Button>
          {options.fields.length > 0 ? (
            <>
              <Button
                variant="secondary"
                size="sm"
                className="h-11"
                disabled={correct === ""}
                onClick={() => setCorrect("")}
              >
                No correct option
              </Button>
              <Button variant="secondary" size="sm" className="h-11" onClick={clearOptions}>
                Remove all options
              </Button>
            </>
          ) : null}
        </div>
      </fieldset>

      <TextareaField
        id="qf-answer"
        label="Model answer"
        optional
        rows={4}
        error={errors.model_answer?.message}
        {...register("model_answer")}
      />
      <TextareaField
        id="qf-working"
        label="Working"
        optional
        rows={6}
        hint="The steps that lead to the answer. Students see this after they reveal the answer."
        error={errors.working?.message}
        {...register("working")}
      />
      <Checkbox
        label="Checked by calculation"
        description="Tick only when the answer was recomputed and found to be right. Students see this as a badge."
        {...register("verified")}
      />

      {errors.root?.message ? <Alert tone="danger">{errors.root.message}</Alert> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" loading={isSubmitting}>
          {submitLabel}
        </Button>
        {original && isDirty ? (
          <Button variant="secondary" onClick={() => reset(valuesOfQuestion(original))}>
            Undo changes
          </Button>
        ) : null}
      </div>
    </form>
  );
}
