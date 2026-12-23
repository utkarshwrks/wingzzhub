import { ApiError } from "@/lib/api/errors";

/** Where the browser goes when this account was opened on another device. */
export const DEVICE_EXPIRED_PATH = "/auth/expired?reason=device";

/** The API refused because this device is no longer the account's current one. */
export function isDeviceError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403 && error.code === "device_not_current";
}

/**
 * The API refused because the caller is not enrolled, or the feature is not
 * open to them. That is a normal state with its own message ("ask the
 * academy"), not a fault.
 */
export function isLockedError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 403 &&
    (error.code === "not_enrolled" || error.code === "feature_not_available")
  );
}

/** For a section that is open to some courses, said to a student of another course. */
export const NOT_IN_COURSE = "This is not part of your course. Contact WINGZ Academy to add it.";
export const ENROL_FIRST = "Contact WINGZ Academy to enrol.";

/**
 * Why a section is closed to this person, in words that are true for them.
 * The feature list says how a section is opened (`mode`) but not for which
 * courses, so the wording names no course.
 *
 * - opened per course ("courses"), and the person has a course: it is not part
 *   of their course. Telling them to "enrol" would be wrong: they are enrolled.
 * - anything else: it opens when the academy enrols them.
 */
export function lockedCopy(
  feature: { title: string; mode: string } | undefined,
  enrolled: boolean | undefined,
  enrolTitle?: string,
): { title: string; description: string; notInCourse: boolean } {
  const title = feature?.title ?? "This section";
  if (feature?.mode === "courses" && enrolled !== false) {
    return {
      title: `${title} is not part of your course`,
      description: NOT_IN_COURSE,
      notInCourse: true,
    };
  }
  return {
    title: enrolTitle ?? `${title} is for enrolled students`,
    description: ENROL_FIRST,
    notInCourse: false,
  };
}

/** A failure that may go away on its own: offline, timeout, server trouble, rate limit. */
export function isTransientError(error: unknown): boolean {
  return !(error instanceof ApiError) || error.retryable || error.status === 408;
}

/**
 * Signs this device out when the API says the account moved to another one.
 * A full page load on purpose: the sign-out route clears the session cookies.
 * Returns true when it did, so callers can stop what they were doing.
 */
export function leaveIfDeviceError(error: unknown): boolean {
  if (!isDeviceError(error)) return false;
  window.location.replace(new URL(DEVICE_EXPIRED_PATH, window.location.origin));
  return true;
}

/** Characters that make an address read differently from where it goes. */
function hasUnsafeUrlCharacters(value: string): boolean {
  if (value.includes("\\")) return true;
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code <= 32 || code === 127) return true;
  }
  return false;
}

/** The part between "https://" and the first "/", "?" or "#". */
function authorityOf(value: string): string {
  return value.slice("https://".length).split(/[/?#]/, 1)[0] ?? "";
}

/**
 * Only https addresses are ever rendered as links, and only ones whose shown
 * host is the host opened: no `user@` part (`https://meet.google.com@evil.example`),
 * no backslash (browsers read it as "/"), no space or control character.
 */
export function httpsUrl(value: string | null | undefined): string | null {
  if (!value || !/^https:\/\//i.test(value)) return null;
  if (hasUnsafeUrlCharacters(value) || authorityOf(value).includes("@")) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

const PLAIN_HTTPS_LINK =
  /^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::[0-9]{1,5})?(?:[/?#][\x21-\x7e]*)?$/i;
const PLAIN_LINK_FORBIDDEN = /["<>\\]/;
export const PLAIN_LINK_MAX = 500;

/**
 * The API's rule for a meeting link, word for word: https, a plain dotted
 * ASCII host (a name in another script must be in its `xn--` form), no
 * `user@`, no backslash, quote or angle bracket, nothing but printable ASCII
 * after the host, 500 characters at most. The API and the database apply it
 * and have the last word; this keeps a link they would refuse off the screen.
 */
export function isPlainHttpsLink(value: string): boolean {
  return (
    value.length <= PLAIN_LINK_MAX &&
    !PLAIN_LINK_FORBIDDEN.test(value) &&
    PLAIN_HTTPS_LINK.test(value)
  );
}

/**
 * A meeting link that may be shown as a "Join" link, with the host it really
 * opens so the student can see where the button goes. Null for anything else.
 */
export function meetingLink(
  value: string | null | undefined,
): { href: string; host: string } | null {
  if (!value || !isPlainHttpsLink(value)) return null;
  const href = httpsUrl(value);
  if (!href) return null;
  return { href, host: new URL(href).hostname };
}

/** UUID path segments are checked before they reach the API, so a mistyped link is "not found". */
export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
