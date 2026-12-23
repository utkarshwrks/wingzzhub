import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import { FeesView } from "@/features/fees/fees-view";
import { formatInr } from "@/features/fees/money";
import { httpsUrl, isDeviceError, isLockedError } from "@/features/home/access";
import { ExternalLink } from "@/features/home/external-link";
import { formatClock, formatDateTime, formatDuration } from "@/features/home/format";
import { featureGate } from "@/features/home/locked";
import { StudentHome } from "@/features/home/student-home";
import { Ranking } from "@/features/leaderboard/ranking";
import { CourseList } from "@/features/learn/course-list";
import { chooseLevel, CourseOutlineView, lessonNeighbours } from "@/features/learn/course-outline";
import { LibraryView } from "@/features/library/library-view";
import { LinkedInForm, submissionProblem } from "@/features/reviews/linkedin-form";
import { isLinkedInUrl } from "@/lib/linkedin-url";
import { resumeFileProblem, resumeProblem } from "@/features/reviews/resume-uploader";
import { SubmissionList } from "@/features/reviews/submission-list";
import { ApiError, NetworkError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";

import StudentError from "../../src/app/(student)/error";
import StudentLoading from "../../src/app/(student)/loading";
import { COURSES, STUDENT } from "../../src/app/design/fixtures";

type Schemas = components["schemas"];

const router = { refresh: vi.fn(), replace: vi.fn(), push: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

function Providers({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
}

describe("page states", () => {
  it("loading: a labelled placeholder", () => {
    render(<StudentLoading />);
    expect(screen.getByRole("status", { name: "Loading" })).toBeInTheDocument();
  });

  it("error: says 'could not load', never 'not found', and retries by asking the server again", () => {
    const reset = vi.fn();
    render(<StudentError error={new Error("boom")} reset={reset} />);
    expect(screen.getByRole("heading")).toHaveTextContent("We could not load this page");
    expect(screen.queryByText(/could not find/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(router.refresh).toHaveBeenCalled();
    expect(reset).toHaveBeenCalled();
  });

  it("tells a refusal to enrol apart from a device takeover and a fault", () => {
    const refused = (code: string) => new ApiError(403, { code, message: "x" });
    expect(isLockedError(refused("not_enrolled"))).toBe(true);
    expect(isLockedError(refused("feature_not_available"))).toBe(true);
    expect(isLockedError(refused("device_not_current"))).toBe(false);
    expect(isLockedError(new NetworkError())).toBe(false);
    expect(isDeviceError(refused("device_not_current"))).toBe(true);
    expect(isDeviceError(refused("not_enrolled"))).toBe(false);
  });

  it("shows a closed section as 'for enrolled students' or 'coming soon', an open one as nothing", () => {
    const features: Schemas["FeatureState"][] = [
      { key: "quiz", title: "Quizzes", mode: "enrolled", allowed: false },
      { key: "fees", title: "My fees", mode: "coming_soon", allowed: false },
      { key: "library", title: "Library", mode: "all_users", allowed: true },
    ];
    const { rerender } = render(<>{featureGate(features, "quiz")}</>);
    expect(screen.getByRole("heading")).toHaveTextContent("Quizzes is for enrolled students");
    rerender(<>{featureGate(features, "fees")}</>);
    expect(screen.getByRole("heading")).toHaveTextContent("My fees is coming soon");
    expect(featureGate(features, "library")).toBeNull();
  });
});

describe("courses", () => {
  it("has an empty state", () => {
    render(<CourseList courses={[]} />);
    expect(screen.getByRole("heading", { name: "No courses yet" })).toBeInTheDocument();
  });

  it("links enrolled courses with the API's progress, and locks the rest without a link", () => {
    render(<CourseList courses={COURSES} />);
    const open = screen.getByRole("link", { name: /Spoken English/ });
    expect(open).toHaveAttribute("href", "/courses/spoken-english");
    expect(within(open).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "37");
    expect(within(open).getByText(/9 of 24 lessons done/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Communication/ })).not.toBeInTheDocument();
    expect(screen.getAllByText("Ask the academy to enrol").length).toBeGreaterThan(0);
  });

  const lesson = (
    id: string,
    level: Schemas["LessonLink"]["level"],
    over: Partial<Schemas["LessonLink"]> = {},
  ): Schemas["LessonLink"] => ({
    id,
    title: `Lesson ${id}`,
    level,
    summary: "",
    duration_seconds: null,
    started: false,
    completed: false,
    ...over,
  });
  const course: Schemas["CourseOutline"] = {
    id: "c1",
    slug: "spoken-english",
    title: "Spoken English",
    description: "",
    icon: null,
    progress: { total_lessons: 4, completed_lessons: 1, percent: 25 },
    modules: [
      {
        id: "m1",
        slug: "tenses",
        title: "Tenses",
        description: "",
        icon: null,
        levels: [
          { level: "basic", total_lessons: 2, completed_lessons: 1 },
          { level: "advanced", total_lessons: 1, completed_lessons: 0 },
        ],
        lessons: [
          lesson("a", "basic", { completed: true, started: true }),
          lesson("b", "basic"),
          lesson("x", "advanced"),
        ],
      },
      {
        id: "m2",
        slug: "articles",
        title: "Articles",
        description: "",
        icon: null,
        levels: [{ level: "basic", total_lessons: 1, completed_lessons: 0 }],
        lessons: [lesson("c", "basic")],
      },
    ],
  };

  it("shows one level at a time, with ticks, counts and the course percentage", () => {
    render(<CourseOutlineView course={course} level="basic" />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "25");
    const tabs = screen.getByRole("navigation", { name: "Levels" });
    expect(within(tabs).getByRole("link", { name: /Basic/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(tabs).getByRole("link", { name: /Advanced/ })).toHaveAttribute(
      "href",
      "/courses/spoken-english?level=advanced",
    );
    const tenses = screen.getByRole("region", { name: /Tenses/ });
    expect(within(tenses).getByText("1 of 2 done")).toBeInTheDocument();
    expect(within(tenses).getByRole("link", { name: /Lesson a.*Completed/ })).toHaveAttribute(
      "href",
      "/courses/spoken-english/lessons/a",
    );
    expect(within(tenses).getByRole("link", { name: /Lesson b.*Not started/ })).toBeInTheDocument();
    expect(screen.queryByText("Lesson x")).not.toBeInTheDocument();
  });

  it("says so when a topic has nothing at the chosen level", () => {
    render(<CourseOutlineView course={course} level="advanced" />);
    const articles = screen.getByRole("region", { name: /Articles/ });
    expect(within(articles).getByText(/No advanced lessons here yet/)).toBeInTheDocument();
  });

  it("opens on the asked level, else the first that has lessons", () => {
    expect(chooseLevel(course, "advanced")).toBe("advanced");
    expect(chooseLevel(course, "expert")).toBe("basic");
    expect(chooseLevel({ ...course, modules: [] }, undefined)).toBe("basic");
  });

  it("finds the previous and next lesson within the same level, across topics", () => {
    expect(lessonNeighbours(course, "b")).toMatchObject({
      previous: { id: "a" },
      next: { id: "c" },
      moduleTitle: "Tenses",
    });
    expect(lessonNeighbours(course, "a").previous).toBeNull();
    expect(lessonNeighbours(course, "x")).toMatchObject({ previous: null, next: null });
  });
});

describe("fees", () => {
  it.each([
    ["0.00", "₹0"],
    ["500", "₹500"],
    ["12000.00", "₹12,000"],
    ["125000.50", "₹1,25,000.50"],
    ["1234567.5", "₹12,34,567.50"],
    ["99999999999999999999.99", "₹9,99,99,99,99,99,99,99,99,999.99"],
    ["0.10", "₹0.10"],
    ["-250.00", "-₹250"],
    ["not a number", "not a number"],
  ])("formats %s as %s without float maths", (input, expected) => {
    expect(formatInr(input)).toBe(expected);
  });

  const fees: Schemas["MyFees"] = {
    total_fee: "30000.00",
    total_paid: "12000.00",
    total_due: "18000.00",
    next_due_on: "2027-01-15",
    state: "partly_paid",
    courses: [
      {
        enrollment_id: "e1",
        course_id: "c1",
        course_title: "Spoken English",
        enrollment_status: "active",
        access_until: null,
        fee_amount: "30000.00",
        paid_amount: "12000.00",
        due_amount: "18000.00",
        next_due_on: "2027-01-15",
        state: "partly_paid",
      },
    ],
  };
  const payment: Schemas["MyPayment"] = {
    id: "p1",
    amount: "12000.00",
    course_title: null,
    mode: "upi",
    paid_on: "2026-12-01",
    reference: "UTR123",
    created_at: "2026-12-01T06:00:00Z",
  };

  it("shows the API's figures and status label", () => {
    render(
      <FeesView
        fees={fees}
        payments={[payment]}
        paymentsPage={{ total: 23, limit: 10, offset: 0 }}
        page={1}
        pageSize={10}
      />,
    );
    expect(screen.getByText("Amount due").nextElementSibling).toHaveTextContent("₹18,000");
    expect(screen.getByText("Total fee").nextElementSibling).toHaveTextContent("₹30,000");
    expect(screen.getAllByText("Next due date")[0]!.nextElementSibling).toHaveTextContent(
      "15 Jan 2027",
    );
    expect(screen.getAllByText("Partly paid").length).toBeGreaterThan(0);
    expect(screen.getAllByText("UTR123").length).toBeGreaterThan(0);
    const pages = screen.getByRole("navigation", { name: "Pages" });
    expect(within(pages).getByRole("link", { name: /Next/ })).toHaveAttribute(
      "href",
      "/fees?page=2",
    );
  });

  it("has an empty state for payments", () => {
    render(
      <FeesView
        fees={{ ...fees, courses: [], state: "no_fee" }}
        payments={[]}
        paymentsPage={{ total: 0, limit: 10, offset: 0 }}
        page={1}
        pageSize={10}
      />,
    );
    expect(screen.getByRole("heading", { name: "No payments recorded yet" })).toBeInTheDocument();
    expect(screen.getByText("No fee set")).toBeInTheDocument();
  });
});

describe("LinkedIn review", () => {
  it.each([
    "https://www.linkedin.com/in/asha-verma",
    "https://linkedin.com/in/asha",
    "https://in.linkedin.com/in/asha/",
    "HTTPS://WWW.LINKEDIN.COM/in/asha",
  ])("accepts %s", (url) => {
    expect(isLinkedInUrl(url)).toBe(true);
  });

  it.each([
    "",
    "linkedin.com/in/asha",
    "http://www.linkedin.com/in/asha",
    "https://www.linkedin.com",
    "https://www.linkedin.com/",
    "https://linkedin.com.evil.example/in/asha",
    "https://evil.example/linkedin.com/in/asha",
    "https://notlinkedin.com/in/asha",
    "https://user:pass@www.linkedin.com/in/asha",
    "https://www.linkedin.com:8443/in/asha",
    "https://www.linkedin.com:443/in/asha",
    "https://www.linkedin.com/in/asha verma",
    "https:www.linkedin.com/in/asha",
    "javascript:alert(1)//linkedin.com/in/x",
  ])("rejects %j", (url) => {
    expect(isLinkedInUrl(url)).toBe(false);
  });

  it("validates inline and does not call the API with a bad link", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    render(<LinkedInForm />, { wrapper: Providers });
    const input = screen.getByLabelText("Your LinkedIn profile link");
    fireEvent.change(input, { target: { value: "http://example.com/me" } });
    fireEvent.click(screen.getByRole("button", { name: /Send for review/ }));
    await waitFor(() => expect(input).toHaveAttribute("aria-invalid", "true"));
    expect(screen.getByText(/like https:\/\/www.linkedin.com\/in\/your-name/)).toBeInTheDocument();
    expect(input).toHaveAttribute("aria-describedby", "linkedin-url-error");
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("explains refusals in plain words", () => {
    expect(
      submissionProblem(new ApiError(409, { code: "too_many_pending", message: "x" })),
    ).toMatch(/^You already have 3 submissions waiting for review\./);
    expect(submissionProblem(new NetworkError())).toMatch(/Check your connection/);
  });
});

describe("resume review", () => {
  it("catches an obviously wrong file before uploading", () => {
    expect(resumeFileProblem({ name: "cv.pdf", size: 1024 })).toBeNull();
    expect(resumeFileProblem({ name: "CV.DOCX", size: 5 * 1024 * 1024 })).toBeNull();
    expect(resumeFileProblem({ name: "cv.png", size: 1024 })).toMatch(/PDF or DOCX/);
    expect(resumeFileProblem({ name: "cv.pdf", size: 5 * 1024 * 1024 + 1 })).toMatch(/5 MB/);
    expect(resumeFileProblem({ name: "cv.pdf", size: 0 })).toMatch(/empty/);
  });

  it("explains each server refusal", () => {
    const refused = (status: number, code: string) =>
      new ApiError(status, { code, message: "raw" });
    expect(resumeProblem(refused(503, "storage_not_configured"))).toMatch(/not available yet/);
    expect(resumeProblem(refused(422, "file_type_not_allowed"))).toMatch(/PDF or DOCX/);
    expect(resumeProblem(refused(422, "file_size_not_allowed"))).toMatch(/5 MB/);
    expect(resumeProblem(refused(409, "too_many_pending"))).toMatch(/waiting for review/);
  });

  const submission = (over: Partial<Schemas["MySubmission"]>): Schemas["MySubmission"] => ({
    id: "s1",
    kind: "resume",
    status: "pending",
    file_name: "cv.pdf",
    url: null,
    course_id: null,
    course_title: null,
    feedback: null,
    reviewed_at: null,
    created_at: "2026-12-20T10:00:00Z",
    ...over,
  });

  it("lists submissions with status and feedback as plain text", () => {
    render(
      <SubmissionList
        emptyTitle="None"
        emptyDescription=""
        submissions={[
          submission({ id: "s1" }),
          submission({
            id: "s2",
            status: "reviewed",
            feedback: "Good start.\n<b>Add projects</b>",
            reviewed_at: "2026-12-21T10:00:00Z",
          }),
          submission({ id: "s3", kind: "linkedin", file_name: null, url: "javascript:alert(1)" }),
        ]}
      />,
    );
    expect(screen.getAllByText("Waiting for review")).toHaveLength(2);
    expect(screen.getByText("Reviewed")).toBeInTheDocument();
    // Markup in feedback is shown as text, not run.
    expect(screen.getByText(/<b>Add projects<\/b>/)).toBeInTheDocument();
    expect(document.querySelector("b")).toBeNull();
    // A stored address that is not https is never a link.
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("has an empty state", () => {
    render(
      <SubmissionList submissions={[]} emptyTitle="No resumes sent yet" emptyDescription="" />,
    );
    expect(screen.getByRole("heading", { name: "No resumes sent yet" })).toBeInTheDocument();
  });
});

describe("leaderboard", () => {
  const entry = (rank: number, name: string, isMe = false): Schemas["LeaderboardEntry"] => ({
    rank,
    display_name: name,
    is_me: isMe,
    score: 20 - rank,
    total: 20,
    time_seconds: 300 + rank,
  });

  it("highlights the caller's row", () => {
    render(
      <Ranking
        board={{
          quiz_id: "q",
          entries: [entry(1, "Priya"), entry(2, "Asha", true)],
          me: entry(2, "Asha", true),
        }}
      />,
    );
    const mine = screen.getByRole("row", { name: /Asha/ });
    expect(mine).toHaveAttribute("aria-current", "true");
    expect(within(mine).getByText("You")).toBeInTheDocument();
    expect(screen.getAllByRole("row")).toHaveLength(3);
  });

  it("adds the caller's own row when they are outside the top", () => {
    render(
      <Ranking
        board={{
          quiz_id: "q",
          entries: [entry(1, "Priya"), entry(2, "Ravi")],
          me: entry(14, "Asha", true),
        }}
      />,
    );
    const mine = screen.getByRole("row", { name: /Asha/ });
    expect(within(mine).getByText("14")).toBeInTheDocument();
    expect(screen.getByText(/outside the top 2/)).toBeInTheDocument();
  });

  it("has an empty state", () => {
    render(<Ranking board={{ quiz_id: "q", entries: [], me: null }} />);
    expect(screen.getByRole("heading", { name: "No results yet" })).toBeInTheDocument();
  });

  it("shows last week's toppers on home, and home is fine without them", () => {
    const toppers: Schemas["QuizToppers"][] = [
      {
        quiz_id: "q1",
        quiz_title: "Weekly quiz 12",
        course_id: "c1",
        course_title: "Spoken English",
        level: null,
        closed_at: "2026-12-20T12:30:00Z",
        toppers: [{ rank: 1, display_name: "Priya N.", score: 19, total: 20, time_seconds: 412 }],
      },
    ];
    const { rerender } = render(<StudentHome me={STUDENT} courses={COURSES} toppers={toppers} />);
    const region = screen.getByRole("region", { name: /Last week's toppers/ });
    expect(within(region).getByText("Priya N.")).toBeInTheDocument();
    expect(within(region).getByRole("link", { name: /Full leaderboard/ })).toHaveAttribute(
      "href",
      "/leaderboard?quiz=q1",
    );
    rerender(<StudentHome me={STUDENT} courses={COURSES} />);
    expect(screen.queryByRole("region", { name: /toppers/ })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
  });
});

describe("library", () => {
  const library: Schemas["Library"] = {
    sections: [
      {
        kind: "article",
        items: [
          {
            id: "1",
            title: "How to read faster",
            url: "https://example.com/read",
            author: "A. Writer",
            description: null,
          },
          {
            id: "2",
            title: "Old link",
            url: "http://example.com/old",
            author: null,
            description: null,
          },
        ],
      },
      { kind: "novel", items: [] },
    ],
  };

  it("opens https links in a new tab without handing over the opener, and nothing else as a link", () => {
    render(<LibraryView library={library} section="article" />);
    const link = screen.getByRole("link", { name: /How to read faster/ });
    expect(link).toHaveAttribute("href", "https://example.com/read");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByText("Old link").closest("a")).toBeNull();
    const tabs = screen.getByRole("navigation", { name: "Library sections" });
    expect(within(tabs).getAllByRole("link")).toHaveLength(4);
  });

  it("has an empty state per section", () => {
    render(<LibraryView library={library} section="novel" />);
    expect(screen.getByRole("heading", { name: /No novels/ })).toBeInTheDocument();
    render(<LibraryView library={library} section="youtube" />);
    expect(screen.getByRole("heading", { name: /No YouTube/ })).toBeInTheDocument();
  });

  it.each([
    ["https://example.com/a", "https://example.com/a"],
    ["http://example.com/a", null],
    ["javascript:alert(1)", null],
    ["//example.com/a", null],
    ["data:text/html,hi", null],
    ["", null],
    [null, null],
  ])("httpsUrl(%j) is %j", (input, expected) => {
    expect(httpsUrl(input)).toBe(expected);
  });

  it("renders a non-https address as plain text", () => {
    render(<ExternalLink href="javascript:alert(1)">Click</ExternalLink>);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByText("Click")).toBeInTheDocument();
  });
});

describe("formatting", () => {
  it("shows times in Indian time and durations in words", () => {
    expect(formatDateTime("2026-12-27T12:30:00Z")).toBe("27 Dec 2026, 6:00 pm");
    expect(formatDateTime(null)).toBe("—");
    expect(formatClock(245)).toBe("4:05");
    expect(formatClock(3729)).toBe("1:02:09");
    expect(formatClock(-3)).toBe("0:00");
    expect(formatDuration(45)).toBe("45 sec");
    expect(formatDuration(245)).toBe("4 min 5 sec");
    expect(formatDuration(3720)).toBe("1 hr 2 min");
  });
});
