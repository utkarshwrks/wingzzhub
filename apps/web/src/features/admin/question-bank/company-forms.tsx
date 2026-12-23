"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Plus, Trash2 } from "lucide-react";
import { useFieldArray, useForm } from "react-hook-form";
import { z } from "zod";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { useSingleFlight } from "@/lib/use-single-mutation";

import { applyFieldErrors, codeOf, messageOf } from "../content/shared/api-errors";
import { TextField, TextareaField } from "../content/shared/fields";
import { isHttpsUrl } from "../content/shared/url";
import { useUnsavedGuard } from "../content/shared/use-unsaved-guard";
import { isIsoDate } from "../format";
import type { Schemas } from "../queries";

import { LIMITS, type StaffCompany, type StaffRound } from "./data";

const many = (n: number) => n.toLocaleString("en-IN");

const sourceUrl = z
  .string()
  .trim()
  .max(LIMITS.url, "This link is too long.")
  .refine(isHttpsUrl, "Enter the full link to the source. It must start with https://");
const checkedOn = z.string().refine(isIsoDate, "Choose the date the source was checked.");

/** Tips as the API takes them: one per line, blank lines dropped, spaces tidied. */
export function tipLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line !== "");
}

export const companySchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Enter the company's name.")
    .max(LIMITS.name, `Keep the name under ${LIMITS.name} characters.`),
  about: z.string().max(LIMITS.about, `Keep this under ${many(LIMITS.about)} characters.`),
  hiring_process: z
    .string()
    .max(LIMITS.hiringProcess, `Keep this under ${many(LIMITS.hiringProcess)} characters.`),
  tips: z.string().superRefine((text, ctx) => {
    const lines = tipLines(text);
    if (lines.length > LIMITS.tipLines) {
      ctx.addIssue({ code: "custom", message: `Keep to ${LIMITS.tipLines} tips or fewer.` });
    } else if (lines.some((line) => line.length > LIMITS.tipLine)) {
      ctx.addIssue({
        code: "custom",
        message: `Keep each tip under ${many(LIMITS.tipLine)} characters.`,
      });
    } else if (lines.join("\n").length > LIMITS.tips) {
      ctx.addIssue({
        code: "custom",
        message: `Keep the tips under ${many(LIMITS.tips)} characters in all.`,
      });
    }
  }),
  source_url: sourceUrl,
  checked_on: checkedOn,
});

export type CompanyValues = z.infer<typeof companySchema>;

export function valuesOfCompany(c: StaffCompany): CompanyValues {
  return {
    name: c.name,
    about: c.about,
    hiring_process: c.hiring_process,
    tips: c.tips.join("\n"),
    source_url: c.source_url,
    checked_on: c.checked_on,
  };
}

/** Only the fields that changed: an edit marks the company as edited by a reviewer. */
export function updateCompanyBody(
  original: StaffCompany,
  values: CompanyValues,
): Schemas["UpdateCompany"] {
  const body: Schemas["UpdateCompany"] = {};
  if (values.name !== original.name) body.name = values.name;
  if (values.about !== original.about) body.about = values.about;
  if (values.hiring_process !== original.hiring_process) {
    body.hiring_process = values.hiring_process;
  }
  const tips = tipLines(values.tips);
  if (tips.join("\n") !== original.tips.join("\n")) body.tips = tips;
  if (values.source_url !== original.source_url) body.source_url = values.source_url;
  if (values.checked_on !== original.checked_on) body.checked_on = values.checked_on;
  return body;
}

export function CompanyForm({
  company,
  onSubmit,
}: {
  company: StaffCompany;
  onSubmit: (values: CompanyValues) => Promise<void>;
}) {
  const {
    register,
    handleSubmit,
    setError,
    reset,
    formState: { errors, isSubmitting, isDirty },
  } = useForm<CompanyValues>({
    resolver: zodResolver(companySchema),
    defaultValues: valuesOfCompany(company),
  });
  useUnsavedGuard(isDirty && !isSubmitting, "You have changes that are not saved. Leave anyway?");

  const once = useSingleFlight();
  const submit = handleSubmit(async (values) => {
    try {
      await onSubmit(values);
      reset(values);
    } catch (error) {
      const placed = applyFieldErrors(error, setError, {
        name: "name",
        about: "about",
        hiring_process: "hiring_process",
        tips: "tips",
        source_url: "source_url",
        checked_on: "checked_on",
      });
      if (!placed) setError("root", { message: messageOf(error) });
    }
  });

  return (
    <form
      onSubmit={(event) => {
        // Stop the browser's own submit even when this tap is ignored.
        event.preventDefault();
        void once(() => submit(event));
      }}
      noValidate
      className="flex flex-col gap-4"
    >
      <TextField
        id="cf-name"
        label="Name"
        maxLength={LIMITS.name}
        error={errors.name?.message}
        {...register("name")}
      />
      <TextareaField
        id="cf-about"
        label="About"
        rows={5}
        hint="Plain text. Line breaks are kept."
        error={errors.about?.message}
        {...register("about")}
      />
      <TextareaField
        id="cf-hiring"
        label="Hiring process"
        rows={8}
        error={errors.hiring_process?.message}
        {...register("hiring_process")}
      />
      <TextareaField
        id="cf-tips"
        label="Tips"
        rows={8}
        hint="One tip on each line."
        error={errors.tips?.message}
        {...register("tips")}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          id="cf-source"
          label="Source link"
          type="url"
          inputMode="url"
          placeholder="https://"
          error={errors.source_url?.message}
          {...register("source_url")}
        />
        <TextField
          id="cf-checked"
          label="Checked on"
          type="date"
          hint="The date the source was last read."
          error={errors.checked_on?.message}
          {...register("checked_on")}
        />
      </div>
      {errors.root?.message ? <Alert tone="danger">{errors.root.message}</Alert> : null}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" loading={isSubmitting}>
          Save changes
        </Button>
        {isDirty ? (
          <Button variant="secondary" onClick={() => reset(valuesOfCompany(company))}>
            Undo changes
          </Button>
        ) : null}
      </div>
    </form>
  );
}

