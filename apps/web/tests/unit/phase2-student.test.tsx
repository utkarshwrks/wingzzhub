import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { studentNav } from "@/components/shell/nav";
import { GdHome } from "@/features/gd/gd-home";
import { GdSessionView } from "@/features/gd/gd-session";
import { gdProblem, pointProblem, sessionsLeft } from "@/features/gd/logic";
import { AttemptScreen } from "@/features/writing/attempt-screen";
import { Editor } from "@/features/writing/editor";
import {
  AI_REVIEW_NOTE,
  charLimit,
  clockOffset,
  countWords,
  formatClock,
  ppdtPhase,
  tabOf,
  writingProblem,
} from "@/features/writing/logic";
import { PpdtFlow } from "@/features/writing/ppdt-flow";
import { PromptList } from "@/features/writing/prompt-list";
import { ReviewView } from "@/features/writing/review-view";
import { ApiError, NetworkError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";

type Schemas = components["schemas"];

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  put: vi.fn(),
  router: { replace: vi.fn(), refresh: vi.fn(), push: vi.fn() },
}));
vi.mock("next/navigation", () => ({ useRouter: () => mocks.router }));
vi.mock("@/lib/api/client", () => ({
  api: {
    POST: (...args: unknown[]) => mocks.post(...args),
    PUT: (...args: unknown[]) => mocks.put(...args),
  },
  unwrap: (request: Promise<unknown>) => request,
}));

