import { describe, expect, it } from "vitest";

import {
  formatDateTime,
  isoToLocalInput,
  localInputToIso,
} from "@/features/admin/content/shared/format";
import { quizStateOf } from "@/features/admin/quizzes/data";
import { deletePlan } from "@/features/admin/quizzes/delete-quiz";
import { quizBody, quizSchema } from "@/features/admin/quizzes/quiz-form";
import { quizListHref } from "@/features/admin/quizzes/quizzes-screen";
import { quizStatusLine, quizTabHref } from "@/features/admin/quizzes/quiz-screen";

describe("local date-time <-> ISO", () => {
  it("turns a local input into an ISO timestamp with this device's offset", () => {
    const iso = localInputToIso("2027-01-05T18:30");
    expect(iso).toMatch(/^2027-01-05T18:30:00[+-]\d{2}:\d{2}$/);
    // The same moment as the local wall-clock time the admin typed.
    expect(new Date(iso!).getTime()).toBe(new Date(2027, 0, 5, 18, 30).getTime());
  });

  it("writes the offset of the device, whatever it is", () => {
    const iso = localInputToIso("2027-07-01T09:05")!;
    const minutes = -new Date(2027, 6, 1, 9, 5).getTimezoneOffset();
    const sign = minutes < 0 ? "-" : "+";
    const hh = String(Math.floor(Math.abs(minutes) / 60)).padStart(2, "0");
    const mm = String(Math.abs(minutes) % 60).padStart(2, "0");
    expect(iso.endsWith(`${sign}${hh}:${mm}`)).toBe(true);
  });

  it("round-trips: input -> ISO -> input", () => {
    for (const value of ["2027-01-05T18:30", "2026-12-31T23:59", "2028-02-29T00:00"]) {
      expect(isoToLocalInput(localInputToIso(value))).toBe(value);
    }
  });

  it("shows a server timestamp (UTC) in local time", () => {
    const iso = "2027-01-05T13:00:00Z";
    const local = new Date(iso);
    const expected = `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, "0")}-${String(
      local.getDate(),
    ).padStart(
      2,
      "0",
    )}T${String(local.getHours()).padStart(2, "0")}:${String(local.getMinutes()).padStart(2, "0")}`;
    expect(isoToLocalInput(iso)).toBe(expected);
    expect(new Date(localInputToIso(isoToLocalInput(iso))!).getTime()).toBe(local.getTime());
  });

  it("refuses values that are not a real time", () => {
    expect(localInputToIso("")).toBeNull();
    expect(localInputToIso("tomorrow")).toBeNull();
    expect(localInputToIso("2027-02-30T10:00")).toBeNull();
    expect(localInputToIso("2027-13-01T10:00")).toBeNull();
    expect(localInputToIso("2027-01-05T25:00")).toBeNull();
    expect(isoToLocalInput(null)).toBe("");
    expect(isoToLocalInput("not a date")).toBe("");
    expect(formatDateTime("not a date")).toBe("—");
  });
});

const values = {
  title: "Weekly quiz 4",
  course_id: "3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b",
  level: "all" as const,
  starts_at: "2027-01-05T18:00",
  ends_at: "2027-01-05T20:00",
  duration_minutes: "20",
};

