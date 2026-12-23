import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end flows: sign-in, lesson playback, quiz, booking and adding a
 * student. Unlike the smoke test (playwright.config.ts) these need a complete
 * stack that is ALREADY RUNNING: the web app, the API, Supabase Auth and file
 * storage. Nothing is started here. See docs/E2E_TESTS.md.
 *
 * The files are named *.flow.ts and *.setup.ts so the smoke test's config,
 * which shares the tests/e2e folder, does not pick them up.
 *
 * Nothing is recorded (no trace, video or screenshot): the pages show
 * temporary passwords.
 */
const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3000";

export default defineConfig({
  testDir: "tests/e2e/flows",
  outputDir: "test-results/flows",
  // One at a time: a student may use one device at a time, and the flows share
  // the admin's session.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  timeout: 10 * 60_000,
  expect: { timeout: 30_000 },
  reporter: "list",
  use: {
    ...devices["Pixel 7"],
    baseURL,
    timezoneId: "Asia/Kolkata",
    locale: "en-IN",
    actionTimeout: 30_000,
    navigationTimeout: 60_000,
    trace: "off",
    video: "off",
    screenshot: "off",
  },
  projects: [
    { name: "setup", testMatch: /run\.setup\.ts$/, teardown: "cleanup" },
    { name: "cleanup", testMatch: /run\.teardown\.ts$/ },
    { name: "android-phone", testMatch: /.*\.flow\.ts$/, dependencies: ["setup"] },
  ],
});