const wholeNumber = (max: number, message: string) =>
  z
    .string()
    .trim()
    .refine((v) => v === "" || (/^\d{1,4}$/.test(v) && Number(v) <= max), message);

export const roundSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Enter the round's name.")
    .max(LIMITS.name, `Keep the name under ${LIMITS.name} characters.`),
  position: z
    .string()
    .trim()
    .refine(
      (v) => /^\d{1,2}$/.test(v) && Number(v) >= 1 && Number(v) <= LIMITS.rounds,
      `Enter the round's place in the order, from 1 to ${LIMITS.rounds}.`,
    ),
  format: z
    .string()
    .trim()
    .max(LIMITS.roundFormat, `Keep the format under ${LIMITS.roundFormat} characters.`),
  duration_minutes: z
    .string()
    .trim()
    .refine(
      (v) =>
        v === "" || (/^\d{1,4}$/.test(v) && Number(v) >= 1 && Number(v) <= LIMITS.durationMinutes),
      `Enter the minutes, from 1 to ${many(LIMITS.durationMinutes)}, or leave this empty.`,
    ),
  description: z
    .string()
    .max(LIMITS.roundDescription, `Keep this under ${many(LIMITS.roundDescription)} characters.`),
  sections: z
    .array(
      z.object({
        name: z
          .string()
          .trim()
          .min(1, "Enter the section's name, or remove it.")
          .max(LIMITS.name, `Keep the name under ${LIMITS.name} characters.`),
        questions: wholeNumber(
          LIMITS.sectionNumber,
          `Enter a whole number up to ${many(LIMITS.sectionNumber)}, or leave it empty.`,
        ),
        minutes: wholeNumber(
          LIMITS.sectionNumber,
          `Enter a whole number up to ${many(LIMITS.sectionNumber)}, or leave it empty.`,
        ),
      }),
    )
    .max(LIMITS.sections, `A round can have at most ${LIMITS.sections} sections.`),
  source_url: sourceUrl,
  checked_on: checkedOn,
});

export type RoundValues = z.infer<typeof roundSchema>;

const text = (value: number | null | undefined) =>
  value === null || value === undefined ? "" : String(value);
const number = (value: string) => (value === "" ? null : Number(value));

export function valuesOfRound(r: StaffRound): RoundValues {
  return {
    name: r.name,
    position: String(r.position),
    format: r.format,
    duration_minutes: text(r.duration_minutes),
    description: r.description,
    sections: r.sections.map((s) => ({
      name: s.name,
      questions: text(s.questions),
      minutes: text(s.minutes),
    })),
    source_url: r.source_url,
    checked_on: r.checked_on,
  };
}

/** Only the fields that changed. `sections` is always the whole list. */
export function updateRoundBody(original: StaffRound, values: RoundValues): Schemas["UpdateRound"] {
  const body: Schemas["UpdateRound"] = {};
  if (values.name !== original.name) body.name = values.name;
  if (Number(values.position) !== original.position) body.position = Number(values.position);
  if (values.format !== original.format) body.format = values.format;
  if (number(values.duration_minutes) !== original.duration_minutes) {
    body.duration_minutes = number(values.duration_minutes);
  }
  if (values.description !== original.description) body.description = values.description;
  const sections = values.sections.map((s) => ({
    name: s.name,
    questions: number(s.questions),
    minutes: number(s.minutes),
  }));
  const before = original.sections.map((s) => ({
    name: s.name,
    questions: s.questions ?? null,
    minutes: s.minutes ?? null,
  }));
  if (JSON.stringify(sections) !== JSON.stringify(before)) body.sections = sections;
  if (values.source_url !== original.source_url) body.source_url = values.source_url;
  if (values.checked_on !== original.checked_on) body.checked_on = values.checked_on;
  return body;
}