beforeEach(() => {
  mocks.post.mockReset();
  mocks.put.mockReset();
  mocks.router.refresh.mockReset();
  mocks.router.push.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

const NOW = "2026-12-28T10:00:00Z";
const at = (seconds: number) => new Date(Date.parse(NOW) + seconds * 1000).toISOString();
const clock: Schemas["PpdtClock"] = {
  starts_at: at(5),
  view_ends_at: at(35),
  notes_end_at: at(95),
  story_ends_at: at(335),
  grace_seconds: 10,
};

const review = (over: Partial<Schemas["WritingReview"]> = {}): Schemas["WritingReview"] => ({
  scores: {
    grammar: { score: 2, comment: "Watch verb agreement." },
    content: { score: 4, comment: "On topic." },
  },
  strengths: ["A clear stand."],
  improvements: [{ quote: "I thinks it are", problem: "Verb agreement.", better: "I think it is" }],
  vocabulary: [
    { word: "meticulous", part_of_speech: "adjective", meaning: "very careful", why: "Fits here." },
  ],
  summary: "A clear essay. <b>Fix</b> the verbs.",
  created_at: NOW,
  ...over,
});

const detail = (
  attempt: Partial<Schemas["WritingAttempt"]> = {},
  over: Partial<Schemas["WritingAttemptDetail"]> = {},
): Schemas["WritingAttemptDetail"] => ({
  attempt: {
    id: "att-1",
    prompt_id: "p-1",
    kind: "essay",
    status: "draft",
    body: "",
    characters: [],
    action: "",
    word_count: null,
    late: false,
    revision_of: null,
    picture_issued: false,
    clock: null,
    closes_at: null,
    started_at: NOW,
    saved_at: null,
    submitted_at: null,
    server_now: NOW,
    ...attempt,
  },
  prompt: {
    id: "p-1",
    kind: attempt.kind ?? "essay",
    title: "Phones in class",
    instructions: "Should phones be allowed?",
    min_words: 150,
    max_words: 300,
    time_limit_minutes: null,
    level: "basic",
    has_picture: false,
  },
  model_answer: null,
  review: null,
  revision_id: null,
  ai_review_available: true,
  min_review_words: 20,
  ...over,
});

const card = (over: Partial<Schemas["WritingPromptCard"]> = {}): Schemas["WritingPromptCard"] => ({
  id: "p-1",
  kind: "essay",
  title: "Phones in class",
  instructions: "Should phones be allowed?",
  min_words: 150,
  max_words: 300,
  time_limit_minutes: null,
  level: "basic",
  has_picture: false,
  attempt: null,
  ...over,
});

describe("writing logic", () => {
  it("counts words the way the server does and knows each kind's length limit", () => {
    expect(countWords("  one two\nthree   4 ")).toBe(4);
    expect(countWords("   ")).toBe(0);
    expect(charLimit("essay")).toBe(6000);
    expect(charLimit("ppdt")).toBe(2000);
  });

  it("reads the tab from the address and falls back to essays", () => {
    expect(tabOf("ppdt")).toBe("ppdt");
    expect(tabOf("mine")).toBe("mine");
    expect(tabOf("admin")).toBe("essay");
    expect(tabOf(["story", "ppdt"])).toBe("essay");
    expect(tabOf(undefined)).toBe("essay");
  });

  it("shows a countdown that never goes below zero", () => {
    expect(formatClock(125)).toBe("2:05");
    expect(formatClock(0.2)).toBe("0:01");
    expect(formatClock(-4)).toBe("0:00");
  });

  it("follows the server's clock through the PPDT steps", () => {
    const start = Date.parse(NOW);
    expect(ppdtPhase(clock, start)).toEqual({ phase: "waiting", left: 5 });
    expect(ppdtPhase(clock, start + 5_000)).toEqual({ phase: "viewing", left: 30 });
    expect(ppdtPhase(clock, start + 35_000)).toEqual({ phase: "notes", left: 60 });
    expect(ppdtPhase(clock, start + 95_000)).toEqual({ phase: "story", left: 240 });
    expect(ppdtPhase(clock, start + 335_000)).toEqual({ phase: "over", left: 0 });
    // A phone whose clock is two minutes fast still counts down honestly.
    expect(clockOffset(NOW, start + 120_000)).toBe(-120_000);
    expect(clockOffset("nonsense", start)).toBe(0);
  });

  it("explains refusals in plain words", () => {
    expect(writingProblem(new ApiError(503, { code: "ai_not_configured", message: "x" }))).toMatch(
      /coming soon/i,
    );
    expect(writingProblem(new ApiError(503, { code: "ai_busy", message: "x" }))).toMatch(/busy/);
    expect(
      writingProblem(new ApiError(429, { code: "ai_daily_limit", message: "Come back tomorrow." })),
    ).toBe("Come back tomorrow.");
    expect(writingProblem(new NetworkError())).toMatch(/offline/);
    expect(writingProblem(new Error("boom"))).toMatch(/did not go through/);
  });
});

describe("navigation", () => {
  const feature = (key: string, allowed = true): Schemas["FeatureState"] =>
    ({ key, title: key, mode: "enrolled", allowed }) as Schemas["FeatureState"];

  it("adds Writing and GD brainstorming to the menu, not to the phone tab bar", () => {
    const nav = studentNav([feature("writing"), feature("ppdt"), feature("gd_brainstorm", false)]);
    const writing = nav.find((item) => item.href === "/writing");
    const gd = nav.find((item) => item.href === "/gd");
    expect(writing).toMatchObject({ label: "Writing", state: "open" });
    expect(writing?.primary).toBeUndefined();
    expect(gd).toMatchObject({ label: "GD brainstorming", state: "locked" });
    expect(gd?.primary).toBeUndefined();
    // PPDT is a tab inside Writing: no menu entry of its own.
    expect(nav).toHaveLength(3);
  });
});

describe("ReviewView", () => {
  it("is labelled as written by AI, says it can be wrong, and shows text as text", () => {
    const { container } = render(<ReviewView review={review()} />);
    expect(screen.getByRole("heading", { name: /AI review/ })).toBeTruthy();
    expect(screen.getByText(AI_REVIEW_NOTE)).toBeTruthy();
    expect(AI_REVIEW_NOTE).toMatch(/can be wrong/);
    expect(screen.getByText("A clear essay. <b>Fix</b> the verbs.")).toBeTruthy();
    expect(container.querySelector("b")).toBeNull();
    // Scores in a fixed order, whatever order the reply had.
    const scores = screen.getAllByText(/\/ 5/).map((node) => node.parentElement?.textContent);
    expect(scores).toEqual(["4 / 5", "2 / 5"]);
    expect(screen.getByText("I thinks it are")).toBeTruthy();
    expect(screen.getByText("meticulous")).toBeTruthy();
  });
});

describe("PromptList", () => {
  it("starts an attempt on the server, then opens it", async () => {
    mocks.post.mockResolvedValueOnce(detail());
    render(<PromptList kind="essay" prompts={[card()]} />);
    fireEvent.click(screen.getByRole("button", { name: "Start: Phones in class" }));
    await waitFor(() => expect(mocks.router.push).toHaveBeenCalledWith("/writing/att-1"));
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/writing/prompts/{prompt_id}/attempt", {
      params: { path: { prompt_id: "p-1" } },
    });
  });

  it("explains the PPDT clock, links to work in progress and has an empty state", () => {
    const attempt = {
      id: "att-9",
      status: "submitted",
      submitted_at: NOW,
      has_review: true,
      revision_id: "att-10",
      revision_status: "draft",
    } as Schemas["WritingAttemptSummary"];
    const { unmount } = render(
      <PromptList kind="ppdt" prompts={[card({ kind: "ppdt", instructions: "", attempt })]} />,
    );
    expect(screen.getByText(/shown once/)).toBeTruthy();
    expect(screen.getByText("Revision in progress")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Continue/ }).getAttribute("href")).toBe(
      "/writing/att-10",
    );
    unmount();
    render(<PromptList kind="story" prompts={[]} />);
    expect(screen.getByText("No Story prompts yet")).toBeTruthy();
  });

  it("says why a start was refused", async () => {
    mocks.post.mockRejectedValueOnce(new ApiError(404, null));
    render(<PromptList kind="essay" prompts={[card()]} />);
    fireEvent.click(screen.getByRole("button", { name: "Start: Phones in class" }));
    expect(await screen.findByText("This is no longer available.")).toBeTruthy();
    expect(mocks.router.push).not.toHaveBeenCalled();
  });
});

