import { z } from "zod";

import type { components } from "@/lib/api/schema";

import { isHttpsUrl } from "../content/shared/url";
import { ISO_DATE, todayInIndia } from "../format";
import { commaList, listProblem } from "../weekly/shared";

export type Opening = components["schemas"]["StaffOpening"];
type CreateOpening = components["schemas"]["CreateOpening"];

export const KINDS = ["internship", "full_time", "part_time", "contract"] as const;
export const KIND_LABEL: Record<(typeof KINDS)[number], string> = {
  internship: "Internship",
  full_time: "Full time",
  part_time: "Part time",
  contract: "Contract",
};
export const LEVELS = ["", "intern", "entry", "junior", "mid", "senior"] as const;
export const LEVEL_LABEL: Record<(typeof LEVELS)[number], string> = {
  "": "Not stated",
  intern: "Intern",
  entry: "Entry level",
  junior: "Junior",
  mid: "Mid level",
  senior: "Senior",
};

const EMAIL = /^[^\s@<>?&#%,;]+@[^\s@<>?&#%,;]+\.[a-z]{2,}$/i;

/** Shape and friendly messages only. The API validates everything again. */
export const openingSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, "Enter the title.")
      .max(160, "Keep the title under 160 characters."),
    company: z
      .string()
      .trim()
      .min(1, "Enter the company.")
      .max(120, "Keep the company under 120 characters."),
    kind: z.enum(KINDS),
    level: z.enum(LEVELS),
    location: z
      .string()
      .trim()
      .min(1, "Enter the city, or Remote.")
      .max(120, "Keep the location under 120 characters."),
    is_remote: z.boolean(),
    salary_text: z.string().trim().max(120, "Keep this under 120 characters."),
    skills: z.string().superRefine((value, ctx) => {
      const problem = listProblem(commaList(value), { max: 40, maxLength: 40, one: "skill" });
      if (problem) ctx.addIssue({ code: "custom", message: problem });
    }),
    description: z
      .string()
      .trim()
      .min(1, "Describe the opening.")
      .max(8000, "Keep the description under 8,000 characters."),
    apply_url: z
      .string()
      .trim()
      .refine((value) => value === "" || isHttpsUrl(value), "Enter a full https:// link."),
    apply_email: z
      .string()
      .trim()
      .refine((value) => value === "" || EMAIL.test(value), "Enter one email address."),
    closes_on: z
      .string()
      .regex(ISO_DATE, "Choose the closing date.")
      .refine((value) => value >= todayInIndia(), "Choose today or a later date."),
  })
  .superRefine((value, ctx) => {
    if (!value.apply_url && !value.apply_email) {
      ctx.addIssue({
        code: "custom",
        path: ["apply_url"],
        message: "Enter a link or an email address to apply to.",
      });
    }
  });
export type OpeningValues = z.infer<typeof openingSchema>;

/** The closing date is the end of that day in India. */
export const closesAt = (day: string) => `${day}T23:59:59+05:30`;

export function dayInIndia(value: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(value));
}

export function valuesOf(opening?: Opening): OpeningValues {
  const level = opening?.seniority[0] ?? "";
  return {
    title: opening?.title ?? "",
    company: opening?.company ?? "",
    kind: opening?.kind ?? "internship",
    level: (LEVELS as readonly string[]).includes(level) ? (level as OpeningValues["level"]) : "",
    location: opening?.location ?? "",
    is_remote: opening?.is_remote ?? false,
    salary_text: opening?.salary_text ?? "",
    skills: (opening?.skills ?? []).join(", "),
    description: opening?.description ?? "",
    apply_url: opening?.apply_url ?? "",
    apply_email: opening?.apply_email ?? "",
    closes_on: opening ? dayInIndia(opening.closes_at) : "",
  };
}

export function bodyOf(values: OpeningValues): Omit<CreateOpening, "is_published"> {
  return {
    title: values.title,
    company: values.company,
    kind: values.kind,
    seniority: values.level ? [values.level] : [],
    location: values.location,
    is_remote: values.is_remote,
    salary_text: values.salary_text,
    skills: commaList(values.skills).map((skill) => skill.toLowerCase()),
    description: values.description,
    apply_url: values.apply_url || null,
    apply_email: values.apply_email || null,
    closes_at: closesAt(values.closes_on),
  };
}

/** What a failed sync said, in words an admin can act on. */
export function syncProblem(code: string | null): string | null {
  switch (code) {
    case null:
      return null;
    case "timeout":
    case "network_error":
    case "source_unavailable":
      return "The source did not answer. The listings already here stay as they are.";
    case "rate_limited":
      return "The source asked us to slow down. The next run will try again.";
    case "not_json":
    case "unexpected_shape":
      return "The source sent something that could not be read. Nothing was changed.";
    case "key_refused":
      return "The source refused the API key. Check HIMALAYAS_API_KEY on the API host.";
    default:
      return `The last run failed (${code.slice(0, 60)}).`;
  }
}
