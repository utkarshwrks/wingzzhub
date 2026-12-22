import { z } from "zod";

export const LINKEDIN_MESSAGE =
  "Enter your LinkedIn profile link, starting with https://www.linkedin.com/";

/**
 * True for an https link on linkedin.com (or a subdomain) with a path. This
 * mirrors the API's rule so mistakes are caught while typing; the API checks
 * again and has the final word.
 */
export function isLinkedInUrl(value: string): boolean {
  // No spaces or control characters, and a real "https://" (the URL parser
  // alone would accept "https:linkedin.com").
  if (/[\s\u0000-\u001f]/.test(value) || !/^https:\/\//i.test(value)) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  return (
    url.protocol === "https:" &&
    (host === "linkedin.com" || host.endsWith(".linkedin.com")) &&
    url.username === "" &&
    url.password === "" &&
    url.port === "" &&
    !/^https:\/\/[^/]*:\d*(\/|$)/i.test(value) &&
    url.pathname.length >= 2
  );
}

export const linkedInSchema = z.object({
  url: z
    .string()
    .trim()
    .min(1, "Paste your LinkedIn profile link.")
    .max(500, "That link is too long.")
    .refine(isLinkedInUrl, LINKEDIN_MESSAGE),
});

export type LinkedInValues = z.infer<typeof linkedInSchema>;
