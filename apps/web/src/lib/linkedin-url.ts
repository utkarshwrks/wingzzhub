import { z } from "zod";

export const LINKEDIN_MESSAGE =
  "Enter your LinkedIn profile link, like https://www.linkedin.com/in/your-name";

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

// "/in/<handle>" with an optional final slash. A handle is letters, digits,
// hyphens and underscores; other alphabets arrive percent-encoded.
const PROFILE_PATH = /^\/in\/((?:[A-Za-z0-9_-]|%[0-9A-Fa-f]{2}){1,200})\/?$/;

/**
 * True only for a link to a person's profile: `/in/<handle>` on a LinkedIn
 * host. Company, school, post and feed links are LinkedIn links but not
 * something a trainer can review, so the form refuses them. The API applies
 * the same rule (`linkedin_url` in `app/modules/reviews.py`).
 */
export function isLinkedInProfileUrl(value: unknown): value is string {
  if (!isLinkedInUrl(value)) return false;
  // The path as typed, not as the URL parser tidies it: "/in/../company/x"
  // must be refused, not read as a company link.
  const typedPath = /^https:\/\/[^/]+(\/[^?#]*)/i.exec(value)?.[1] ?? "";
  const handle = PROFILE_PATH.exec(typedPath)?.[1];
  // "%2e%2e" is ".." to a browser, which would open the level above.
  return Boolean(handle) && !/^(?:%2e)+$/i.test(handle!);
}

export const linkedInSchema = z.object({
  url: z
    .string()
    .trim()
    .min(1, "Paste your LinkedIn profile link.")
    .max(500, "That link is too long.")
    .refine(isLinkedInProfileUrl, LINKEDIN_MESSAGE),
});

export type LinkedInValues = z.infer<typeof linkedInSchema>;
