import { describe, expect, it } from "vitest";

import { isMediaLink } from "@/features/admin/content/asset-preview";
import {
  catalogCreateBody,
  catalogSchema,
  catalogUpdateBody,
} from "@/features/admin/content/catalog-form";
import { linkSchema } from "@/features/admin/content/lesson-assets";
import { lessonSchema } from "@/features/admin/content/lesson-editor";
import {
  durationToInput,
  formatBytes,
  formatDuration,
  isUuid,
  parseDurationInput,
} from "@/features/admin/content/shared/format";
import { isHttpsUrl, safeExternalHref } from "@/features/admin/content/shared/url";
import {
  courseVisibility,
  lessonVisibility,
  moduleVisibility,
  visibleLessonCount,
} from "@/features/admin/content/visibility";

describe("what students can see", () => {
  it("shows a lesson only when the lesson, its module and its course are all published", () => {
    const all = lessonVisibility({ course: true, module: true, lesson: true });
    expect(all.visible).toBe(true);
    expect(all.label).toBe("Visible to students");
  });

  it("says a published lesson in a draft module is hidden, and how to show it", () => {
    const hidden = lessonVisibility({ course: true, module: false, lesson: true });
    expect(hidden.visible).toBe(false);
    expect(hidden.label).toBe("Hidden: module is a draft");
    expect(hidden.reason).toMatch(/published, but its module is a draft/);
    expect(hidden.reason).toMatch(/Publish the module/);
  });

  it("says a published lesson in a draft course is hidden", () => {
    const hidden = lessonVisibility({ course: false, module: true, lesson: true });
    expect(hidden.visible).toBe(false);
    expect(hidden.label).toBe("Hidden: course is a draft");
    const both = lessonVisibility({ course: false, module: false, lesson: true });
    expect(both.label).toBe("Hidden: module and course are drafts");
  });

  it("calls a draft lesson a draft whatever is around it", () => {
    for (const course of [true, false]) {
      for (const courseModule of [true, false]) {
        const v = lessonVisibility({ course, module: courseModule, lesson: false });
        expect(v).toMatchObject({ visible: false, label: "Draft" });
      }
    }
  });

  it("explains modules and courses the same way", () => {
    expect(moduleVisibility({ course: true, module: true }).visible).toBe(true);
    expect(moduleVisibility({ course: false, module: true })).toMatchObject({
      visible: false,
      label: "Hidden: course is a draft",
    });
    expect(moduleVisibility({ course: true, module: false }).label).toBe("Draft");
    expect(courseVisibility(false).reason).toMatch(/even modules and lessons that are published/);
    expect(courseVisibility(true).visible).toBe(true);
  });

  it("counts the lessons students can actually open", () => {
    const course = {
      is_published: true,
      modules: [
        { is_published: true, lessons: [{ is_published: true }, { is_published: false }] },
        { is_published: false, lessons: [{ is_published: true }] },
      ],
    };
    expect(visibleLessonCount(course)).toEqual({ visible: 1, total: 3 });
    expect(visibleLessonCount({ ...course, is_published: false })).toEqual({
      visible: 0,
      total: 3,
    });
  });
});

describe("content form validation", () => {
  const lesson = { title: "Tenses", level: "basic", summary: "", duration: "", body: "" };

  it("accepts a plain lesson and trims the title", () => {
    const parsed = lessonSchema.safeParse({ ...lesson, title: "  Tenses  " });
    expect(parsed.success && parsed.data.title).toBe("Tenses");
  });

  it("needs a title, a real level and a readable length", () => {
    const messages = (input: object) =>
      lessonSchema.safeParse(input).error?.issues.map((issue) => issue.message) ?? [];
    expect(messages({ ...lesson, title: "   " })).toContain("Enter a title.");
    expect(messages({ ...lesson, level: "expert" })).toHaveLength(1);
    expect(messages({ ...lesson, duration: "abc" })[0]).toMatch(/minutes:seconds/);
    expect(messages({ ...lesson, duration: "12:75" })).toHaveLength(1);
    expect(messages({ ...lesson, body: "x".repeat(100_001) })[0]).toMatch(/100,000/);
    expect(messages({ ...lesson, duration: "12:30" })).toEqual([]);
  });

  it("checks the short name of a course or module", () => {
    const parse = (slug: string) =>
      catalogSchema.safeParse({ title: "Spoken English", slug, description: "", icon: "" }).success;
    expect(parse("")).toBe(true);
    expect(parse("spoken-english-2")).toBe(true);
    expect(parse("Spoken English")).toBe(false);
    expect(parse("spoken--english")).toBe(false);
    expect(parse("-spoken")).toBe(false);
  });

  it("creates drafts and lets the server make a missing short name", () => {
    const values = { title: "Grammar", slug: "", description: "", icon: "" };
    expect(catalogCreateBody(values)).toEqual({
      title: "Grammar",
      slug: null,
      description: "",
      icon: null,
      is_published: false,
    });
    expect(catalogUpdateBody(values)).not.toHaveProperty("slug");
    expect(catalogUpdateBody({ ...values, slug: "grammar", icon: "📘" })).toMatchObject({
      slug: "grammar",
      icon: "📘",
    });
  });

  it("accepts only https links", () => {
    const ok = (url: string) => linkSchema.safeParse({ title: "Video", url }).success;
    expect(ok("https://example.com/watch?v=1")).toBe(true);
    expect(ok("http://example.com/page")).toBe(false);
    expect(ok("javascript:alert(1)")).toBe(false);
    expect(ok("https://localhost")).toBe(false);
    expect(ok("https://user:pw@example.com/")).toBe(false);
    expect(ok("https://example.com/a b")).toBe(false);
    expect(isHttpsUrl("https://example.com/'x")).toBe(false);
    expect(safeExternalHref("javascript:alert(1)")).toBeNull();
    expect(safeExternalHref("https://example.com/page")).toBe("https://example.com/page");
  });

  it("only trusts media links on our own site", () => {
    expect(isMediaLink("/api/v1/media?token=abc")).toBe(true);
    expect(isMediaLink("https://evil.example/api/v1/media?token=abc")).toBe(false);
    expect(isMediaLink("//evil.example/x")).toBe(false);
  });
});

describe("sizes, lengths and ids", () => {
  it("formats sizes", () => {
    expect(formatBytes(0)).toBe("0 bytes");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(52_428_800)).toBe("50 MB");
    expect(formatBytes(2_147_483_648)).toBe("2 GB");
    expect(formatBytes(null)).toBe("—");
  });

  it("formats and reads lengths", () => {
    expect(formatDuration(750)).toBe("12 min 30 s");
    expect(formatDuration(3900)).toBe("1 h 5 min");
    expect(formatDuration(45)).toBe("45 s");
    expect(parseDurationInput("")).toBeNull();
    expect(parseDurationInput("12")).toBe(720);
    expect(parseDurationInput("12:30")).toBe(750);
    expect(parseDurationInput("1:05:00")).toBe(3900);
    expect(parseDurationInput("1:99")).toBeUndefined();
    expect(parseDurationInput("-3")).toBeUndefined();
    expect(parseDurationInput("99999")).toBeUndefined();
  });

  it("shows a length the way it will be read back", () => {
    for (const seconds of [0, 59, 60, 750, 3600, 3900, 86_399]) {
      expect(parseDurationInput(durationToInput(seconds))).toBe(seconds);
    }
    expect(durationToInput(null)).toBe("");
  });

  it("recognises ids", () => {
    expect(isUuid("3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b")).toBe(true);
    expect(isUuid("lessons")).toBe(false);
  });
});
