import { z } from "zod";

import type { components } from "@/lib/api/schema";

export type StaffPrompt = components["schemas"]["StaffWritingPrompt"];
export type Kind = StaffPrompt["kind"];

export const KIND_LABEL: Record<Kind, string> = { essay: "Essay", story: "Story", ppdt: "PPDT" };
export const LEVELS = ["basic", "intermediate", "advanced"] as const;
export const LEVEL_LABEL: Record<(typeof LEVELS)[number], string> = {
  basic: "Basic",
  intermediate: "Intermediate",
  advanced: "Advanced",
};

export const PICTURE_MAX_BYTES = 1_048_576;
export const PICTURE_TYPES = ["image/jpeg", "image/png", "image/webp"];
export const PICTURE_RIGHTS = "Upload only pictures the academy has the right to use.";

/** Why a chosen file cannot be a prompt picture, or null. The API decides from the bytes. */
export function pictureProblem(file: { type: string; size: number }): string | null {
  if (!PICTURE_TYPES.includes(file.type)) return "Choose a JPEG, PNG or WebP picture.";
  if (file.size > PICTURE_MAX_BYTES) return "The picture must be 1 MB or smaller.";
  if (file.size === 0) return "That file is empty.";
  return null;
}

const whole = (label: string, min: number, max: number) =>
  z
    .string()
    .trim()
    .regex(/^\d+$/, `Enter ${label} as a whole number.`)
    .refine((text) => Number(text) >= min && Number(text) <= max, `Use ${min} to ${max}.`);

/** Shape and friendly messages only. The API validates everything again. */
export const promptSchema = z
  .object({
    kind: z.enum(["essay", "story", "ppdt"]),
    title: z
      .string()
      .trim()
      .min(1, "Enter a title.")
      .max(200, "Keep the title under 200 characters."),
    instructions: z
      .string()
      .trim()
      .min(1, "Enter what the student should write about.")
      .max(2000, "Keep the instructions under 2,000 characters."),
    min_words: whole("the fewest words", 1, 1500),
    max_words: whole("the most words", 1, 1500),
    time_limit: z
      .string()
      .trim()
      .refine(
        (text) => text === "" || (/^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= 180),
        "Leave empty for no limit, or use 1 to 180 minutes.",
      ),
    level: z.enum(LEVELS),
    reviewer_notes: z.string().trim().max(4000, "Keep the notes under 4,000 characters."),
    model_answer: z.string().trim().max(6000, "Keep the model answer under 6,000 characters."),
  })
  .superRefine((values, context) => {
    if (Number(values.min_words) > Number(values.max_words)) {
      context.addIssue({
        code: "custom",
        path: ["max_words"],
        message: "The most words cannot be fewer than the fewest.",
      });
    }
    if (values.kind === "ppdt" && values.reviewer_notes.length === 0) {
      context.addIssue({
        code: "custom",
        path: ["reviewer_notes"],
        message: "Describe the picture: the AI never sees it and relies on these notes.",
      });
    }
  });
export type PromptValues = z.infer<typeof promptSchema>;

export function promptDefaults(prompt?: StaffPrompt): PromptValues {
  return {
    kind: prompt?.kind ?? "essay",
    title: prompt?.title ?? "",
    instructions: prompt?.instructions ?? "",
    min_words: String(prompt?.min_words ?? 150),
    max_words: String(prompt?.max_words ?? 300),
    time_limit: prompt?.time_limit_minutes ? String(prompt.time_limit_minutes) : "",
    level: prompt?.level ?? "intermediate",
    reviewer_notes: prompt?.reviewer_notes ?? "",
    model_answer: prompt?.model_answer ?? "",
  };
}

/** The request body for a form. A PPDT is timed by the server, so it carries no time limit. */
export function promptBody(values: PromptValues) {
  return {
    kind: values.kind,
    title: values.title,
    instructions: values.instructions,
    min_words: Number(values.min_words),
    max_words: Number(values.max_words),
    time_limit_minutes:
      values.kind === "ppdt" || values.time_limit === "" ? null : Number(values.time_limit),
    level: values.level,
    reviewer_notes: values.reviewer_notes,
    model_answer: values.model_answer,
  };
}