describe("the editor", () => {
  it("saves a little after typing stops and submits what is on screen", async () => {
    vi.useFakeTimers();
    mocks.put.mockResolvedValue({ saved_at: NOW, server_now: NOW, closes_at: null });
    mocks.post.mockResolvedValue(detail({ status: "submitted" }));
    render(<Editor detail={detail()} />);
    const box = screen.getByLabelText("Your essay");
    fireEvent.change(box, { target: { value: "One" } });
    fireEvent.change(box, { target: { value: "One two" } });
    expect(mocks.put).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2600);
    });
    // One request with the newest text, not one per key.
    expect(mocks.put).toHaveBeenCalledTimes(1);
    expect(mocks.put.mock.calls[0]![1]).toMatchObject({ body: { body: "One two" } });
    expect(screen.getByText("Saved")).toBeTruthy();
    expect(screen.getByText(/2 words/)).toBeTruthy();
    vi.useRealTimers();

    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    // Nothing is sent until the student confirms that the text will be locked.
    expect(mocks.post).not.toHaveBeenCalled();
    expect(screen.getByText(/the text is locked and cannot be changed/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Yes, submit" }));
    await waitFor(() => expect(mocks.router.refresh).toHaveBeenCalled());
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/writing/attempts/{attempt_id}/submit", {
      params: { path: { attempt_id: "att-1" } },
      body: { body: "One two" },
    });
  });

  it("sends a timed essay by itself when the server's time runs out", async () => {
    vi.useFakeTimers({ now: Date.parse(NOW) });
    mocks.post.mockResolvedValue(detail({ status: "submitted" }));
    render(<Editor detail={detail({ closes_at: at(60), body: "Saved text" })} />);
    expect(screen.getByRole("timer").textContent).toMatch(/1:00 left/);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000);
    });
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.post.mock.calls[0]![1]).toMatchObject({ body: { body: "Saved text" } });
  });
});