export function RoundForm({
  round,
  onSubmit,
  onCancel,
}: {
  round: StaffRound;
  onSubmit: (values: RoundValues) => Promise<void>;
  onCancel: () => void;
}) {
  const {
    register,
    handleSubmit,
    control,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<RoundValues>({
    resolver: zodResolver(roundSchema),
    defaultValues: valuesOfRound(round),
  });
  const sections = useFieldArray({ control, name: "sections" });

  const once = useSingleFlight();
  const submit = handleSubmit(async (values) => {
    try {
      await onSubmit(values);
    } catch (error) {
      if (codeOf(error) === "round_name_taken") {
        setError("name", {
          type: "server",
          message: "Another round of this company already has that name. Choose a different name.",
        });
        return;
      }
      const placed = applyFieldErrors(error, setError, {
        name: "name",
        position: "position",
        format: "format",
        duration_minutes: "duration_minutes",
        description: "description",
        source_url: "source_url",
        checked_on: "checked_on",
      });
      if (!placed) setError("root", { message: messageOf(error) });
    }
  });

  return (
    <form
      onSubmit={(event) => {
        // Stop the browser's own submit even when this tap is ignored.
        event.preventDefault();
        void once(() => submit(event));
      }}
      noValidate
      className="flex flex-col gap-4"
    >
      <TextField
        id="rf-name"
        label="Name"
        maxLength={LIMITS.name}
        error={errors.name?.message}
        {...register("name")}
      />
      <div className="grid grid-cols-2 gap-4">
        <TextField
          id="rf-position"
          label="Place in the order"
          inputMode="numeric"
          maxLength={2}
          error={errors.position?.message}
          {...register("position")}
        />
        <TextField
          id="rf-duration"
          label="Minutes"
          optional
          inputMode="numeric"
          maxLength={4}
          error={errors.duration_minutes?.message}
          {...register("duration_minutes")}
        />
      </div>
      <TextField
        id="rf-format"
        label="Format"
        optional
        maxLength={LIMITS.roundFormat}
        hint="For example: Online test, or Technical interview."
        error={errors.format?.message}
        {...register("format")}
      />
      <TextareaField
        id="rf-description"
        label="Description"
        optional
        rows={5}
        error={errors.description?.message}
        {...register("description")}
      />

      <fieldset className="flex flex-col gap-3">
        <legend className="text-sm font-medium">Sections</legend>
        {sections.fields.length === 0 ? (
          <p className="text-muted text-sm">This round has no sections.</p>
        ) : null}
        {sections.fields.map((field, index) => {
          const rowErrors = errors.sections?.[index];
          const message =
            rowErrors?.name?.message ??
            rowErrors?.questions?.message ??
            rowErrors?.minutes?.message;
          const n = index + 1;
          return (
            <div key={field.id} className="flex flex-col gap-1">
              <div className="grid grid-cols-[1fr_5rem_5rem_auto] items-center gap-2">
                <Input
                  aria-label={`Section ${n} name`}
                  placeholder="Section"
                  aria-invalid={rowErrors?.name ? true : undefined}
                  {...register(`sections.${index}.name`)}
                />
                <Input
                  aria-label={`Section ${n} questions`}
                  placeholder="Qs"
                  inputMode="numeric"
                  aria-invalid={rowErrors?.questions ? true : undefined}
                  {...register(`sections.${index}.questions`)}
                />
                <Input
                  aria-label={`Section ${n} minutes`}
                  placeholder="Min"
                  inputMode="numeric"
                  aria-invalid={rowErrors?.minutes ? true : undefined}
                  {...register(`sections.${index}.minutes`)}
                />
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove section ${n}`}
                  onClick={() => sections.remove(index)}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </div>
              {message ? (
                <p role="alert" className="text-danger text-sm font-medium">
                  {message}
                </p>
              ) : null}
            </div>
          );
        })}
        <Button
          variant="secondary"
          size="sm"
          className="h-11 self-start"
          disabled={sections.fields.length >= LIMITS.sections}
          onClick={() => sections.append({ name: "", questions: "", minutes: "" })}
        >
          <Plus aria-hidden="true" />
          Add section
        </Button>
      </fieldset>

      <TextField
        id="rf-source"
        label="Source link"
        type="url"
        inputMode="url"
        placeholder="https://"
        error={errors.source_url?.message}
        {...register("source_url")}
      />
      <TextField
        id="rf-checked"
        label="Checked on"
        type="date"
        error={errors.checked_on?.message}
        {...register("checked_on")}
      />
      {errors.root?.message ? <Alert tone="danger">{errors.root.message}</Alert> : null}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" loading={isSubmitting}>
          Save round
        </Button>
      </div>
    </form>
  );
}