describe("quiz form", () => {
  const messages = (input: object) =>
    quizSchema.safeParse(input).error?.issues.map((issue) => issue.message) ?? [];

  it("accepts a complete quiz", () => {
    expect(messages(values)).toEqual([]);
  });

  it("needs a title, a course and both times", () => {
    expect(messages({ ...values, title: " " })).toContain("Enter a title.");
    expect(messages({ ...values, course_id: "" })).toContain("Choose a course.");
    expect(messages({ ...values, starts_at: "" })).toContain(
      "Choose the date and time the quiz opens.",
    );
    expect(messages({ ...values, ends_at: "" })).toContain(
      "Choose the date and time the quiz closes.",
    );
  });

  it("puts 'closes before it opens' on the closing time", () => {
    const result = quizSchema.safeParse({ ...values, ends_at: "2027-01-05T18:00" });
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        path: ["ends_at"],
        message: "The closing time must be after the opening time.",
      }),
    ]);
  });

  it("limits the time allowed to 1-180 whole minutes", () => {
    for (const bad of ["0", "181", "2.5", "", "ten"]) {
      expect(messages({ ...values, duration_minutes: bad })).toHaveLength(1);
    }
    expect(messages({ ...values, duration_minutes: "180" })).toEqual([]);
  });

  it("sends ISO times with an offset, and null for all levels", () => {
    const body = quizBody(values);
    expect(body.level).toBeNull();
    expect(body.duration_minutes).toBe(20);
    expect(body.starts_at).toMatch(/^2027-01-05T18:00:00[+-]\d{2}:\d{2}$/);
    expect(new Date(body.ends_at).getTime() - new Date(body.starts_at).getTime()).toBe(7_200_000);
    expect(quizBody({ ...values, level: "advanced" }).level).toBe("advanced");
  });
});

describe("quiz state and delete rules", () => {
  const quiz = {
    is_published: true,
    starts_at: "2027-01-05T12:00:00Z",
    ends_at: "2027-01-05T14:00:00Z",
  };

  it("derives the state from publishing and the window", () => {
    expect(quizStateOf({ ...quiz, is_published: false }, new Date("2027-01-05T13:00:00Z"))).toBe(
      "draft",
    );
    expect(quizStateOf(quiz, new Date("2027-01-05T11:59:00Z"))).toBe("scheduled");
    expect(quizStateOf(quiz, new Date("2027-01-05T13:00:00Z"))).toBe("live");
    expect(quizStateOf(quiz, new Date("2027-01-05T14:00:00Z"))).toBe("closed");
  });

  it("says what students experience", () => {
    expect(quizStatusLine({ ...quiz, state: "draft" })).toMatch(/students do not see/);
    expect(quizStatusLine({ ...quiz, state: "live" })).toMatch(/^Open for students now/);
  });

  it("deletes a quiz nobody attempted with a plain confirmation", () => {
    const plan = deletePlan(
      { question_count: 10, attempt_count: 0, submitted_count: 0, is_published: true },
      false,
    );
    expect(plan).toMatchObject({
      forced: false,
      confirmLabel: "Delete quiz",
      offerUnpublish: false,
    });
    expect(plan.description).toMatch(/10 questions/);
  });

  it("says how many attempts a forced delete removes, and offers to unpublish", () => {
    const plan = deletePlan(
      { question_count: 10, attempt_count: 37, submitted_count: 35, is_published: true },
      false,
    );
    expect(plan.forced).toBe(true);
    expect(plan.confirmLabel).toBe("Delete quiz and 37 student attempts");
    expect(plan.description).toMatch(/37 student attempts \(35 submitted\)/);
    expect(plan.offerUnpublish).toBe(true);
  });

  it("switches to a forced delete when the server refuses, and never offers to unpublish a draft", () => {
    const plan = deletePlan(
      { question_count: 3, attempt_count: 1, submitted_count: 0, is_published: false },
      true,
    );
    expect(plan).toMatchObject({
      forced: true,
      offerUnpublish: false,
      confirmLabel: "Delete quiz and 1 student attempt",
    });
  });

  it("keeps filters and tabs in the address", () => {
    expect(quizListHref({ page: 1 })).toBe("/admin/quizzes");
    expect(quizListHref({ q: "week 4", state: "live", page: 3 })).toBe(
      "/admin/quizzes?q=week+4&state=live&page=3",
    );
    expect(quizTabHref("q1", "questions")).toBe("/admin/quizzes/q1");
    expect(quizTabHref("q1", "results", 2)).toBe("/admin/quizzes/q1?tab=results&page=2");
  });
});
