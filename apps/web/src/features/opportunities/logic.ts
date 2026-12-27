import { ApiError, NetworkError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";

import { httpsUrl } from "../home/access";

export type Opportunity = components["schemas"]["Opportunity"];
export type OpportunityPage = components["schemas"]["OpportunityPage"];
export type OpportunityDetail = components["schemas"]["OpportunityDetail"];
export type JobExplanation = components["schemas"]["JobExplanation"];
export type ProfileState = components["schemas"]["CareerProfileState"];
export type CareerProfile = components["schemas"]["CareerProfile"];
export type ProfileDraft = components["schemas"]["ProfileDraft"];
export type ResumeReading = components["schemas"]["ResumeReading"];
export type SaveProfile = components["schemas"]["SaveCareerProfile"];

export const TITLE = "Internships and jobs";
export const DESCRIPTION =
  "Current openings from official sources and from the academy, matched to your resume. Applying always happens on the employer's own page.";

export const KIND_LABEL: Record<Opportunity["kind"], string> = {
  internship: "Internship",
  full_time: "Full time",
  part_time: "Part time",
  contract: "Contract",
};

export const LEVELS = ["student", "fresher", "junior", "mid", "senior"] as const;
export const LEVEL_LABEL: Record<(typeof LEVELS)[number], string> = {
  student: "Student",
  fresher: "Fresher (graduated, no full-time job yet)",
  junior: "Up to 2 years of work",
  mid: "2 to 6 years of work",
  senior: "More than 6 years of work",
};
export const WANTS_LABEL: Record<CareerProfile["wants"], string> = {
  internships: "Internships",
  jobs: "Jobs",
  both: "Both",
};
export const RESUME_TEXT_MIN = 200;
export const RESUME_TEXT_MAX = 30_000;
export const RESUME_FILE_MAX = 5 * 1024 * 1024;
export const RESUME_FILE_TYPES = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
];

const DAY = 86_400_000;

/** "Posted today", "Posted 3 days ago". Whole days, never a clock time. */
export function postedAgo(value: string, now: Date = new Date()): string {
  const days = Math.max(0, Math.floor((now.getTime() - new Date(value).getTime()) / DAY));
  if (days === 0) return "Posted today";
  if (days === 1) return "Posted yesterday";
  return `Posted ${days} days ago`;
}

/** "Closes in 4 days" for a listing with a closing date, else null. */
export function closesIn(value: string | null, now: Date = new Date()): string | null {
  if (!value) return null;
  const days = Math.ceil((new Date(value).getTime() - now.getTime()) / DAY);
  if (days <= 0) return "Closes today";
  if (days === 1) return "Closes tomorrow";
  return days <= 30 ? `Closes in ${days} days` : null;
}

export type Strength = "high" | "medium" | "low";

/** The band the API worked out. Anything else is not a match and shows as "Recent". */
export function strengthOf(value: string | null): Strength | null {
  return value === "high" || value === "medium" || value === "low" ? value : null;
}

export const STRENGTH_LABEL: Record<Strength, string> = {
  high: "High match",
  medium: "Medium match",
  low: "Low match",
};
export const STRENGTH_TONE: Record<Strength, "success" | "info" | "neutral"> = {
  high: "success",
  medium: "info",
  low: "neutral",
};

/** Where the work is, in one line. */
export function placeOf(job: Pick<Opportunity, "location" | "is_remote" | "worldwide">): string {
  const where = job.location || (job.worldwide ? "Worldwide" : "");
  if (!job.is_remote) return where || "Location not stated";
  return where ? `Remote · ${where}` : "Remote";
}

/**
 * The source's own apply link, exactly as the source gave it. It is checked to
 * be a plain https address and then used unchanged: nothing is added, removed
 * or re-encoded.
 */
export function applyHref(job: Pick<Opportunity, "apply_url" | "apply_email">): string | null {
  if (job.apply_url) return httpsUrl(job.apply_url) ? job.apply_url : null;
  if (job.apply_email && /^[^\s@<>?&#%]+@[^\s@<>?&#%]+\.[a-z]{2,}$/i.test(job.apply_email)) {
    return `mailto:${job.apply_email}`;
  }
  return null;
}

/** "Python, SQL ,python" as a clean list: trimmed, lower-cased when asked, once each. */
export function listOf(text: string, lower = false): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(/[,\n]/)) {
    const item = part.trim().replace(/\s+/g, " ");
    const key = item.toLowerCase();
    if (!item || seen.has(key)) continue;
    seen.add(key);
    out.push(lower ? key : item);
  }
  return out;
}

type Seniority = NonNullable<SaveProfile["seniority"]>;
export const ENTRY_LEVELS: Seniority = ["intern", "entry", "junior"];
export const ALL_LEVELS: Seniority = [...ENTRY_LEVELS, "mid", "senior", "lead"];

export type ProfileForm = {
  skills: string;
  target_roles: string;
  past_roles: string;
  locations: string;
  degree: string;
  field: string;
  year: string;
  experience_level: CareerProfile["experience_level"];
  wants: CareerProfile["wants"];
  remote_ok: boolean;
  wider: boolean;
  use_for_matching: boolean;
};

type EducationRow = { degree?: unknown; field?: unknown; year?: unknown };

