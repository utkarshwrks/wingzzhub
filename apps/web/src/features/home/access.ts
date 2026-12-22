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