describe("a submitted attempt", () => {
  const submitted = { status: "submitted", body: "My essay text.", word_count: 40 } as const;

  it("shows 'Coming soon' with no AI provider, and the writing all the same", () => {
    render(<AttemptScreen detail={detail(submitted, { ai_review_available: false })} />);
    expect(screen.getByText("My essay text.")).toBeTruthy();
    expect(screen.getByText("Coming soon")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /AI review/ })).toBeNull();
  });

  it("asks for the review once and offers a revision only after it", async () => {
    mocks.post.mockResolvedValueOnce(review());
    const { rerender } = render(
      <AttemptScreen detail={detail(submitted, { model_answer: "A model answer." })} />,
    );
    expect(screen.getByText("A model answer.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Write one revision" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Get my AI review" }));
    await waitFor(() => expect(mocks.router.refresh).toHaveBeenCalled());
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/writing/attempts/{attempt_id}/review", {
      params: { path: { attempt_id: "att-1" } },
    });

    rerender(<AttemptScreen detail={detail(submitted, { review: review() })} />);
    expect(screen.getByText(AI_REVIEW_NOTE)).toBeTruthy();
    mocks.post.mockResolvedValueOnce(detail({ id: "att-2", revision_of: "att-1" }));
    fireEvent.click(screen.getByRole("button", { name: "Write one revision" }));
    await waitFor(() => expect(mocks.router.push).toHaveBeenCalledWith("/writing/att-2"));
  });

  it("explains a refused review and a text too short to review", async () => {
    mocks.post.mockRejectedValueOnce(
      new ApiError(429, { code: "ai_daily_limit", message: "You have used today's AI reviews." }),
    );
    const { unmount } = render(<AttemptScreen detail={detail(submitted)} />);
    fireEvent.click(screen.getByRole("button", { name: "Get my AI review" }));
    expect(await screen.findByText("You have used today's AI reviews.")).toBeTruthy();
    unmount();
    render(<AttemptScreen detail={detail({ ...submitted, word_count: 5 })} />);
    expect(screen.getByText(/at least 20 words/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Get my AI review" })).toBeNull();
  });

  it("says when the time ran out and shows PPDT notes", () => {
    render(
      <AttemptScreen
        detail={detail({
          ...submitted,
          kind: "ppdt",
          late: true,
          characters: [{ sex: "male", age: 20, mood: "positive" }],
          action: "Mending a cycle.",
        })}
      />,
    );
    expect(screen.getByText(/Time ran out/)).toBeTruthy();
    expect(screen.getByText("male, about 20 years, mood positive")).toBeTruthy();
    expect(screen.getByText("Action: Mending a cycle.")).toBeTruthy();
  });
});

describe("the PPDT flow", () => {
  const ppdt = (over: Partial<Schemas["WritingAttempt"]> = {}) => detail({ kind: "ppdt", ...over });

  it("shows nothing of the picture until the server releases it, then follows the clock", async () => {
    vi.useFakeTimers({ now: Date.parse(NOW) });
    mocks.post.mockResolvedValueOnce({
      url: "/api/v1/writing/media?token=abc.def",
      expires_at: at(45),
      server_now: NOW,
      clock,
    });
    mocks.put.mockResolvedValue({ saved_at: NOW, server_now: NOW, closes_at: clock.story_ends_at });
    render(<PpdtFlow detail={ppdt()} />);
    expect(screen.getByText(/It is shown once/)).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Show the picture and start" }));
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/writing/attempts/{attempt_id}/picture", {
      params: { path: { attempt_id: "att-1" } },
    });
    expect(screen.getByRole("timer").textContent).toMatch(/appears in/);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    expect(screen.getByRole("timer").textContent).toMatch(/Look at the picture/);
    expect(screen.getByAltText("The picture for this test").getAttribute("src")).toBe(
      "/api/v1/writing/media?token=abc.def",
    );

    // After 30 seconds the picture is gone from the page.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(document.querySelector("img")).toBeNull();
    fireEvent.change(screen.getByLabelText("How many characters did you see?"), {
      target: { value: "2" },
    });
    expect(screen.getAllByRole("group")).toHaveLength(2);
    fireEvent.change(screen.getByLabelText("What is happening?"), {
      target: { value: "Two friends mend a cycle." },
    });

    // The story step, then the end: the server is sent what is on screen, once.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(mocks.put).toHaveBeenCalled();
    expect(mocks.put.mock.calls.at(-1)![1]).toMatchObject({
      body: { action: "Two friends mend a cycle.", characters: [{}, {}] },
    });
    fireEvent.change(screen.getByLabelText("Your story"), { target: { value: "They fixed it." } });
    mocks.post.mockResolvedValueOnce(detail({ status: "submitted" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(241_000);
    });
    const submits = mocks.post.mock.calls.filter((call) => String(call[0]).endsWith("/submit"));
    expect(submits).toHaveLength(1);
    expect(submits[0]![1]).toMatchObject({ body: { body: "They fixed it." } });
    expect(mocks.router.refresh).toHaveBeenCalled();
  });

  it("never turns a link from somewhere else into an image", async () => {
    vi.useFakeTimers({ now: Date.parse(NOW) });
    mocks.post.mockResolvedValueOnce({
      url: "https://evil.example/picture.png",
      expires_at: at(45),
      server_now: NOW,
      clock,
    });
    render(<PpdtFlow detail={ppdt()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Show the picture and start" }));
      await vi.advanceTimersByTimeAsync(6_000);
    });
    expect(document.querySelector("img")).toBeNull();
  });

  it("after a refresh the picture is not shown again and the clock carries on", () => {
    vi.useFakeTimers({ now: Date.parse(NOW) + 40_000 });
    render(<PpdtFlow detail={ppdt({ picture_issued: true, clock, server_now: at(40) })} />);
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByRole("timer").textContent).toMatch(/Note what you saw: 0:55/);
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("is fetched only for a PPDT attempt", async () => {
    render(<AttemptScreen detail={ppdt()} />);
    expect(await screen.findByText(/It is shown once/)).toBeTruthy();
    expect(screen.queryByLabelText("Your essay")).toBeNull();
  });
});

