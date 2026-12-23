import { randomBytes } from "node:crypto";
import fs from "node:fs";

import {
  expect,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type Page,
} from "@playwright/test";

import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  ADMIN_STATE,
  AUTH_DIR,
  RUN_FILE,
  TEST_EMAIL_DOMAIN,
} from "./env";

/** Everything the flows create is named with this, so it can be told apart and cleaned up. */
export const PREFIX = "E2E-flow";

export const GENERIC_SIGN_IN_ERROR = "Incorrect email or password.";

export interface TestStudent {
  name: string;
  email: string;
  phone: string;
  password: string;
}

/** What the setup project made for this run. */
export interface RunData {
  runId: string;
  course: { title: string; adminUrl: string };
  otherCourse: { title: string; adminUrl: string };
  student: TestStudent;
}

export function newRunId(): string {
  return `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
}

/** A password no person chose: random, long enough, never printed. */
export function newPassword(): string {
  return `Wz!${randomBytes(12).toString("base64url")}7a`;
}

export function testEmail(label: string, runId: string): string {
  return `e2e-flow.${label}.${runId}@${TEST_EMAIL_DOMAIN}`;
}

/** A phone number in the 90000xxxxx range, which is not given to real people here. */
export function testPhone(): string {
  return `90000${String(randomBytes(4).readUInt32BE(0) % 100_000).padStart(5, "0")}`;
}

export function saveRun(data: RunData): void {
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  fs.writeFileSync(RUN_FILE, JSON.stringify(data), { mode: 0o600 });
}

export function loadRun(): RunData {
  return JSON.parse(fs.readFileSync(RUN_FILE, "utf8")) as RunData;
}

export interface Session {
  context: BrowserContext;
  page: Page;
  /** Writes the cookies back (sessions are refreshed as they are used), then closes. */
  close(): Promise<void>;
}

/**
 * Opens a browser with a saved session, or a new one when the file does not
 * exist yet. The file also holds the device cookie, so one test person stays
 * on one device however many times they sign in.
 */
export async function openSession(
  browser: Browser,
  stateFile: string | null,
  options: BrowserContextOptions = {},
): Promise<Session> {
  const storageState = stateFile && fs.existsSync(stateFile) ? stateFile : undefined;
  const context = await browser.newContext({ ...options, storageState });
  const page = await context.newPage();
  return {
    context,
    page,
    close: async () => {
      if (stateFile) {
        fs.mkdirSync(AUTH_DIR, { recursive: true });
        await context.storageState({ path: stateFile });
      }
      await context.close();
    },
  };
}

const SIGN_IN_WINDOW_MS = 5 * 60_000;

/**
 * Fills in and sends the sign-in form on the page being shown, or on /login.
 * Returns once the app has answered: either the page moved on, or the form
 * shows an error (returned as text).
 *
 * The web server allows ten sign-in attempts per address in each five-minute
 * window. When a run meets that limit this waits for the next window and
 * tries again, once.
 */
export async function signIn(page: Page, email: string, password: string): Promise<string | null> {
  for (let attempt = 0; ; attempt += 1) {
    if (!new URL(page.url()).pathname.startsWith("/login")) await page.goto("/login");
    await page.waitForLoadState("networkidle").catch(() => undefined);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    // The form posts to the page's own address. Its answer is awaited so that a
    // message left on the form by an earlier attempt is never read as this one's.
    const answered = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.startsWith("/login"),
      { timeout: 90_000 },
    );
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    const answer = await answered;
    await answer.finished().catch(() => undefined);

    const error = page.locator("main").getByRole("alert").filter({ hasText: /\S/ });
    const accepted = answer.status() === 303 || "x-action-redirect" in answer.headers();
    if (accepted) {
      await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 90_000 });
      return null;
    }
    // Refused: the form is given back with its message.
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
    await page.waitForTimeout(300);
    await error.first().waitFor({ timeout: 30_000 });
    const message = (await error.first().innerText()).trim();
    if (attempt === 0 && /Too many attempts/i.test(message)) {
      const wait = SIGN_IN_WINDOW_MS - (Date.now() % SIGN_IN_WINDOW_MS) + 3_000;
      await page.waitForTimeout(wait);
      await page.goto("/login");
      continue;
    }
    return message;
  }
}

export async function signOut(page: Page): Promise<void> {
  await page.getByRole("button", { name: /^Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
}

function signInHeading(page: Page) {
  return page.getByRole("heading", { level: 1, name: "Sign in" });
}

/** The admin's saved session, signed in again if it has ended. */
export async function openAdmin(
  browser: Browser,
  options: BrowserContextOptions = {},
): Promise<Session> {
  const session = await openSession(browser, ADMIN_STATE, options);
  const page = session.page;
  await page.goto("/admin");
  // A session that has ended is noticed a moment after the page opens.
  const dashboard = page.getByRole("heading", { level: 1, name: "Dashboard" });
  await expect(dashboard.or(signInHeading(page))).toBeVisible();
  if (await signInHeading(page).isVisible()) {
    expect(await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD)).toBeNull();
  }
  await expect(session.page).toHaveURL(/\/admin/);
  return session;
}

/** A student's saved session, signed in again (on the same device) if it has ended. */
export async function openStudent(
  browser: Browser,
  student: TestStudent,
  stateFile: string,
  options: BrowserContextOptions = {},
): Promise<Session> {
  const session = await openSession(browser, stateFile, options);
  const page = session.page;
  // Signed in, the login page sends the browser on to home; signed out, it
  // stays. ("/" signed out is the public landing page.)
  await page.goto("/login");
  const home = page.getByRole("heading", { level: 1, name: /^Hi / });
  await expect(home.or(signInHeading(page))).toBeVisible();
  if (await signInHeading(page).isVisible()) {
    expect(await signIn(page, student.email, student.password)).toBeNull();
  }
  await expect(session.page.getByRole("heading", { level: 1, name: /^Hi / })).toBeVisible();
  return session;
}

/**
 * Admin: Students, Add student. Returns the temporary password the screen
 * shows once. The page is left on the "Student added" notice.
 */
export async function addStudent(
  admin: Page,
  student: Pick<TestStudent, "name" | "email" | "phone">,
  courseTitle: string,
  fee: string,
): Promise<string> {
  await admin.goto("/admin/students");
  await admin.getByRole("link", { name: "Add student" }).click();
  await expect(admin.getByRole("heading", { level: 1, name: "Add student" })).toBeVisible();
  await admin.waitForLoadState("networkidle").catch(() => undefined);
  await admin.getByLabel("Full name").fill(student.name);
  await admin.getByLabel("Email").fill(student.email);
  await admin.getByLabel(/^Phone/).fill(student.phone);
  await admin.getByRole("checkbox", { name: courseTitle, exact: true }).check();
  await admin.getByLabel("Fee (₹)").fill(fee);
  await admin.getByRole("button", { name: "Add student" }).click();
  await expect(admin.getByText("Student added")).toBeVisible({ timeout: 60_000 });
  const shown = admin.locator("main code");
  await expect(shown).toHaveCount(1);
  return (await shown.innerText()).trim();
}

/**
 * A new student's first sign-in: the temporary password is accepted once, the
 * student must choose their own, and then reaches the student home.
 */
export async function firstSignIn(
  page: Page,
  student: TestStudent,
  temporaryPassword: string,
): Promise<void> {
  expect(await signIn(page, student.email, temporaryPassword)).toBeNull();
  await choosePassword(page, student);
}

/** The forced password change a new student meets after signing in with the temporary password. */
export async function choosePassword(page: Page, student: TestStudent): Promise<void> {
  await expect(page).toHaveURL(/\/change-password$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Choose your own password" }),
  ).toBeVisible();
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.getByLabel("New password").fill(student.password);
  await page.getByLabel("Type it again").fill(student.password);
  await page.getByRole("button", { name: "Save password" }).click();
  await page.waitForURL((url) => url.pathname === "/", { timeout: 90_000 });
}

/**
 * Admin: finds a student by their (unique) email and opens their page. The
 * search text is typed into the box: the app keeps it out of the address bar.
 */
export async function openStudentRecord(admin: Page, email: string): Promise<void> {
  await admin.goto("/admin/students");
  await admin.waitForLoadState("networkidle").catch(() => undefined);
  await admin.getByRole("searchbox", { name: /^Search students/ }).fill(email);
  const rows = admin.getByRole("list", { name: "Students" }).getByRole("listitem");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(email);
  await rows.getByRole("link").first().click();
  await expect(admin).toHaveURL(/\/admin\/students\/[0-9a-f-]{36}$/);
}

/**
 * Cleaning up: the app has no way to delete a student, so the test accounts
 * are blocked instead. Never throws; returns whether the student is now blocked.
 */
export async function blockStudent(admin: Page, email: string): Promise<boolean> {
  try {
    await openStudentRecord(admin, email);
    await admin.getByRole("button", { name: "Block student" }).click({ timeout: 15_000 });
    const dialog = admin.getByRole("dialog").or(admin.getByRole("alertdialog"));
    await dialog.getByRole("button", { name: "Block student" }).click({ timeout: 15_000 });
    await admin.getByRole("button", { name: "Unblock" }).waitFor({ timeout: 30_000 });
    return true;
  } catch {
    return false;
  }
}

/** Admin: Content, New course, then publish it. Returns the course's admin address. */
export async function createPublishedCourse(admin: Page, title: string): Promise<string> {
  await admin.goto("/admin/content");
  await admin.getByRole("button", { name: "New course" }).first().click();
  const dialog = admin.getByRole("dialog", { name: "New course" });
  await dialog.getByLabel("Title").fill(title);
  await dialog.getByRole("button", { name: "Create course" }).click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });
  await admin.getByRole("link", { name: new RegExp(escapeRegExp(title)) }).click();
  await expect(admin.getByRole("heading", { level: 1, name: title })).toBeVisible();
  await admin.getByRole("button", { name: "Publish course" }).click();
  await expect(admin.getByRole("button", { name: "Unpublish course" })).toBeVisible();
  return admin.url();
}

/** Cleaning up: takes a course out of students' sight. Never throws; returns whether it worked. */
export async function unpublishCourse(admin: Page, adminUrl: string): Promise<boolean> {
  try {
    await admin.goto(adminUrl);
    await admin.getByRole("button", { name: "Unpublish course" }).click({ timeout: 15_000 });
    const confirm = admin
      .getByRole("dialog")
      .or(admin.getByRole("alertdialog"))
      .getByRole("button", { name: /^Unpublish/ });
    if (await confirm.isVisible({ timeout: 3_000 }).catch(() => false)) await confirm.click();
    await admin.getByRole("button", { name: "Publish course" }).waitFor({ timeout: 30_000 });
    return true;
  } catch {
    return false;
  }
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A wall-clock time in India as the value of a datetime-local field. */
export function indiaDateTimeLocal(instant: Date): string {
  return new Date(instant.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 16);
}

export interface ApiResponseRecord {
  method: string;
  path: string;
  status: number;
  body: string;
}

/** Records every answer the page gets from the app's API, to check what was sent to the browser. */
export function recordApi(page: Page): ApiResponseRecord[] {
  const records: ApiResponseRecord[] = [];
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (!url.pathname.startsWith("/api/v1/")) return;
    const record: ApiResponseRecord = {
      method: response.request().method(),
      path: url.pathname,
      status: response.status(),
      body: "",
    };
    records.push(record);
    response
      .text()
      .then((text) => {
        record.body = text;
      })
      .catch(() => undefined);
  });
  return records;
}
