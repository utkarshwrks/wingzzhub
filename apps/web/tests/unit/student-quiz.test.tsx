import { act, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AnswerSaver, type SaveSnapshot } from "@/features/quiz/answer-saver";
import { deadlineFrom, secondsLeft, useCountdown } from "@/features/quiz/clock";
import { QuizList } from "@/features/quiz/quiz-list";
import { QuizReviewView } from "@/features/quiz/quiz-review";
import { ApiError, NetworkError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";

type QuizListItem = components["schemas"]["QuizListItem"];
type QuizReview = components["schemas"]["QuizReview"];

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("quiz countdown", () => {
  it("counts whole seconds up, so zero means the time is really over", () => {
    const deadline = deadlineFrom(90, 5_000);
    expect(secondsLeft(deadline, 5_000)).toBe(90);
    expect(secondsLeft(deadline, 5_001)).toBe(90);
    expect(secondsLeft(deadline, 94_999)).toBe(1);
    expect(secondsLeft(deadline, 95_000)).toBe(0);
    expect(secondsLeft(deadline, 999_999)).toBe(0);
  });

  function setup(remainingSeconds: number) {
    let clock = 1_000;
    const onExpire = vi.fn();
    const onWarn = vi.fn();
    const now = () => clock;
    const hook = renderHook(() => useCountdown({ remainingSeconds, onExpire, onWarn, now }));
    const advance = (ms: number) =>
      act(() => {
        clock += ms;
        vi.advanceTimersByTime(250);
      });
    return { hook, onExpire, onWarn, advance };
  }

  it("follows the monotonic clock it is given, not the wall clock", () => {
    const { hook, advance, onExpire } = setup(120);
    expect(hook.result.current.secondsLeft).toBe(120);
    // The wall clock jumping by a day changes nothing.
    vi.setSystemTime(Date.now() + 86_400_000);
    advance(10_000);
    expect(hook.result.current.secondsLeft).toBe(110);
    expect(onExpire).not.toHaveBeenCalled();
  });

  it("warns once at one minute and submits once at zero", () => {
    const { hook, advance, onExpire, onWarn } = setup(62);
    advance(1_000);
    expect(onWarn).not.toHaveBeenCalled();
    advance(1_000);
    expect(onWarn).toHaveBeenCalledTimes(1);
    advance(30_000);
    expect(onWarn).toHaveBeenCalledTimes(1);
    expect(onExpire).not.toHaveBeenCalled();
    advance(30_000);
    expect(hook.result.current.secondsLeft).toBe(0);
    expect(onExpire).toHaveBeenCalledTimes(1);
    advance(5_000);
    advance(5_000);
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it("is corrected by the seconds left that the server sends back", () => {
    const { hook, advance, onExpire } = setup(300);
    advance(10_000);
    expect(hook.result.current.secondsLeft).toBe(290);
    // The server says less time is left than we thought.
    act(() => hook.result.current.sync(20));
    advance(0);
    expect(hook.result.current.secondsLeft).toBe(20);
    advance(20_000);
    expect(onExpire).toHaveBeenCalledTimes(1);
  });
});

describe("answer autosave", () => {
  function setup(
    save: (id: string, index: number | null) => Promise<{ remaining_seconds: number }>,
  ) {
    const snapshots: SaveSnapshot[] = [];
    const onSynced = vi.fn();
    const onFatal = vi.fn();
    const saver = new AnswerSaver({
      save,
      onChange: (s) => snapshots.push(s),
      onSynced,
      onFatal,
      retryDelayMs: () => 1_000,
    });
    const last = () => snapshots[snapshots.length - 1]!;
    return { saver, last, onSynced, onFatal };
  }

  it("saves an answer and passes on the server's time left", async () => {
    const save = vi.fn().mockResolvedValue({ remaining_seconds: 512 });
    const { saver, last, onSynced } = setup(save);
    saver.set("q1", 2);
    expect(last()).toMatchObject({ unsaved: 1, failing: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledWith("q1", 2);
    expect(last()).toMatchObject({ unsaved: 0, failing: false });
    expect(onSynced).toHaveBeenCalledWith(512);
  });

  it("keeps an answer through network failures and retries until it is saved", async () => {
    const save = vi
      .fn()
      .mockRejectedValueOnce(new NetworkError())
      .mockRejectedValueOnce(new ApiError(503, null))
      .mockResolvedValue({ remaining_seconds: 100 });
    const { saver, last, onFatal } = setup(save);
    saver.set("q1", 0);
    await vi.advanceTimersByTimeAsync(0);
    expect(last()).toMatchObject({ unsaved: 1, failing: true, questionIds: ["q1"] });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(save).toHaveBeenCalledTimes(2);
    expect(last().unsaved).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(save).toHaveBeenCalledTimes(3);
    expect(last()).toMatchObject({ unsaved: 0, failing: false });
    expect(onFatal).not.toHaveBeenCalled();
  });

  it("sends only the latest choice when the student changes their mind while offline", async () => {
    const save = vi
      .fn()
      .mockRejectedValueOnce(new NetworkError())
      .mockResolvedValue({ remaining_seconds: 100 });
    const { saver, last } = setup(save);
    saver.set("q1", 0);
    await vi.advanceTimersByTimeAsync(0);
    saver.set("q1", 3);
    saver.set("q2", null);
    saver.retryNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(save.mock.calls).toEqual([
      ["q1", 0],
      ["q1", 3],
      ["q2", null],
    ]);
    expect(last().unsaved).toBe(0);
  });

  it("does not mark an answer saved if it changed while its save was in flight", async () => {
    let release: (value: { remaining_seconds: number }) => void = () => {};
    const save = vi
      .fn()
      .mockImplementationOnce(() => new Promise((resolve) => (release = resolve)))
      .mockResolvedValue({ remaining_seconds: 100 });
    const { saver, last } = setup(save);
    saver.set("q1", 0);
    saver.set("q1", 1);
    release({ remaining_seconds: 100 });
    await vi.advanceTimersByTimeAsync(0);
    expect(save.mock.calls).toEqual([
      ["q1", 0],
      ["q1", 1],
    ]);
    expect(last().unsaved).toBe(0);
  });

  it("stops and reports when the server says time is over", async () => {
    const error = new ApiError(409, { code: "time_over", message: "Time is over for this quiz." });
    const save = vi.fn().mockRejectedValue(error);
    const { saver, onFatal } = setup(save);
    saver.set("q1", 0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(onFatal).toHaveBeenCalledWith(error);
    saver.set("q2", 1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("settle waits for the queue, and gives up after the timeout when offline", async () => {
    const save = vi.fn().mockRejectedValue(new NetworkError());
    const { saver } = setup(save);
    saver.set("q1", 0);
    const offline = saver.settle(3_000);
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(offline).resolves.toBe(false);

    save.mockResolvedValue({ remaining_seconds: 9 });
    const online = saver.settle(3_000);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(online).resolves.toBe(true);
    await expect(saver.settle(10)).resolves.toBe(true);
  });
});

const review = (over: Partial<QuizReview> = {}): QuizReview => ({
  attempt_id: "a",
  quiz_id: "q",
  title: "Weekly quiz",
  score: 1,
  total: 2,
  time_seconds: 125,
  submitted_at: "2026-12-20T10:00:00Z",
  auto_submitted: false,
  key_available: false,
  key_available_at: "2026-12-27T12:30:00Z",
  items: [
    {
      question_id: "q1",
      position: 1,
      prompt: "Pick the noun",
      options: ["run", "table", "quickly"],
      selected_index: 1,
      is_correct: true,
      correct_index: null,
      explanation: null,
    },
    {
      question_id: "q2",
      position: 2,
      prompt: "Pick the verb",
      options: ["jump", "blue", "chair"],
      selected_index: 2,
      is_correct: false,
      correct_index: null,
      explanation: null,
    },
  ],
  ...over,
});

describe("quiz review", () => {
  it("before the quiz closes: shows right and wrong, no key, and says when it comes", () => {
    render(<QuizReviewView review={review()} />);
    expect(screen.getByText("1")).toBeInTheDocument();
    expect(screen.getByText("2 min 5 sec")).toBeInTheDocument();
    expect(screen.getByText("Correct")).toBeInTheDocument();
    expect(screen.getByText("Wrong")).toBeInTheDocument();
    expect(screen.queryByText("Correct answer")).not.toBeInTheDocument();
    expect(screen.queryByText(/Explanation/)).not.toBeInTheDocument();
    expect(
      screen.getByText(/shown here when the quiz closes, on 27 Dec 2026, 6:00 pm/),
    ).toBeInTheDocument();
  });

  it("while right/wrong is held back: shows score and own choices only, with no verdict", () => {
    const base = review();
    const held = { ...base, items: base.items.map((item) => ({ ...item, is_correct: null })) };
    render(<QuizReviewView review={held} />);
    expect(screen.getByText("1")).toBeInTheDocument();
    expect(screen.getAllByText("Your answer")).toHaveLength(2);
    expect(screen.getAllByText("Answered")).toHaveLength(2);
    expect(screen.queryByText("Correct")).not.toBeInTheDocument();
    expect(screen.queryByText("Wrong")).not.toBeInTheDocument();
    expect(screen.queryByText("Correct answer")).not.toBeInTheDocument();
    // Neither the "right" nor the "wrong" colour is used for the chosen option.
    const chosen = screen.getAllByText("Your answer").map((label) => label.closest("li")!);
    for (const option of chosen) {
      expect(option.className).not.toMatch(/success|danger/);
    }
    expect(
      screen.getByText(/Which answers were right.*shown here when the quiz closes, on 27 Dec 2026/),
    ).toBeInTheDocument();
  });

  it("never marks a correct answer while the key is not available, even if one is present", () => {
    const leaked = review();
    leaked.items[1] = { ...leaked.items[1]!, correct_index: 0, explanation: "Jump is an action." };
    render(<QuizReviewView review={leaked} />);
    expect(screen.queryByText("Correct answer")).not.toBeInTheDocument();
    expect(screen.queryByText(/Jump is an action/)).not.toBeInTheDocument();
  });

  it("after the quiz closes: marks the correct answer and shows the explanation", () => {
    const open = review({ key_available: true });
    open.items[1] = { ...open.items[1]!, correct_index: 0, explanation: "Jump is an action." };
    render(<QuizReviewView review={open} />);
    const wrong = screen.getByText("Pick the verb").closest("li")!;
    expect(within(wrong).getByText("Correct answer")).toBeInTheDocument();
    expect(within(wrong).getByText("Your answer")).toBeInTheDocument();
    expect(within(wrong).getByText(/Jump is an action/)).toBeInTheDocument();
    expect(screen.queryByText(/Correct answers come later/)).not.toBeInTheDocument();
  });

  it("says when the quiz was handed in automatically and when a question was skipped", () => {
    const auto = review({ auto_submitted: true });
    auto.items[0] = { ...auto.items[0]!, selected_index: null, is_correct: false };
    render(<QuizReviewView review={auto} />);
    expect(screen.getByText(/Time ran out/)).toBeInTheDocument();
    expect(screen.getByText("Not answered")).toBeInTheDocument();
  });
});

const quiz = (status: QuizListItem["status"], over: Partial<QuizListItem> = {}): QuizListItem => ({
  id: `id-${status}`,
  title: `Quiz ${status}`,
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
  ...over,
});

describe("quiz list", () => {
  it("has an empty state", () => {
    render(<QuizList quizzes={[]} />);
    expect(screen.getByRole("heading", { name: "No quizzes yet" })).toBeInTheDocument();
  });

  it("gives each status the one action that fits it", () => {
    render(
      <QuizList
        quizzes={[
          quiz("upcoming"),
          quiz("live"),
          quiz("in_progress", { remaining_seconds: 300 }),
          quiz("submitted", { score: 12, total: 15, time_seconds: 600, submitted_at: "x" }),
          quiz("time_over"),
          quiz("closed"),
        ]}
      />,
    );
    expect(screen.getByRole("link", { name: /Start quiz/ })).toHaveAttribute(
      "href",
      "/quizzes/id-live",
    );
    expect(screen.getByRole("link", { name: /Continue quiz/ })).toHaveAttribute(
      "href",
      "/quizzes/id-in_progress",
    );
    const results = screen.getAllByRole("link", { name: /View result/ });
    expect(results.map((a) => a.getAttribute("href"))).toEqual([
      "/quizzes/id-submitted/result",
      "/quizzes/id-time_over/result",
    ]);
    expect(screen.getByText("12 / 15")).toBeInTheDocument();
    expect(screen.getByText(/Opens 20 Dec 2026, 10:00 am/)).toBeInTheDocument();
    expect(screen.getByText(/closed before you started/)).toBeInTheDocument();
    // Upcoming and closed quizzes offer no way in.
    expect(screen.getAllByRole("link")).toHaveLength(4);
  });
});