describe("GD brainstorming", () => {
  const POINT =
    "The gig economy gives flexible work to students, but companies must provide insurance.";
  const topics = (over: Partial<Schemas["BrainstormTopicPage"]> = {}) =>
    ({
      items: [
        { id: "t-1", title: "Gig economy", category: "Economy", background: "", this_week: true },
      ],
      page: { total: 1, limit: 20, offset: 0 },
      sessions_this_week: 0,
      weekly_limit: 2,
      bot_available: true,
      ...over,
    }) as Schemas["BrainstormTopicPage"];
  const gdReview = (over: Partial<Schemas["GdReview"]> = {}): Schemas["GdReview"] => ({
    kind: "full",
    validity: { score: 3, reasons: ["Logical."] },
    effectiveness: { score: 4, reasons: ["Clear."] },
    check_these: ["Over 50 million depend on it"],
    strengths: ["A clear stand."],
    missed_angles: [{ side: "against", point: "Income changes week to week." }],
    counter_arguments: ["Flexibility can mean no guarantee."],
    opening_line: "Freedom without security is fragile.",
    follow_up_question: "Who should pay for insurance?",
    improved: [],
    still_missing: [],
    next_step: null,
    ...over,
  });
  const session = (over: Partial<Schemas["GdSession"]> = {}): Schemas["GdSession"] => ({
    id: "s-1",
    topic_id: "t-1",
    topic_title: "Gig economy",
    created_at: NOW,
    turns: [{ turn_no: 1, point: POINT, review: gdReview(), created_at: NOW, reviewed_at: NOW }],
    max_turns: 3,
    can_continue: true,
    review_pending: false,
    ...over,
  });

  it("checks the length before sending and counts the week's sessions", () => {
    expect(pointProblem("too short")).toMatch(/at least 50/);
    expect(pointProblem("x".repeat(2001))).toMatch(/under/);
    expect(pointProblem(POINT)).toBeNull();
    expect(sessionsLeft({ sessions_this_week: 3, weekly_limit: 2 })).toBe(0);
    expect(gdProblem(new ApiError(503, { code: "ai_busy", message: "x" }))).toMatch(
      /Nothing was used/,
    );
    expect(
      gdProblem(new ApiError(429, { code: "gd_weekly_limit", message: "Used up this week." })),
    ).toBe("Used up this week.");
  });

  it("shows the bot as coming soon, or the week as used up, without a way to send", () => {
    const { unmount } = render(
      <GdHome page={topics({ bot_available: false })} initialTopic={null} />,
    );
    expect(screen.getByText("The bot is coming soon")).toBeTruthy();
    expect(screen.getByText("This week")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: /Brainstorm with the bot/ }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    unmount();
    render(<GdHome page={topics({ sessions_this_week: 2 })} initialTopic="t-1" />);
    expect(screen.getByText(/used this week's 2 brainstorming sessions/)).toBeTruthy();
  });

  it("sends a point of view only when it is long enough, then opens the session", async () => {
    mocks.post.mockResolvedValueOnce(session());
    render(<GdHome page={topics()} initialTopic="t-1" />);
    expect(screen.getByText(/can be wrong/)).toBeTruthy();
    const box = screen.getByLabelText("Your point of view");
    fireEvent.change(box, { target: { value: "Too short." } });
    fireEvent.click(screen.getByRole("button", { name: "Send to the bot" }));
    expect(await screen.findByText(/at least 50 characters/)).toBeTruthy();
    expect(mocks.post).not.toHaveBeenCalled();

    fireEvent.change(box, { target: { value: POINT } });
    fireEvent.click(screen.getByRole("button", { name: "Send to the bot" }));
    await waitFor(() => expect(mocks.router.push).toHaveBeenCalledWith("/gd/s-1"));
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/gd/sessions", {
      params: { header: { "Idempotency-Key": expect.stringMatching(/^[0-9a-f-]{36}$/) } },
      body: { topic_id: "t-1", point: POINT },
    });
  });

  it("keeps the text and says what happened when the bot is busy", async () => {
    mocks.post.mockRejectedValueOnce(new ApiError(503, { code: "ai_busy", message: "x" }));
    render(<GdHome page={topics()} initialTopic="t-1" />);
    const box = screen.getByLabelText("Your point of view") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: POINT } });
    fireEvent.click(screen.getByRole("button", { name: "Send to the bot" }));
    expect(await screen.findByText(/The bot is busy/)).toBeTruthy();
    expect(box.value).toBe(POINT);
    // Sending the same words again reuses the key; changed words get a new one.
    const keyOf = (call: number) =>
      (mocks.post.mock.calls[call]![1] as { params: { header: Record<string, string> } }).params
        .header["Idempotency-Key"];
    mocks.post.mockRejectedValueOnce(new ApiError(503, { code: "ai_busy", message: "x" }));
    fireEvent.click(screen.getByRole("button", { name: "Send to the bot" }));
    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(2));
    expect(keyOf(1)).toBe(keyOf(0));
    mocks.post.mockRejectedValueOnce(new ApiError(503, { code: "ai_busy", message: "x" }));
    await waitFor(() => expect(box.readOnly).toBe(false));
    fireEvent.change(box, { target: { value: `${POINT} And more.` } });
    fireEvent.click(screen.getByRole("button", { name: "Send to the bot" }));
    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(3));
    expect(keyOf(2)).not.toBe(keyOf(0));
  });

  it("shows each review as written by AI with unsupported claims under 'Check this'", async () => {
    mocks.post.mockResolvedValueOnce(session());
    render(<GdSessionView session={session()} />);
    expect(screen.getByText(POINT)).toBeTruthy();
    expect(screen.getByText("Written by AI")).toBeTruthy();
    expect(screen.getByText("Check this")).toBeTruthy();
    expect(screen.getByText("Over 50 million depend on it")).toBeTruthy();
    expect(screen.getByText("Against")).toBeTruthy();
    expect(screen.getByText("Who should pay for insurance?")).toBeTruthy();
    expect(screen.getByText(/2 of 2 turns left/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Your answer or revised point of view"), {
      target: { value: POINT },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send to the bot" }));
    await waitFor(() => expect(mocks.router.refresh).toHaveBeenCalled());
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/gd/sessions/{session_id}/turns", {
      params: {
        path: { session_id: "s-1" },
        header: { "Idempotency-Key": expect.stringMatching(/^[0-9a-f-]{36}$/) },
      },
      body: { point: POINT },
    });
  });

  it("closes the session after the last turn", () => {
    render(
      <GdSessionView
        session={session({
          can_continue: false,
          turns: [
            { turn_no: 1, point: POINT, review: gdReview(), created_at: NOW, reviewed_at: NOW },
            {
              turn_no: 2,
              point: POINT,
              review: gdReview({
                kind: "follow_up",
                check_these: [],
                strengths: [],
                missed_angles: [],
                counter_arguments: [],
                opening_line: null,
                follow_up_question: null,
                improved: ["You answer directly."],
                still_missing: ["An example."],
                next_step: "Say it in a minute.",
              }),
              created_at: NOW,
              reviewed_at: NOW,
            },
          ],
        })}
      />,
    );
    expect(screen.getByText("You answer directly.")).toBeTruthy();
    expect(screen.getByText("Say it in a minute.")).toBeTruthy();
    expect(screen.getByText(/This session is complete/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send to the bot" })).toBeNull();
  });
});
