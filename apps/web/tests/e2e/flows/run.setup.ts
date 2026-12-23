import fs from "node:fs";

import { expect, test } from "@playwright/test";

import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  ADMIN_STATE,
  AUTH_DIR,
  HAS_STACK,
  SKIP_REASON,
  STUDENT_STATE,
} from "./support/env";
import {
  PREFIX,
  addStudent,
  createPublishedCourse,
  firstSignIn,
  newPassword,
  newRunId,
  openSession,
  saveRun,
  signIn,
  testEmail,
  testPhone,
  type TestStudent,
} from "./support/helpers";

/**
 * Runs once before the flows. Signs the admin in, and makes what the flows
 * share: two published courses and one student enrolled in the first. Every
 * run makes its own, named with a new run id, so runs never meet each other's
 * data and a student never reaches the daily booking limit.
 */
test("the admin signs in and this run's courses and student are made", async ({ browser }) => {
  test.skip(!HAS_STACK, SKIP_REASON);

  fs.rmSync(AUTH_DIR, { recursive: true, force: true });
  const runId = newRunId();

  const admin = await openSession(browser, ADMIN_STATE);
  await admin.page.goto("/login");
  expect(await signIn(admin.page, ADMIN_EMAIL, ADMIN_PASSWORD)).toBeNull();
  await expect(admin.page).toHaveURL(/\/admin$/);

  const courseTitle = `${PREFIX} course ${runId}`;
  const otherTitle = `${PREFIX} other course ${runId}`;
  const courseUrl = await createPublishedCourse(admin.page, courseTitle);
  const otherUrl = await createPublishedCourse(admin.page, otherTitle);

  const student: TestStudent = {
    name: `${PREFIX} Student ${runId}`,
    email: testEmail("student", runId),
    phone: testPhone(),
    password: newPassword(),
  };
  const temporary = await addStudent(admin.page, student, courseTitle, "1000");
  await admin.close();

  const session = await openSession(browser, STUDENT_STATE);
  await firstSignIn(session.page, student, temporary);
  await session.close();

  saveRun({
    runId,
    course: { title: courseTitle, adminUrl: courseUrl },
    otherCourse: { title: otherTitle, adminUrl: otherUrl },
    student,
  });
});
