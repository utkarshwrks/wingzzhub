import { expect, test } from "@playwright/test";

import { HAS_STACK, SKIP_REASON } from "./support/env";
import {
  GENERIC_SIGN_IN_ERROR,
  PREFIX,
  addStudent,
  blockStudent,
  choosePassword,
  loadRun,
  newPassword,
  newRunId,
  openAdmin,
  openSession,
  signIn,
  signOut,
  testEmail,
  testPhone,
  type TestStudent,
} from "./support/helpers";

/**
 * Flow 1: the admin adds a student, the student signs in with the temporary
 * password, must choose their own, and reaches a home page showing the course.
 */
test("an admin adds a student, who signs in and must choose their own password", async ({
  browser,
}) => {
  test.skip(!HAS_STACK, SKIP_REASON);
  const run = loadRun();
  const id = newRunId();
  const student: TestStudent = {
    name: `${PREFIX} Newcomer ${id}`,
    email: testEmail("newcomer", id),
    phone: testPhone(),
    password: newPassword(),
  };

  const admin = await openAdmin(browser);
  const temporary = await test.step("admin: Students, Add student", async () => {
    const shown = await addStudent(admin.page, student, run.course.title, "1500");
    expect(shown.length).toBeGreaterThanOrEqual(10);
    await expect(admin.page.getByText("shown only once")).toBeVisible();
    return shown;
  });

  await test.step("admin: the new student's record shows the course and the fee", async () => {
    await admin.page.getByRole("link", { name: "Open student" }).click();
    await expect(admin.page.getByRole("heading", { level: 1, name: student.name })).toBeVisible();
    await expect(admin.page.getByRole("group", { name: run.course.title })).toContainText(
      "Paid ₹0 of ₹1,500",
    );
    await expect(admin.page.getByText("Not signed in yet", { exact: true })).toBeVisible();
    // The temporary password was shown once and is nowhere on the record.
    // Compared here, not by the matcher, so a failure never prints the password.
    expect((await admin.page.locator("main").innerText()).includes(temporary)).toBe(false);
  });

  await test.step("admin: the temporary password cannot be seen again", async () => {
    await admin.page.goto("/admin/students/new");
    await expect(admin.page.getByLabel("Full name")).toHaveValue("");
    await expect(admin.page.locator("main code")).toHaveCount(0);
    expect((await admin.page.locator("body").innerText()).includes(temporary)).toBe(false);
  });
  await admin.close();

  // The student, on their own phone.
  const session = await openSession(browser, null);
  const page = session.page;
  try {
    await test.step("student: the temporary password forces a new password", async () => {
      expect(await signIn(page, student.email, temporary)).toBeNull();
      await expect(page).toHaveURL(/\/change-password$/);
      // Not possible: skipping the password change by going to a page directly.
      await page.goto("/courses");
      await expect(page).toHaveURL(/\/change-password$/);
      const refused = await page.request.get("/api/v1/courses");
      expect(refused.status()).toBe(403);
      expect(await refused.text()).toContain("password_change_required");
    });

    await test.step("student: chooses a password and lands on a home showing the course", async () => {
      await page.goto("/change-password");
      await choosePassword(page, student);
      await expect(page.getByRole("heading", { level: 1, name: /^Hi / })).toBeVisible();
      await expect(
        page
          .getByRole("region", { name: "Your courses" })
          .getByRole("link", { name: new RegExp(run.course.title) }),
      ).toBeVisible();
      // Not possible: a student opening the admin's pages.
      await page.goto("/admin/students");
      await expect(page.getByRole("link", { name: "Go home" })).toBeVisible();
      await expect(page.getByRole("heading", { level: 1, name: "Students" })).toHaveCount(0);
      const students = await page.request.get("/api/v1/admin/students");
      expect(students.status()).toBe(403);
    });

    await test.step("student: the temporary password no longer works", async () => {
      await page.goto("/");
      await signOut(page);
      expect(await signIn(page, student.email, temporary)).toBe(GENERIC_SIGN_IN_ERROR);
      await expect(page).toHaveURL(/\/login/);
    });
  } finally {
    await session.context.close();
    const cleanup = await openAdmin(browser);
    const blocked = await blockStudent(cleanup.page, student.email);
    // Cleaning up is not what this flow is about: a miss is noted, not failed.
    if (!blocked)
      test
        .info()
        .annotations.push({ type: "left behind", description: "a student was not blocked" });
    await cleanup.close();
  }
});
