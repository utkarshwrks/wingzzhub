import { z } from "zod";

export const LINKEDIN_MESSAGE =
  "Enter your LinkedIn profile link, starting with https://www.linkedin.com/";

/**
 * True only for an https link on linkedin.com (or a subdomain) with a path.
 *
 * Used both where a student types the link and where staff are shown it as
 * something to click, so it is deliberately strict: no user name or password
 * part ("https://www.linkedin.com@evil.example/"), no port, no backslashes, no
 * spaces or control characters. The host is read twice, from the text itself
 * and from the URL parser, and both must agree. The API checks again and has
 * the final word.
 */
export function isLinkedInUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 500) return false;
  // Spaces, backslashes and control characters never belong in the link.
  if (/[\s\\\u0000-\u001f\u007f-\u009f]/.test(value)) return false;
  // "https://" then a plain host name, then the path. No "@", no ":port".
  const match = /^https:\/\/([A-Za-z0-9.-]+)(\/[^\s]*)$/i.exec(value);
  if (!match) return false;
  const typedHost = match[1]!.toLowerCase();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  return (
    url.protocol === "https:" &&
    host === typedHost &&
    (host === "linkedin.com" || host.endsWith(".linkedin.com")) &&
    !host.startsWith(".") &&
    !host.includes("..") &&
    url.username === "" &&
    url.password === "" &&
    url.port === "" &&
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
