import { z } from "zod";

import { isOptionalHttps, linesOf, listProblem } from "./shared";

export const MBA_SECTIONS = ["case-studies", "presentation-topics", "presentations"] as const;
export type MbaSection = (typeof MBA_SECTIONS)[number];

export const MBA_LABEL: Record<MbaSection, { many: string; one: string }> = {
  "case-studies": { many: "Case studies", one: "case study" },
  "presentation-topics": { many: "Presentation topics", one: "presentation topic" },
  presentations: { many: "Effective presentations", one: "presentation" },
};

export function isMbaSection(value: string | undefined): value is MbaSection {
  return (MBA_SECTIONS as readonly string[]).includes(value ?? "");
}

export function mbaHref(section: MbaSection): string {
  return section === "case-studies" ? "/admin/mba" : `/admin/mba?section=${section}`;
}

const title = z
  .string()
  .trim()
  .min(1, "Enter a title.")
  .max(200, "Keep the title under 200 characters.");
const tag = (what: string) =>
  z.string().trim().min(1, `Enter a ${what}.`).max(60, `Keep the ${what} under 60 characters.`);

function list(
  field: string,
  limits: { max: number; maxLength: number; one: string },
): (values: Record<string, unknown>, ctx: z.RefinementCtx) => void {
  return (values, ctx) => {
    const problem = listProblem(linesOf(String(values[field] ?? "")), limits);
    if (problem) ctx.addIssue({ code: "custom", path: [field], message: problem });
  };
}

/** Shape and friendly messages only. The API validates everything again. */
export const caseStudySchema = z
  .object({
    title,
    topic: tag("topic"),
    summary: z
      .string()
      .trim()
      .min(1, "Enter a short summary.")
      .max(500, "Keep the summary under 500 characters."),
    body: z.string().trim().max(20000, "Keep the case under 20,000 characters."),
    questions: z.string(),
  })
  .superRefine(list("questions", { max: 10, maxLength: 300, one: "question" }));
export type CaseStudyValues = z.infer<typeof caseStudySchema>;

export const presentationTopicSchema = z
  .object({
    title,
    category: tag("category"),
    brief: z
      .string()
      .trim()
      .min(1, "Enter the brief.")
      .max(1000, "Keep the brief under 1,000 characters."),
    points: z.string(),
    suggested_minutes: z
      .string()
      .trim()
      .refine(
        (value) => value === "" || (/^\d{1,3}$/.test(value) && +value >= 1 && +value <= 120),
        "Enter 1 to 120 minutes, or leave it empty.",
      ),
  })
  .superRefine(list("points", { max: 8, maxLength: 200, one: "point" }));
export type PresentationTopicValues = z.infer<typeof presentationTopicSchema>;

export const presentationSchema = z
  .object({
    title,
    what_works: z
      .string()
      .trim()
      .min(1, "Say what makes it effective.")
      .max(1500, "Keep this under 1,500 characters."),
    tips: z.string(),
    slides_url: z
      .string()
      .trim()
      .max(500, "This link is too long.")
      .refine(isOptionalHttps, "Enter a full link that starts with https://"),
  })
  .superRefine(list("tips", { max: 8, maxLength: 200, one: "tip" }));
export type PresentationValues = z.infer<typeof presentationSchema>;

export function caseStudyBody(values: CaseStudyValues) {
  return {
    title: values.title,
    topic: values.topic,
    summary: values.summary,
    body: values.body || null,
    questions: linesOf(values.questions),
  };
}

export function presentationTopicBody(values: PresentationTopicValues) {
  return {
    title: values.title,
    category: values.category,
    brief: values.brief,
    points: linesOf(values.points),
    suggested_minutes: values.suggested_minutes ? Number(values.suggested_minutes) : null,
  };
}

export function presentationBody(values: PresentationValues) {
  return {
    title: values.title,
    what_works: values.what_works,
    tips: linesOf(values.tips),
    slides_url: values.slides_url || null,
  };
}

export const MBA_PDF_MAX_BYTES = 20 * 1024 * 1024;

/** Why this file cannot be uploaded, before anything is sent. Null when it can. */
export function pdfProblem(file: { type: string; size: number; name: string }): string | null {
  if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
    return "Choose a PDF file.";
  }
  if (file.size > MBA_PDF_MAX_BYTES) return "This PDF is larger than 20 MB.";
  if (file.size === 0) return "This file is empty.";
  return null;
}
