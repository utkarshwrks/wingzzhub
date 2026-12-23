import { expect, test, type Page } from "@playwright/test";

import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  HAS_STACK,
  SKIP_REASON,
  STUDENT_STATE,
  TEST_EMAIL_DOMAIN,
} from "./support/env";
import {
  GENERIC_SIGN_IN_ERROR,
  loadRun,
  newPassword,
  openSession,
  signIn,
  signOut,
} from "./support/helpers";

/** Flow 2: signing in and out, for a student and for the admin. */
test.describe("sign-in", () => {
  test.skip(!HAS_STACK, SKIP_REASON);

  /** The saved student session may be signed in; these tests start signed out. */
  async function startSignedOut(page: Page): Promise<void> {
    // The login page sends a signed-in browser on to its home; a signed-out
    // one stays. ("/" no longer tells them apart: signed out, it is the public
    // landing page.)
    await page.goto("/login");
    if (!new URL(page.url()).pathname.startsWith("/login")) await signOut(page);
    await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  }

  test("a wrong password and an unknown email get the same answer; the right password opens the student home; after signing out, Back shows only the login page", async ({
    browser,
  }) => {
    const { student } = loadRun();
    const session = await openSession(browser, STUDENT_STATE);
    const page = session.page;
    try {
      await startSignedOut(page);

      await test.step("wrong password: one generic message, still signed out", async () => {
        expect(await signIn(page, student.email, newPassword())).toBe(GENERIC_SIGN_IN_ERROR);
        await expect(page).toHaveURL(/\/login/);
        // The email is kept for another try; the password is not.
        await expect(page.getByLabel("Email")).toHaveValue(student.email);
        await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
        await page.goto("/courses");
        await expect(page).toHaveURL(/\/login\?next=%2Fcourses$/);
      });

      await test.step("unknown email: the same message, so the form does not say who has an account", async () => {
        const nobody = `e2e-flow.nobody.${Date.now().toString(36)}@${TEST_EMAIL_DOMAIN}`;
        expect(await signIn(page, nobody, newPassword())).toBe(GENERIC_SIGN_IN_ERROR);
      });

      await test.step("right password: the student home", async () => {
        await page.goto("/login");
        expect(await signIn(page, student.email, student.password)).toBeNull();
        expect(new URL(page.url()).pathname).toBe("/");
        await expect(page.getByRole("heading", { level: 1, name: /^Hi / })).toBeVisible();
        await expect(page.getByRole("navigation", { name: /^Sections/ })).toBeVisible();
        await expect(page.getByRole("navigation", { name: /^Admin sections/ })).toHaveCount(0);
      });

      await test.step("sign out, then Back: only the login page", async () => {
        await page.goto("/courses");
        await expect(page.getByRole("heading", { level: 1, name: "Courses" })).toBeVisible();
        await signOut(page);
        await page.goBack();
        await expect(page).toHaveURL(/\/login/);
        await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
        await expect(page.getByRole("heading", { level: 1, name: "Courses" })).toHaveCount(0);
        // The session really ended: the API refuses the old cookies too.
        expect((await page.request.get("/api/v1/me")).status()).toBe(401);
      });
    } finally {
      await session.close();
    }
  });

  test("a protected page opened while signed out sends the visitor to login and back to that page after signing in", async ({
    browser,
  }) => {
    const { student } = loadRun();
    const session = await openSession(browser, STUDENT_STATE);
    const page = session.page;
    try {
      await startSignedOut(page);
      await page.goto("/quizzes");
      await expect(page).toHaveURL(/\/login\?next=%2Fquizzes$/);
      expect(await signIn(page, student.email, student.password)).toBeNull();
      await expect(page).toHaveURL(/\/quizzes$/);
      await expect(page.getByRole("heading", { level: 1, name: "Quizzes" })).toBeVisible();
    } finally {
      // Left signed in: the later flows use this session.
      await session.close();
    }
  });

  test("the admin lands on the admin home, and a return address on another site is ignored", async ({
    browser,
  }) => {
    // A new browser: the admin signing in on another device.
    const session = await openSession(browser, null);
    const page = session.page;
    try {
      await page.goto("/login?next=https%3A%2F%2Fexample.org%2Fadmin");
      expect(await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD)).toBeNull();
      expect(new URL(page.url()).host).toBe(new URL(test.info().project.use.baseURL!).host);
      expect(new URL(page.url()).pathname).toBe("/admin");
      await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
      await expect(page.getByRole("navigation", { name: /^Admin sections/ })).toBeVisible();

      await signOut(page);
      await page.goBack();
      await expect(page).toHaveURL(/\/login/);
      await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toHaveCount(0);
    } finally {
      await session.context.close();
    }
  });
});
