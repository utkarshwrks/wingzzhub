import path from "node:path";

import { expect, test, type Request } from "@playwright/test";

import { AUTH_DIR, HAS_STACK, LOCAL_HTTP_STORAGE, SKIP_REASON, STUDENT_STATE } from "./support/env";
import {
  PREFIX,
  addStudent,
  blockStudent,
  firstSignIn,
  loadRun,
  newPassword,
  newRunId,
  openAdmin,
  openSession,
  openStudent,
  testEmail,
  testPhone,
  type TestStudent,
} from "./support/helpers";
import { makePdf, makeWebmVideo } from "./support/media";

/**
 * Flow 3: the admin builds a lesson with a video and a PDF; the enrolled
 * student plays it; nobody else can open the lesson or its files.
 */
test.describe.configure({ mode: "serial" });

test.describe("lesson playback", () => {
  test.skip(!HAS_STACK, SKIP_REASON);

  const id = newRunId();
  const moduleTitle = `${PREFIX} module ${id}`;
  const lessonTitle = `${PREFIX} lesson ${id}`;
  const videoTitle = `e2e-flow-video-${id}`;
  const pdfTitle = `e2e-flow-notes-${id}`;

  /** Filled in as the tests run, in order. */
  let lessonPath = "";
  let lessonId = "";
  let mediaLink = "";
  let linkRequest: { url: string; headers: Record<string, string> } | null = null;

  test("the admin makes a module and a lesson, uploads a video and a PDF, and publishes", async ({
    browser,
  }) => {
    const run = loadRun();
    const video = await makeWebmVideo(browser);
    const pdf = makePdf(`${PREFIX} notes`);
    // See LOCAL_HTTP_STORAGE: only a local plain-http storage stand-in needs the page policy lifted.
    const admin = await openAdmin(browser, { bypassCSP: LOCAL_HTTP_STORAGE });
    const page = admin.page;
    try {
      await page.goto(run.course.adminUrl);
      await page.getByRole("button", { name: "Add module" }).first().click();
      const moduleDialog = page.getByRole("dialog", { name: "New module" });
      await moduleDialog.getByLabel("Title").fill(moduleTitle);
      await moduleDialog.getByRole("button", { name: "Create module" }).click();
      const moduleRegion = page.getByRole("region", { name: moduleTitle });
      await expect(moduleRegion).toBeVisible();

      await moduleRegion.getByRole("button", { name: "Add lesson" }).click();
      const lessonDialog = page.getByRole("dialog", { name: "New lesson" });
      await lessonDialog.getByLabel("Title").fill(lessonTitle);
      await lessonDialog.getByRole("button", { name: "Create and open" }).click();
      await expect(page).toHaveURL(/\/admin\/content\/lessons\/[0-9a-f-]{36}$/);
      lessonId = page.url().split("/").pop()!;
      await expect(page.getByRole("heading", { level: 1, name: lessonTitle })).toBeVisible();
      await expect(page.getByText("This lesson has no files or links yet")).toBeVisible();

      await page
        .locator('input[type="file"]')
        .first()
        .setInputFiles([
          { name: `${videoTitle}.webm`, mimeType: "video/webm", buffer: video },
          { name: `${pdfTitle}.pdf`, mimeType: "application/pdf", buffer: pdf },
        ]);
      const uploads = page.getByRole("list", { name: "Uploads" });
      await expect(uploads.getByText("Added to the lesson")).toHaveCount(2, { timeout: 120_000 });
      await expect(page.getByRole("button", { name: `Preview ${videoTitle}` })).toBeVisible();

      await page.getByRole("button", { name: "Publish lesson" }).click();
      await expect(page.getByRole("button", { name: "Unpublish lesson" })).toBeVisible();
      // A published lesson in a draft module is still hidden, and the editor says so.
      await expect(page.getByText(/its module .* draft|module is a draft/i).first()).toBeVisible();

      await page.goto(run.course.adminUrl);
      await page.getByRole("button", { name: `Publish ${moduleTitle}` }).click();
      await expect(page.getByRole("button", { name: `Unpublish ${moduleTitle}` })).toBeVisible();
      await expect(
        page
          .getByRole("region", { name: moduleTitle })
          .getByRole("listitem")
          .filter({ hasText: lessonTitle }),
      ).toContainText("Visible to students");
    } finally {
      await admin.close();
    }
  });

  test("the enrolled student opens the lesson: a player with no download controls under a watermark with their name, and progress is saved", async ({
    browser,
  }) => {
    const run = loadRun();
    const session = await openStudent(browser, run.student, STUDENT_STATE);
    const page = session.page;
    try {
      await page
        .getByRole("navigation", { name: /^Sections/ })
        .getByRole("link", { name: "Courses" })
        .click();
      await page.getByRole("link", { name: new RegExp(run.course.title) }).click();
      await expect(page.getByRole("heading", { level: 1, name: run.course.title })).toBeVisible();
      await page
        .getByRole("region", { name: moduleTitle })
        .getByRole("link", { name: new RegExp(lessonTitle) })
        .click();
      await expect(page).toHaveURL(new RegExp(`/lessons/${lessonId}$`));
      lessonPath = new URL(page.url()).pathname;
      await expect(page.getByRole("heading", { level: 1, name: lessonTitle })).toBeVisible();

      await test.step("the watermark carries the student's name and phone", async () => {
        const watermark = page.locator("[data-watermark]");
        await expect(watermark).toBeVisible();
        const image = await watermark.evaluate((el) => getComputedStyle(el).backgroundImage);
        const drawn = decodeURIComponent(image);
        expect(drawn).toContain(run.student.name);
        expect(drawn).toContain(run.student.phone);
      });

      const player = page.getByRole("group", { name: `Video player: ${videoTitle}` });
      await test.step("the player offers no way to download the file", async () => {
        await expect(player).toBeVisible();
        const video = player.locator("video");
        await expect(video).toHaveCount(1);
        // The browser's own controls (with their download and picture-in-picture
        // entries) are off; the app draws its own.
        expect(await video.evaluate((el: HTMLVideoElement) => el.controls)).toBe(false);
        await expect(video).toHaveAttribute("controlslist", /nodownload/);
        await expect(video).toHaveAttribute("disablepictureinpicture", "");
        await expect(video).toHaveAttribute("disableremoteplayback", "");
        // The right-click menu ("Save video as") is refused.
        const menuAllowed = await player.evaluate((el) =>
          el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
        );
        expect(menuAllowed).toBe(false);
        // No link on the page leads to a file, and nothing is marked for download.
        await expect(page.locator("main a[download]")).toHaveCount(0);
        await expect(page.locator('main a[href*="/api/v1/media"]')).toHaveCount(0);
        await expect(page.getByRole("link", { name: /download/i })).toHaveCount(0);
        await expect(page.getByRole("button", { name: /download/i })).toHaveCount(0);
      });

      await test.step("pressing Play asks for a short-lived link on our own site", async () => {
        const asked = page.waitForRequest(
          (request: Request) =>
            request.method() === "POST" &&
            /\/api\/v1\/lesson-assets\/[^/]+\/link$/.test(request.url()),
        );
        await player.getByRole("button", { name: /^(Play video|Resume from)/ }).click();
        const request = await asked;
        const response = await request.response();
        expect(response?.status()).toBe(200);
        const link = (await response!.json()) as { url: string };
        expect(link.url).toMatch(/^\/api\/v1\/media\?token=[A-Za-z0-9._~%=-]+$/);
        mediaLink = link.url;
        const headers = await request.allHeaders();
        for (const name of Object.keys(headers)) {
          if (name.startsWith(":") || ["cookie", "content-length", "host"].includes(name)) {
            delete headers[name];
          }
        }
        linkRequest = { url: request.url(), headers };
      });

      await test.step("marking the lesson complete is saved", async () => {
        await page.getByRole("button", { name: "Mark as complete" }).click();
        await expect(page.getByText("Completed", { exact: true })).toBeVisible();
        // The page refreshes itself after saving. Let that finish before reloading, as a person
        // would: a reload in the same instant loads the lesson twice at once, and the second
        // load has been seen to take over ten seconds here (see docs/E2E_TESTS.md).
        await page.waitForLoadState("networkidle").catch(() => undefined);
        await page.reload();
        await expect(page.getByText("Completed", { exact: true })).toBeVisible();
        await page.getByRole("link", { name: run.course.title }).click();
        await expect(page.getByText(/1 of 1 lesson done · 100%/)).toBeVisible();
      });
    } finally {
      await session.close();
    }
  });

  test("the video plays, and the place reached is saved and offered again", async ({ browser }) => {
    test.skip(
      LOCAL_HTTP_STORAGE,
      "This stack is a production build with plain-http local storage: the gateway only passes " +
        "on media redirects to https storage, so nothing can play here. Run against https storage " +
        "(staging) or a development server to cover playback.",
    );
    const run = loadRun();
    const session = await openStudent(browser, run.student, STUDENT_STATE);
    const page = session.page;
    try {
      await page.goto(lessonPath);
      const player = page.getByRole("group", { name: `Video player: ${videoTitle}` });
      const video = player.locator("video");
      const saved = page.waitForResponse(
        (response) =>
          response.request().method() === "PUT" &&
          /\/api\/v1\/lesson-assets\/[^/]+\/position$/.test(response.url()),
        { timeout: 120_000 },
      );
      await player.getByRole("button", { name: /^(Play video|Resume from)/ }).click();
      await expect(player.getByRole("button", { name: "Pause" })).toBeVisible({ timeout: 60_000 });
      await expect
        .poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime), { timeout: 60_000 })
        .toBeGreaterThan(2);
      expect(await video.evaluate((el: HTMLVideoElement) => el.error)).toBeNull();
      expect(await video.evaluate((el: HTMLVideoElement) => el.videoWidth)).toBeGreaterThan(0);
      // The file comes through our own media address, never straight from a storage link in the page.
      expect(await video.evaluate((el: HTMLVideoElement) => new URL(el.currentSrc).pathname)).toBe(
        "/api/v1/media",
      );
      await player.getByRole("button", { name: "Pause" }).click();
      expect((await saved).ok()).toBe(true);

      await page.reload();
      await expect(
        page
          .getByRole("group", { name: `Video player: ${videoTitle}` })
          .getByRole("button", { name: /^Resume from 0:0[1-9]/ }),
      ).toBeVisible();
    } finally {
      await session.close();
    }
  });

  test("a student of another course and a signed-out visitor cannot open the lesson or its files", async ({
    browser,
  }) => {
    const run = loadRun();
    expect(lessonPath, "the enrolled student's test must have run").not.toBe("");
    const outsider: TestStudent = {
      name: `${PREFIX} Outsider ${id}`,
      email: testEmail("outsider", id),
      phone: testPhone(),
      password: newPassword(),
    };
    const admin = await openAdmin(browser);
    const temporary = await addStudent(admin.page, outsider, run.otherCourse.title, "500");
    await admin.close();

    const otherState = path.join(AUTH_DIR, `outsider-${id}.json`);
    const other = await openSession(browser, otherState);
    try {
      const page = other.page;
      await firstSignIn(page, outsider, temporary);

      await test.step("another course's student: the course is listed but closed", async () => {
        await page.goto("/courses");
        const row = page.getByRole("listitem").filter({ hasText: run.course.title });
        await expect(row).toContainText("Ask the academy to enrol");
        await expect(row.getByRole("link")).toHaveCount(0);
      });

      await test.step("another course's student: the lesson address shows no lesson", async () => {
        await page.goto(lessonPath);
        await expect(page.getByRole("heading", { level: 1, name: lessonTitle })).toHaveCount(0);
        await expect(page.locator("video")).toHaveCount(0);
        await expect(page.locator("main")).not.toContainText(videoTitle);
        const lesson = await page.request.get(`/api/v1/lessons/${lessonId}`);
        expect([403, 404]).toContain(lesson.status());
        expect(await lesson.text()).not.toContain(videoTitle);
      });

      await test.step("another course's student: no link is issued, and the enrolled student's link is refused", async () => {
        const asked = await page.request.post(linkRequest!.url, { headers: linkRequest!.headers });
        expect([403, 404]).toContain(asked.status());
        const borrowed = await page.request.get(mediaLink, { maxRedirects: 0 });
        expect([401, 403, 404]).toContain(borrowed.status());
        expect(borrowed.headers()["location"]).toBeUndefined();
      });
    } finally {
      await other.close();
    }

    await test.step("signed out: the lesson goes to login, the API and the file link answer 401", async () => {
      const visitor = await browser.newContext();
      try {
        const page = await visitor.newPage();
        await page.goto(lessonPath);
        await expect(page).toHaveURL(/\/login\?next=/);
        await expect(page.getByRole("heading", { level: 1, name: lessonTitle })).toHaveCount(0);
        expect((await visitor.request.get(`/api/v1/lessons/${lessonId}`)).status()).toBe(401);
        const file = await visitor.request.get(mediaLink, { maxRedirects: 0 });
        expect(file.status()).toBe(401);
        expect(file.headers()["location"]).toBeUndefined();
        const asked = await visitor.request.post(linkRequest!.url, {
          headers: linkRequest!.headers,
        });
        expect(asked.status()).toBe(401);
      } finally {
        await visitor.close();
      }
    });

    const cleanup = await openAdmin(browser);
    const blocked = await blockStudent(cleanup.page, outsider.email);
    // Cleaning up is not what this flow is about: a miss is noted, not failed.
    if (!blocked)
      test
        .info()
        .annotations.push({ type: "left behind", description: "a student was not blocked" });
    await cleanup.close();
  });
});
