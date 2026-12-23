import { act, render, renderHook, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

/** Regression tests for the Phase 2 QA pass: student screens. */

vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/",
}));

import { COURSES, STUDENT } from "@/app/design/fixtures";
import { ENROL_FIRST, lockedCopy, NOT_IN_COURSE } from "@/features/home/access";
import { featureGate, PageProblem } from "@/features/home/locked";
import { StudentHome } from "@/features/home/student-home";
import { Toppers } from "@/features/home/toppers";
import { LessonAssets } from "@/features/learn/lesson-assets";
import { useCountdown } from "@/features/quiz/clock";
import { QuizList } from "@/features/quiz/quiz-list";
import {
  PENDING_LIMIT,
  pendingLimitMessage,
  submissionProblem,
} from "@/features/reviews/linkedin-form";
import { resumeProblem, uploadProblem } from "@/features/reviews/resume-uploader";
import { ApiError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";
import type { Me } from "@/lib/api/server";
import { isLinkedInProfileUrl, isLinkedInUrl, linkedInSchema } from "@/lib/linkedin-url";

type Feature = Me["features"][number];
const source = (path: string) => readFileSync(join(process.cwd(), "src", path), "utf8");
const feature = (mode: Feature["mode"], allowed = false): Feature => ({
  key: "resume_review",
  title: "Resume review",
  mode,
  allowed,
});

describe("a closed section says why in words that are true for the student", () => {
  it("a student of another course is not told to enrol", () => {
    expect(NOT_IN_COURSE).toBe("This is not part of your course. Contact WINGZ Academy to add it.");
    expect(lockedCopy(feature("courses"), true)).toEqual({
      title: "Resume review is not part of your course",
      description: NOT_IN_COURSE,
      notInCourse: true,
    });
    // A free account with no course at all is still invited to enrol.
    expect(lockedCopy(feature("courses"), false)).toEqual({
      title: "Resume review is for enrolled students",
      description: ENROL_FIRST,
      notInCourse: false,
    });
    expect(lockedCopy(feature("enrolled"), false).description).toBe(ENROL_FIRST);
    // Not told whether they have a course: the per-course wording is the honest one.
    expect(lockedCopy(feature("courses"), undefined).notInCourse).toBe(true);
  });

  it("the gate and the refusal screen use it", () => {
    const { rerender } = render(<>{featureGate([feature("courses")], "resume_review", true)}</>);
    expect(screen.getByRole("heading")).toHaveTextContent(
      "Resume review is not part of your course",
    );
    expect(screen.getByText(NOT_IN_COURSE)).toBeInTheDocument();
    expect(screen.queryByText(/enrol/i)).toBeNull();

    rerender(<>{featureGate([feature("enrolled")], "resume_review", false)}</>);
    expect(screen.getByRole("heading")).toHaveTextContent("Resume review is for enrolled students");
    expect(screen.getByText(ENROL_FIRST)).toBeInTheDocument();

    rerender(
      <PageProblem
        problem="locked"
        what="resume review"
        lockedTitle="Resume review is not part of your course"
        lockedDescription={NOT_IN_COURSE}
      />,
    );
    expect(screen.getByText(NOT_IN_COURSE)).toBeInTheDocument();
    // Open to this student: no gate at all.
    expect(featureGate([feature("courses", true)], "resume_review", true)).toBeNull();
  });

  it.each(["resume-review", "linkedin-review"])("the %s page passes on what it knows", (page) => {
    const text = source(`app/(student)/${page}/page.tsx`);
    expect(text).toContain("const enrolled = me.enrollments.some((e) => e.has_access);");
    expect(text).toMatch(/featureGate\(me\.features, "\w+_review", enrolled\)/);
    expect(text).toContain("lockedDescription={lock.description}");
  });

  it("the home tile says 'Not in your course', and 'Enrolled only' to a free account", () => {
    const features = STUDENT.features.map((f) =>
      f.key === "resume_review" ? { ...f, allowed: false } : f,
    );
    const { unmount } = render(<StudentHome me={{ ...STUDENT, features }} courses={COURSES} />);
    expect(screen.getAllByText("Not in your course")).toHaveLength(1);
    expect(screen.queryByText("Enrolled only")).toBeNull();
    unmount();

    render(
      <StudentHome
        me={{
          ...STUDENT,
          enrollments: [],
          features: features.map((f) => ({ ...f, allowed: f.mode === "all_users" })),
        }}
        courses={COURSES}
      />,
    );
    expect(screen.queryByText("Not in your course")).toBeNull();
    expect(screen.getAllByText("Enrolled only").length).toBeGreaterThan(0);
  });

  it("a refused submission is explained the same way", () => {
    const refused = (code: string) =>
      submissionProblem(new ApiError(403, { code, message: "No." }));
    expect(refused("feature_not_available")).toBe(NOT_IN_COURSE);
    expect(refused("not_enrolled")).toMatch(/Contact WINGZ Academy to enrol\.$/);
  });
});

describe("home", () => {
  it("counts one topic as '1 topic'", () => {
    const courses = COURSES.map((c, index) => ({ ...c, module_count: index === 0 ? 1 : 3 }));
    render(<StudentHome me={STUDENT} courses={courses} />);
    expect(screen.getByText("1 topic")).toBeInTheDocument();
    expect(screen.getByText("3 topics")).toBeInTheDocument();
    expect(screen.queryByText("1 topics")).toBeNull();
  });
});

describe("LinkedIn links must be profile links", () => {
  it.each([
    "https://www.linkedin.com/in/asha-verma",
    "https://www.linkedin.com/in/asha-verma-123/",
    "https://linkedin.com/in/asha_verma",
    "https://in.linkedin.com/in/asha/",
    "HTTPS://WWW.LINKEDIN.COM/in/asha",
    "https://www.linkedin.com/in/asha?utm_source=share",
    "https://www.linkedin.com/in/%E0%A4%86%E0%A4%B6%E0%A4%BE-1/",
  ])("accepts %s", (url) => {
    expect(isLinkedInProfileUrl(url)).toBe(true);
    expect(linkedInSchema.safeParse({ url }).success).toBe(true);
  });

  it.each([
    "https://www.linkedin.com/company/wingz-academy/",
    "https://www.linkedin.com/school/some-university/",
    "https://www.linkedin.com/posts/asha-verma_activity-123",
    "https://www.linkedin.com/feed/",
    "https://www.linkedin.com/pulse/how-to-interview-asha-verma",
    "https://www.linkedin.com/jobs/view/123456",
    "https://www.linkedin.com/in/",
    "https://www.linkedin.com/in",
    "https://www.linkedin.com/in//",
    "https://www.linkedin.com/in/asha/detail/recent-activity/",
    "https://www.linkedin.com/in/../company/wingz",
    "https://www.linkedin.com/in/..",
    "https://www.linkedin.com/in/%2e%2e",
    "https://www.linkedin.com/in/%2E%2e/",
    "https://www.linkedin.com/IN/asha",
    "https://www.linkedin.com/in/asha.verma",
    "https://www.linkedin.com/company/x?next=/in/asha",
    "https://www.linkedin.com/company/x#/in/asha",
    "https://evil.example/in/asha",
    "http://www.linkedin.com/in/asha",
  ])("refuses %s", (url) => {
    expect(isLinkedInProfileUrl(url)).toBe(false);
    const parsed = linkedInSchema.safeParse({ url });
    expect(parsed.success).toBe(false);
    expect(parsed.error!.issues[0]!.message).toBe(
      "Enter your LinkedIn profile link, like https://www.linkedin.com/in/your-name",
    );
  });

  it("a link staff already hold is still shown as a link, whatever page it points at", () => {
    // Showing a stored link only needs it to be safely on LinkedIn.
    expect(isLinkedInUrl("https://www.linkedin.com/company/wingz-academy/")).toBe(true);
    expect(source("features/admin/reviews/submission-link.tsx")).toContain("isLinkedInUrl(url)");
  });

  it("the API has the same rule, in the same words", () => {
    const api = readFileSync(join(process.cwd(), "../api/app/modules/reviews.py"), "utf8");
    expect(api).toContain('r"/in/((?:[A-Za-z0-9_-]|%[0-9A-Fa-f]{2}){1,200})/?"');
    expect(api).toContain(
      "Enter your LinkedIn profile link, like https://www.linkedin.com/in/your-name",
    );
    expect(source("lib/linkedin-url.ts")).toContain(
      "/^\\/in\\/((?:[A-Za-z0-9_-]|%[0-9A-Fa-f]{2}){1,200})\\/?$/",
    );
  });
});

describe("too many submissions waiting", () => {
  it("says how many", () => {
    expect(PENDING_LIMIT).toBe(3);
    const refusal = new ApiError(409, {
      code: "too_many_pending",
      message: "You already have submissions waiting for review.",
    });
    expect(submissionProblem(refusal)).toBe(
      "You already have 3 submissions waiting for review. You can send another once a trainer has reviewed one.",
    );
    expect(resumeProblem(refusal)).toMatch(/^You already have 3 submissions waiting for review\./);
    // If the API ever reports the number, that number is the one shown.
    expect(pendingLimitMessage("You already have 5 submissions waiting for review.")).toMatch(
      /^You already have 5 submissions waiting for review\./,
    );
  });
});

describe("resume upload refusals", () => {
  it("a renamed file is called what it is", () => {
    const words = "This file is not a real PDF or DOCX. Choose a PDF or DOCX file.";
    expect(uploadProblem("file_type_mismatch", "server text")).toBe(words);
    expect(resumeProblem(new ApiError(422, { code: "file_type_mismatch", message: "x" }))).toBe(
      words,
    );
    // A type that is simply not accepted keeps its own message.
    expect(uploadProblem("file_type_not_allowed", "server text")).toBe(
      "That type of file is not accepted. Upload a PDF or DOCX file.",
    );
  });
});

describe("the one-minute warning", () => {
  function setup(remainingSeconds: number) {
    let clock = 0;
    const onWarn = vi.fn();
    const onExpire = vi.fn();
    const now = () => clock;
    renderHook(() => useCountdown({ remainingSeconds, onExpire, onWarn, now }));
    const advance = (ms: number) =>
      act(() => {
        clock += ms;
        vi.advanceTimersByTime(250);
      });
    return { onWarn, onExpire, advance };
  }

  it("is not announced from the first second of a one-minute quiz", () => {
    vi.useFakeTimers();
    try {
      const { onWarn, onExpire, advance } = setup(60);
      for (let second = 0; second < 59; second += 1) advance(1_000);
      expect(onWarn).not.toHaveBeenCalled();
      advance(1_000);
      expect(onExpire).toHaveBeenCalledTimes(1);
      expect(onWarn).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("is not announced when an attempt is reopened with less than a minute left", () => {
    vi.useFakeTimers();
    try {
      const { onWarn, advance } = setup(30);
      advance(5_000);
      expect(onWarn).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("is announced once, when the time crosses one minute from above", () => {
    vi.useFakeTimers();
    try {
      const { onWarn, advance } = setup(61);
      advance(500);
      expect(onWarn).not.toHaveBeenCalled();
      advance(1_000);
      expect(onWarn).toHaveBeenCalledTimes(1);
      advance(20_000);
      expect(onWarn).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("accessible names have no stray space before the colon", () => {
  it("lesson files", () => {
    const asset = {
      id: "asset-1",
      kind: "pdf",
      title: "Worksheet",
      size_bytes: 2048,
      duration_seconds: null,
      external_url: null,
      position_seconds: null,
    } as unknown as Parameters<typeof LessonAssets>[0]["assets"][number];
    render(<LessonAssets assets={[asset]} viewer={{ name: "Asha Verma", phone: null }} />);
    const button = screen.getByRole("button", { name: /Open PDF/ });
    expect(button).toHaveAccessibleName("Open PDF: Worksheet (opens in a new tab)");
    expect(button).toHaveTextContent(/^Open PDF$/);
  });

  it("quiz actions", () => {
    const quiz = (status: string) =>
      ({
        id: `id-${status}`,
        title: "Grammar",
        course_id: "c",
        course_title: "Spoken English",
        level: "basic",
        status,
        starts_at: "2026-12-20T04:30:00Z",
        ends_at: "2026-12-27T12:30:00Z",
        duration_minutes: 20,
        question_count: 15,
        attempt_id: null,
        deadline_at: null,
        remaining_seconds: null,
        score: null,
        total: null,
        submitted_at: null,
        time_seconds: null,
      }) as unknown as components["schemas"]["QuizListItem"];
    render(<QuizList quizzes={[quiz("live"), quiz("in_progress"), quiz("time_over")]} />);
    for (const name of ["Start quiz: Grammar", "Continue quiz: Grammar", "View result: Grammar"]) {
      expect(screen.getByRole("link", { name })).toBeInTheDocument();
    }
    expect(screen.queryByRole("link", { name: / : / })).toBeNull();
  });

  it("toppers", () => {
    const quizzes = [
      {
        quiz_id: "q1",
        quiz_title: "Tenses",
        course_id: "c",
        course_title: "Spoken English",
        level: "basic",
        closed_at: "2026-12-20T10:00:00Z",
        toppers: [{ rank: 1, display_name: "Asha", score: 9, total: 10, time_seconds: 300 }],
      },
    ] as unknown as Parameters<typeof Toppers>[0]["quizzes"];
    render(<Toppers quizzes={quizzes} />);
    expect(screen.getByRole("link", { name: "Full leaderboard: Tenses" })).toHaveAttribute(
      "href",
      "/leaderboard?quiz=q1",
    );
  });
});
