import { expect, test, type Page } from "@playwright/test";

import { HAS_STACK, SKIP_REASON, STUDENT_STATE } from "./support/env";
import {
  PREFIX,
  indiaDateTimeLocal,
  loadRun,
  newRunId,
  openAdmin,
  openStudent,
  recordApi,
} from "./support/helpers";

/**
 * Flow 4: the admin makes a quiz by pasting three questions and opens it now;
 * the student takes it once and sees a score but no answer key while the quiz
 * is still open.
 */
test.describe.configure({ mode: "serial" });

test.describe("quiz", () => {
  test.skip(!HAS_STACK, SKIP_REASON);

  const id = newRunId();
  const quizTitle = `${PREFIX} quiz ${id}`;
  /** Words that appear only in the explanations: they must never reach the student. */
  const SECRET = `EXPLAINKEY${id}`;
  const QUESTIONS = [
    `Q: ${PREFIX} one: what is 2 + 2?`,
    "A) Three",
    "B) Four",
    "C) Five",
    "Answer: B",
    `Explanation: ${SECRET}-ONE two and two make four.`,
    "",
    `Q: ${PREFIX} two: which letter is a vowel?`,
    "A) The letter B",
    "B) The letter E",
    "Answer: B",
    `Explanation: ${SECRET}-TWO E is a vowel.`,
    "",
    `Q: ${PREFIX} three: what is the capital of India?`,
    "A) Mumbai",
    "B) New Delhi",
    "C) Kolkata",
    "Answer: B",
    `Explanation: ${SECRET}-THREE New Delhi is the capital.`,
  ].join("\n");

  let quizAdminUrl = "";
  let quizId = "";

  function secondsLeft(label: string | null): number {
    const match = /Time left: (\d+):(\d\d)/.exec(label ?? "");
    if (!match) throw new Error(`No timer in "${label ?? ""}"`);
    return Number(match[1]) * 60 + Number(match[2]);
  }

  async function timerSeconds(page: Page): Promise<number> {
    const timer = page.getByRole("timer");
    await expect(timer).toBeVisible();
    return secondsLeft(await timer.getAttribute("aria-label"));
  }

  test("the admin pastes three questions, opens the quiz now for the course, and publishes it", async ({
    browser,
  }) => {
    const run = loadRun();
    const admin = await openAdmin(browser);
    const page = admin.page;
    try {
      await page.goto("/admin/quizzes");
      await page.getByRole("button", { name: "New quiz" }).first().click();
      const dialog = page.getByRole("dialog", { name: "New quiz" });
      await dialog.getByLabel("Title").fill(quizTitle);
      await dialog.getByLabel("Course").selectOption({ label: run.course.title });
      await dialog.getByLabel("Opens").fill(indiaDateTimeLocal(new Date(Date.now() - 5 * 60_000)));
      await dialog
        .getByLabel("Closes")
        .fill(indiaDateTimeLocal(new Date(Date.now() + 3 * 3_600_000)));
      await dialog.getByLabel("Time allowed (minutes)").fill("10");
      await dialog.getByRole("button", { name: "Create quiz" }).click();
      await expect(page).toHaveURL(/\/admin\/quizzes\/[0-9a-f-]{36}/);
      quizAdminUrl = page.url().split("?")[0]!;
      quizId = quizAdminUrl.split("/").pop()!;
      await expect(page.getByText("Draft: students do not see this quiz.")).toBeVisible();

      await page.getByRole("link", { name: "Paste questions" }).click();
      await page.getByLabel("Questions as text").fill(QUESTIONS);
      await page.getByRole("button", { name: "Check", exact: true }).click();
      await expect(page.getByText("3 questions ready to save")).toBeVisible();
      const preview = page.getByRole("region", { name: "Preview: 3 questions read" });
      await expect(preview.getByText("B) Four (correct)")).toBeVisible();
      await page.getByRole("button", { name: /^Save all/ }).click();
      await expect(page.getByText("3 questions saved")).toBeVisible();
      await expect(page.getByRole("link", { name: "Questions 3" })).toBeVisible();

      await page.getByRole("button", { name: "Publish quiz" }).click();
      await expect(page.getByRole("button", { name: "Unpublish quiz" })).toBeVisible();
      await expect(page.getByText(/^Open for students now/)).toBeVisible();
    } finally {
      await admin.close();
    }
  });

  test("the student answers, a refresh keeps the answers and the timer, and after submitting sees the score but no answer key; a second attempt is refused", async ({
    browser,
  }) => {
    const run = loadRun();
    const session = await openStudent(browser, run.student, STUDENT_STATE);
    const page = session.page;
    const api = recordApi(page);
    try {
      await page.goto("/quizzes");
      const card = page.getByRole("listitem").filter({ hasText: quizTitle });
      await expect(card).toContainText("Live now");
      await card.getByRole("link", { name: `Start quiz: ${quizTitle}` }).click();
      await expect(page.getByRole("heading", { level: 2, name: "Before you start" })).toBeVisible();
      await page.getByRole("button", { name: "Start quiz" }).click();

      await test.step("answer two questions", async () => {
        await expect(page.getByRole("group", { name: "Question 1 of 3" })).toBeVisible();
        expect(await timerSeconds(page)).toBeGreaterThan(9 * 60);
        await page.getByRole("radio", { name: "Four", exact: true }).check();
        await page.getByRole("button", { name: "Next" }).click();
        await expect(page.getByRole("group", { name: "Question 2 of 3" })).toBeVisible();
        await page.getByRole("radio", { name: "The letter E", exact: true }).check();
        await expect(page.getByText("2 of 3 answered")).toBeVisible();
        await expect(page.getByText("All answers saved")).toBeVisible();
      });

      await test.step("refresh: the answers are still chosen and the clock did not start again", async () => {
        const before = await timerSeconds(page);
        await page.waitForTimeout(3_000);
        await page.reload();
        await expect(page.getByText("2 of 3 answered")).toBeVisible();
        const after = await timerSeconds(page);
        expect(after).toBeLessThan(before);
        expect(after).toBeGreaterThan(before - 90);
        await expect(page.getByRole("radio", { name: "Four", exact: true })).toBeChecked();
        await page.getByRole("button", { name: "Question 2, answered" }).click();
        await expect(page.getByRole("radio", { name: "The letter E", exact: true })).toBeChecked();
      });

      await test.step("answer the third question wrongly and submit", async () => {
        await page.getByRole("button", { name: "Question 3, not answered" }).click();
        await page.getByRole("radio", { name: "Mumbai", exact: true }).check();
        await expect(page.getByText("3 of 3 answered")).toBeVisible();
        await expect(page.getByText("All answers saved")).toBeVisible();
        await page
          .getByRole("navigation", { name: "All questions" })
          .getByRole("button", { name: "Submit quiz" })
          .click();
        const confirm = page.getByRole("dialog", { name: "Submit your quiz?" });
        await expect(confirm).toContainText("You have answered 3 of 3 questions.");
        await confirm.getByRole("button", { name: "Submit", exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`/quizzes/${quizId}/result$`));
      });

      await test.step("the result shows the score and the chosen answers, but not which were right", async () => {
        const main = page.locator("main");
        await expect(main.getByText("2 / 3", { exact: true })).toBeVisible();
        await expect(main.getByText("Correct answers come later")).toBeVisible();
        const answers = page.getByRole("region", { name: "Your answers" });
        await expect(
          answers.getByRole("listitem").filter({ hasText: "Mumbai" }).last(),
        ).toContainText("Your answer");
        const text = await main.innerText();
        expect(text).not.toContain(SECRET);
        expect(text).not.toMatch(
          /\(correct\)|Correct answer:|Explanation:|\bIncorrect\b|\bWrong\b/i,
        );
        // "New Delhi" is the right answer to question 3 and was not chosen: nothing marks it.
        await expect(answers.getByRole("listitem").filter({ hasText: /^New Delhi$/ })).toHaveText(
          "New Delhi",
        );
      });

      await test.step("nothing the browser was sent holds the answer key", async () => {
        await page.waitForLoadState("networkidle").catch(() => undefined);
        const quizCalls = api.filter((call) => call.path.startsWith("/api/v1/quizzes"));
        expect(quizCalls.some((call) => call.path.endsWith("/start"))).toBe(true);
        expect(quizCalls.some((call) => call.path.endsWith("/submit"))).toBe(true);
        const reviews = quizCalls.filter((call) => call.path.endsWith("/review"));
        expect(reviews.length).toBeGreaterThan(0);
        for (const call of api) {
          expect(call.body, `${call.method} ${call.path}`).not.toContain(SECRET);
          expect(call.body, `${call.method} ${call.path}`).not.toMatch(
            /"(correct_index|correct_option|answer_index)":\s*\d/,
          );
          expect(call.body, `${call.method} ${call.path}`).not.toMatch(
            /"is_correct":\s*(true|false)/,
          );
        }
        for (const call of reviews) {
          const review = JSON.parse(call.body) as {
            score: number;
            total: number;
            key_available: boolean;
            items: { is_correct: unknown; correct_index: unknown; explanation: unknown }[];
          };
          expect(review.score).toBe(2);
          expect(review.total).toBe(3);
          expect(review.key_available).toBe(false);
          expect(review.items).toHaveLength(3);
          for (const item of review.items) {
            expect(item.is_correct).toBeNull();
            expect(item.correct_index).toBeNull();
            expect(item.explanation).toBeNull();
          }
        }
      });

      await test.step("a second attempt is not possible", async () => {
        const before = api.length;
        await page.goto(`/quizzes/${quizId}`);
        await expect(page).toHaveURL(new RegExp(`/quizzes/${quizId}/result$`));
        await expect(page.getByRole("button", { name: "Start quiz" })).toHaveCount(0);
        await expect(page.getByRole("timer")).toHaveCount(0);
        await page.goto("/quizzes");
        const card = page.getByRole("listitem").filter({ hasText: quizTitle });
        await expect(card).toContainText("Submitted");
        await expect(card.getByRole("link", { name: `View result: ${quizTitle}` })).toBeVisible();
        await expect(card.getByRole("link", { name: /^Start quiz/ })).toHaveCount(0);
        await page.waitForLoadState("networkidle").catch(() => undefined);
        // Asking the API to start again gives back the finished attempt, never a new one.
        for (const call of api.slice(before).filter((c) => c.path.endsWith("/start"))) {
          const started = JSON.parse(call.body) as { is_new: boolean; submitted: boolean };
          expect(started.is_new).toBe(false);
          expect(started.submitted).toBe(true);
        }
      });
    } finally {
      await session.close();
    }
  });

  test("the admin sees the attempt in the results, then closes the quiz to students", async ({
    browser,
  }) => {
    const admin = await openAdmin(browser);
    const page = admin.page;
    try {
      await page.goto(quizAdminUrl);
      await expect(page.getByRole("region", { name: "Quiz summary" })).toContainText(
        "1 submitted of 1 started",
      );
      // Cleaning up: a quiz with an attempt is kept, so it is taken away from students instead.
      await page.getByRole("button", { name: "Unpublish quiz" }).click();
      const confirm = page
        .getByRole("dialog")
        .or(page.getByRole("alertdialog"))
        .getByRole("button", { name: /^Unpublish/ });
      if (await confirm.isVisible({ timeout: 3_000 }).catch(() => false)) await confirm.click();
      await expect(page.getByRole("button", { name: "Publish quiz" })).toBeVisible();
    } finally {
      await admin.close();
    }
  });
});
