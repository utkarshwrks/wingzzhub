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

/** Only https addresses are ever rendered as links. */
export function httpsUrl(value: string | null | undefined): string | null {
  if (!value || !/^https:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname ? url.href : null;
  } catch {
    return null;
  }
}

/** UUID path segments are checked before they reach the API, so a mistyped link is "not found". */
export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
