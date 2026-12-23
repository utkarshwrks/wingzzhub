import path from "node:path";

/**
 * Settings for the end-to-end flows, all from the environment. Nothing here is
 * a secret: the admin's sign-in details are read from E2E_ADMIN_EMAIL and
 * E2E_ADMIN_PASSWORD and are never written to a file or a log.
 */
export const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "";
export const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? "";

/** False in CI and anywhere else without a stack to test against: every flow then skips. */
export const HAS_STACK = ADMIN_EMAIL !== "" && ADMIN_PASSWORD !== "";

export const SKIP_REASON =
  "Skipped: set E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD (and E2E_BASE_URL) to run the " +
  "end-to-end flows against a running stack. See docs/E2E_TESTS.md.";

/**
 * Set to 1 when the stack is a production build whose file storage is a local
 * plain-http stand-in. A production build allows only https storage: the page
 * policy blocks the upload and the gateway refuses to pass on the media
 * redirect. With this on, the upload runs with the page policy lifted and the
 * playback test is skipped. Leave it off for staging and production-like
 * stacks (https storage), and for a development server.
 */
export const LOCAL_HTTP_STORAGE = process.env.E2E_LOCAL_HTTP_STORAGE === "1";

/** Saved sessions and this run's test accounts. Git-ignored. */
export const AUTH_DIR = path.join(import.meta.dirname, "..", ".auth");
export const ADMIN_STATE = path.join(AUTH_DIR, "admin.json");
export const STUDENT_STATE = path.join(AUTH_DIR, "student.json");
export const RUN_FILE = path.join(AUTH_DIR, "run.json");

/** Test people get addresses at a domain we own that receives no mail. */
export const TEST_EMAIL_DOMAIN = "wingzhub.dev";
