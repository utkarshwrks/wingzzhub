import fs from "node:fs";

import { expect, test, type Page } from "@playwright/test";

import { HAS_STACK, SKIP_REASON, STUDENT_STATE } from "./support/env";
import {
  PREFIX,
  loadRun,
  newRunId,
  openAdmin,
  openStudent,
  recordApi,
  testEmail,
} from "./support/helpers";

/**
 * Flow 5: the admin adds a trainer and sets up their meeting link and weekly
 * hours; the student books a slot, joins from the right link, downloads the
 * calendar file and cancels.
 */
test.describe.configure({ mode: "serial" });

test.describe("counselling booking", () => {
  test.skip(!HAS_STACK, SKIP_REASON);

  const id = newRunId();
  const trainerName = `${PREFIX} Trainer ${id}`;
  const meetingHost = "meet.example.com";
  const meetingUrl = `https://${meetingHost}/e2e-flow-${id}`;

  // Tomorrow in India, 10:30 am to 11:00 am: always later than the two hours'
  // notice a booking needs, and inside the two weeks students can book ahead.
  const INDIA_OFFSET_MS = 5.5 * 3_600_000;
  const tomorrow = new Date(Date.now() + INDIA_OFFSET_MS + 24 * 3_600_000);
  const dateParts = [
    tomorrow.getUTCFullYear(),
    tomorrow.getUTCMonth(),
    tomorrow.getUTCDate(),
  ] as const;
  const slotStart = new Date(Date.UTC(...dateParts, 10, 30) - INDIA_OFFSET_MS);
  const slotEnd = new Date(slotStart.getTime() + 30 * 60_000);
  const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "long", timeZone: "UTC" }).format(
    tomorrow,
  );
  const dayLabel = [
    new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" }).format(tomorrow),
    tomorrow.getUTCDate(),
    new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "UTC" }).format(tomorrow),
  ].join(" ");
  const sessionName = `${dayLabel}, 10:30 am IST`;

  /** 20261224T050000Z: how a calendar file writes an instant in UTC. */
  function calendarStamp(instant: Date): string {
    return `${instant.toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`;
  }

  /** The lines of a calendar file, with folded lines joined, as name and value. */
  function calendarFields(file: string): Map<string, string> {
    const fields = new Map<string, string>();
    for (const line of file.replace(/\r?\n[ \t]/g, "").split(/\r?\n/)) {
      const colon = line.indexOf(":");
      if (colon > 0 && !fields.has(line.slice(0, colon))) {
        fields.set(line.slice(0, colon), line.slice(colon + 1));
      }
    }
    return fields;
  }

  let trainerUrl = "";

  /** Presses Save profile and waits for the server to accept it. */
  async function saveProfile(page: Page): Promise<void> {
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() !== "GET" && /\/counselling\/.*profile/.test(response.url()),
    );
    await page.getByRole("button", { name: "Save profile" }).click();
    expect((await saved).ok()).toBe(true);
    await expect(page.getByRole("button", { name: "Save profile" })).toBeDisabled();
  }

  test("the admin adds a trainer and sets their meeting link and weekly hours", async ({
    browser,
  }) => {
    const admin = await openAdmin(browser);
    const page = admin.page;
    try {
      await page.goto("/admin/team");
      await page.waitForLoadState("networkidle").catch(() => undefined);
      await page.getByLabel("Full name").fill(trainerName);
      await page.getByLabel("Email").fill(testEmail("trainer", id));
      await page.getByLabel("Role").selectOption({ label: "Trainer" });
      await page.getByRole("button", { name: "Add to the team" }).click();
      // The trainer's temporary password is shown once. This flow never signs in as the trainer.
      const shown = page.getByRole("dialog", { name: "Temporary password" });
      await expect(shown).toContainText("shown only once");
      await shown.getByRole("button", { name: "Done" }).click();
      await expect(
        page.getByRole("list", { name: "Admins and trainers" }).getByText(trainerName),
      ).toBeVisible({ timeout: 60_000 });

      await page.goto("/admin/counselling/trainers");
      const row = page.getByRole("listitem").filter({ hasText: trainerName });
      await expect(row).toContainText("No meeting link");
      await row.getByRole("link", { name: `Set up counselling for ${trainerName}` }).click();
      await expect(page).toHaveURL(/\/admin\/counselling\/trainers\/[0-9a-f-]{36}$/);
      trainerUrl = page.url();

      await page.getByRole("button", { name: `Add hours on ${weekday}` }).click();
      const hours = page.getByRole("dialog", { name: "Add weekly hours" });
      await hours.getByLabel("From").fill("10:00");
      await hours.getByLabel("To", { exact: true }).fill("12:00");
      await hours.getByLabel("Slot length").fill("30");
      await hours.getByRole("button", { name: "Add hours" }).click();
      await expect(hours).toBeHidden();
      await expect(page.getByText("10:00 am to 12:00 pm · 4 slots of 30 minutes")).toBeVisible();

      await page.getByRole("textbox", { name: "Meeting link" }).fill(meetingUrl);
      await page.getByRole("checkbox", { name: /^Accept bookings/ }).check();
      await saveProfile(page);

      await page.goto("/admin/counselling/trainers");
      await expect(page.getByRole("listitem").filter({ hasText: trainerName })).toContainText(
        /Students can book\s*Yes/,
      );
    } finally {
      await admin.close();
    }
  });

  test("the student books a slot with a double tap, gets one booking with the right Join link and calendar file, and cancels", async ({
    browser,
  }) => {
    const run = loadRun();
    const session = await openStudent(browser, run.student, STUDENT_STATE);
    const page = session.page;
    const api = recordApi(page);
    try {
      await page.getByRole("link", { name: "Counselling sessions" }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Counselling" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "No session booked" })).toBeVisible();

      const book = page.getByRole("region", { name: "Book a session" });
      const day = book.getByRole("button", { name: new RegExp(`^${dayLabel}, \\d+ open times?$`) });
      const slot = book.getByRole("button", { name: "10:30 am", exact: true });

      await test.step("pick the trainer, the day and the time", async () => {
        await book.getByRole("combobox", { name: "Trainer" }).selectOption({ label: trainerName });
        await expect(book.getByRole("button", { name: `${dayLabel}, 4 open times` })).toBeVisible();
        await day.click();
        await slot.click();
        await expect(book.getByRole("status")).toContainText(`${sessionName} with ${trainerName}`);
        // Before booking, nothing sent to the browser holds the trainer's meeting link.
        await page.waitForLoadState("networkidle").catch(() => undefined);
        expect(api.some((call) => call.path === "/api/v1/counselling/slots")).toBe(true);
        for (const call of api) expect(call.body, call.path).not.toContain(meetingHost);
        await expect(page.locator("main")).not.toContainText(meetingHost);
      });

      await test.step("a double tap on Confirm makes one booking", async () => {
        await book.getByRole("button", { name: "Review and book" }).click();
        const confirm = page.getByRole("dialog", { name: "Book this session?" });
        await expect(confirm).toContainText(sessionName);
        await expect(confirm).toContainText(trainerName);
        await confirm.getByRole("button", { name: "Confirm booking" }).dblclick();
        await expect(confirm).toBeHidden();
        const upcoming = page.getByRole("region", { name: "Upcoming sessions" });
        await expect(upcoming.getByRole("heading", { level: 3, name: sessionName })).toBeVisible();
        await page.waitForLoadState("networkidle").catch(() => undefined);
        await expect(upcoming.getByRole("listitem")).toHaveCount(1);
        await expect(book).toContainText("You have 1 of");
        const posts = api.filter(
          (call) => call.method === "POST" && call.path === "/api/v1/counselling/bookings",
        );
        expect(posts.map((call) => call.status)).toEqual([201]);
        const booked = JSON.parse(posts[0]!.body) as { starts_at: string; ends_at: string };
        expect(new Date(booked.starts_at).getTime()).toBe(slotStart.getTime());
        expect(new Date(booked.ends_at).getTime()).toBe(slotEnd.getTime());
      });

      const card = page
        .getByRole("region", { name: "Upcoming sessions" })
        .getByRole("listitem")
        .filter({ hasText: sessionName });

      await test.step("the booking shows the trainer and a Join link to the trainer's meeting", async () => {
        await expect(card).toContainText("Booked");
        await expect(card).toContainText(`10:30 am to 11:00 am · with ${trainerName}`);
        const join = card.getByRole("link", { name: /^Join/ });
        await expect(join).toContainText(meetingHost);
        const href = await join.getAttribute("href");
        expect(new URL(href!).host).toBe(meetingHost);
        expect(href).toBe(meetingUrl);
        await expect(join).toHaveAttribute("target", "_blank");
        await expect(join).toHaveAttribute("rel", /noopener/);
      });

      await test.step("the same time is no longer offered", async () => {
        await book.getByRole("combobox", { name: "Trainer" }).selectOption({ label: trainerName });
        await expect(book.getByRole("button", { name: `${dayLabel}, 3 open times` })).toBeVisible();
        await book.getByRole("button", { name: `${dayLabel}, 3 open times` }).click();
        await expect(book.getByRole("button", { name: "10:00 am", exact: true })).toBeVisible();
        await expect(slot).toHaveCount(0);
      });

      await test.step("the calendar file is for the right instant", async () => {
        const [download] = await Promise.all([
          page.waitForEvent("download"),
          card.getByRole("button", { name: /^Add to calendar/ }).click(),
        ]);
        expect(download.suggestedFilename()).toMatch(/\.ics$/);
        const file = fs.readFileSync(await download.path(), "utf8");
        expect(file.startsWith("BEGIN:VCALENDAR")).toBe(true);
        expect(file.trimEnd().endsWith("END:VCALENDAR")).toBe(true);
        expect(file.match(/BEGIN:VEVENT/g)).toHaveLength(1);
        const fields = calendarFields(file);
        expect(fields.get("VERSION")).toBe("2.0");
        expect(fields.get("DTSTART")).toBe(calendarStamp(slotStart));
        expect(fields.get("DTEND")).toBe(calendarStamp(slotEnd));
        expect(fields.get("SUMMARY")).toContain(trainerName);
        expect(fields.get("URL")).toBe(meetingUrl);
        expect(fields.get("UID")).toMatch(/^booking-[0-9a-f-]{36}@/);
      });

      await test.step("the student cancels; the time is offered again", async () => {
        await card.getByRole("button", { name: /^Cancel the session/ }).click();
        const dialog = page.getByRole("dialog", { name: "Cancel this session?" });
        await expect(dialog).toContainText(sessionName);
        await dialog.getByLabel("Reason (optional)").fill(`${PREFIX} cleaning up`);
        await dialog.getByRole("button", { name: "Cancel session" }).click();
        await expect(dialog).toBeHidden();
        await expect(page.getByRole("heading", { name: "No session booked" })).toBeVisible();
        await expect(page.getByRole("region", { name: "Past sessions" })).toContainText(
          "Cancelled",
        );
        await expect(book).toContainText("You have 0 of");
        await book.getByRole("combobox", { name: "Trainer" }).selectOption({ label: trainerName });
        await book.getByRole("button", { name: `${dayLabel}, 4 open times` }).click();
        await expect(slot).toBeVisible();
        // The Join link went with the booking.
        await expect(page.locator(`main a[href="${meetingUrl}"]`)).toHaveCount(0);
      });
    } finally {
      await session.close();
    }
  });

  test("cleaning up: the trainer stops taking bookings and leaves the team", async ({
    browser,
  }) => {
    const admin = await openAdmin(browser);
    const page = admin.page;
    try {
      await page.goto(trainerUrl);
      await page.getByRole("checkbox", { name: /^Accept bookings/ }).uncheck();
      await saveProfile(page);

      await page.goto("/admin/team");
      const member = page
        .getByRole("list", { name: "Admins and trainers" })
        .getByRole("listitem")
        .filter({ hasText: trainerName });
      await member.getByRole("button", { name: "Remove" }).click();
      const confirm = page.getByRole("dialog").or(page.getByRole("alertdialog"));
      await confirm.getByRole("button", { name: /^Remove/ }).click();
      await expect(member).toHaveCount(0);
    } finally {
      await admin.close();
    }
  });
});