/** The form's starting values from a saved profile, a draft from the resume, or nothing. */
export function formFrom(from: CareerProfile | ProfileDraft | null): ProfileForm {
  const school = ((from?.education ?? [])[0] ?? {}) as EducationRow;
  const saved = from && "use_for_matching" in from ? from : null;
  return {
    skills: (from?.skills ?? []).join(", "),
    target_roles: (from?.target_roles ?? []).join(", "),
    past_roles: (from?.past_roles ?? []).join(", "),
    locations: (from?.locations ?? []).join(", "),
    degree: typeof school.degree === "string" ? school.degree : "",
    field: typeof school.field === "string" ? school.field : "",
    year: typeof school.year === "number" ? String(school.year) : "",
    experience_level: from?.experience_level ?? "student",
    wants: from?.wants ?? "both",
    remote_ok: from?.remote_ok ?? true,
    wider: (from?.seniority ?? []).some(
      (level) => !ENTRY_LEVELS.includes(level as Seniority[number]),
    ),
    // Never ticked for the student: using the resume is their choice each time it is new.
    use_for_matching: saved?.use_for_matching ?? false,
  };
}

/** What is wrong with the form, by field. Empty when it can be sent. The API checks again. */
export function profileProblems(form: ProfileForm): Partial<Record<keyof ProfileForm, string>> {
  const problems: Partial<Record<keyof ProfileForm, string>> = {};
  const list = (
    key: "skills" | "target_roles" | "past_roles" | "locations",
    max: number,
    length: number,
    one: string,
  ) => {
    const items = listOf(form[key]);
    if (items.length > max) problems[key] = `Keep it to ${max} ${one}s.`;
    else if (items.some((item) => item.length > length)) {
      problems[key] = `Keep each ${one} under ${length} characters.`;
    }
    return items;
  };
  list("skills", 40, 40, "skill");
  if (list("target_roles", 5, 80, "role").length === 0) {
    problems.target_roles = "Enter at least one role you are looking for.";
  }
  list("past_roles", 10, 80, "role");
  list("locations", 5, 60, "place");
  if (form.degree.trim().length > 80) problems.degree = "Keep the degree under 80 characters.";
  if (form.field.trim().length > 80) problems.field = "Keep the subject under 80 characters.";
  if (form.field.trim() && !form.degree.trim()) problems.degree = "Enter the degree.";
  if (form.year.trim()) {
    const year = Number(form.year);
    if (!Number.isInteger(year) || year < 1980 || year > 2040) {
      problems.year = "Enter a year such as 2027.";
    } else if (!form.degree.trim()) problems.degree = "Enter the degree.";
  }
  return problems;
}

export function bodyFrom(form: ProfileForm, source: SaveProfile["source"]): SaveProfile {
  const degree = form.degree.trim();
  return {
    source,
    skills: listOf(form.skills, true),
    target_roles: listOf(form.target_roles),
    past_roles: listOf(form.past_roles),
    locations: listOf(form.locations),
    education: degree
      ? [{ degree, field: form.field.trim(), year: form.year.trim() ? Number(form.year) : null }]
      : [],
    experience_level: form.experience_level,
    wants: form.wants,
    remote_ok: form.remote_ok,
    seniority: form.wider ? ALL_LEVELS : ENTRY_LEVELS,
    use_for_matching: form.use_for_matching,
  };
}

/** Why a resume file could not be read, in words that say what to do next. */
export function readingProblem(code: string | null): string {
  switch (code) {
    case "no_text":
      return "This file has no text we can read. It may be a scan or a picture. Paste the text of your resume, or fill in the form.";
    case "file_locked":
      return "This file is locked with a password. Paste the text of your resume, or fill in the form.";
    case "file_too_large":
      return "Only the first 10 pages can be read, and this file is too large. Paste the text, or fill in the form.";
    case "took_too_long":
      return "Reading this file took too long. Paste the text of your resume, or fill in the form.";
    default:
      return "This file could not be read. Paste the text of your resume, or fill in the form.";
  }
}

export function fileProblem(file: Pick<File, "size" | "type">): string | null {
  if (!RESUME_FILE_TYPES.includes(file.type)) return "Choose a PDF or a Word (.docx) file.";
  if (file.size > RESUME_FILE_MAX) return "Choose a file smaller than 5 MB.";
  if (file.size === 0) return "This file is empty.";
  return null;
}

export function opportunityProblem(error: unknown): string {
  if (error instanceof NetworkError) return "You seem to be offline. Check your connection.";
  if (error instanceof ApiError) {
    switch (error.code) {
      case "ai_not_configured":
        return "This is not switched on yet. You can fill in the form instead.";
      case "ai_busy":
      case "ai_in_progress":
        return "The AI is busy. Nothing was used. Try again later.";
      case "ai_daily_limit":
      case "ai_academy_limit":
      case "resume_readings_limit":
      case "career_profile_needed":
        return error.message;
      case "resume_file_unusable":
        return "That file cannot be used. Choose a PDF or Word file of your resume.";
      default:
    }
    if (error.kind === "not_found") return "This is no longer available.";
    if (error.kind === "forbidden") return "Internships and jobs are not open to you.";
    if (error.kind === "rate_limited") return "Slow down a little, then try again.";
    if (error.kind === "invalid") return "Check what you entered and try again.";
  }
  return "That did not go through. Check your connection and try again.";
}
