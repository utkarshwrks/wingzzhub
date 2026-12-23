import fs from "node:fs";

import { expect, test } from "@playwright/test";

import { HAS_STACK, RUN_FILE, SKIP_REASON } from "./support/env";
import { blockStudent, loadRun, openAdmin, unpublishCourse } from "./support/helpers";

/**
 * Runs once after the flows. The app cannot delete a student or a course that
 * has enrolments, so what this run made is put out of use instead: its two
 * courses are unpublished and its student is blocked.
 */
test("this run's courses are unpublished and its student is blocked", async ({ browser }) => {
  test.skip(!HAS_STACK, SKIP_REASON);
  test.skip(!fs.existsSync(RUN_FILE), "The setup did not finish, so there is nothing to put away.");
  const run = loadRun();
  const admin = await openAdmin(browser);
  try {
    const course = await unpublishCourse(admin.page, run.course.adminUrl);
    const other = await unpublishCourse(admin.page, run.otherCourse.adminUrl);
    const student = await blockStudent(admin.page, run.student.email);
    expect.soft(course, "the run's course was unpublished").toBe(true);
    expect.soft(other, "the run's other course was unpublished").toBe(true);
    expect.soft(student, "the run's student was blocked").toBe(true);
  } finally {
    await admin.close();
  }
});
