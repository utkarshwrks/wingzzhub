import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import QuizRunner from "@/features/quiz/quiz-runner";
import { ApiError, NetworkError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";

const mocks = vi.hoisted(() => ({
  put: vi.fn(),
  post: vi.fn(),
  router: { replace: vi.fn(), refresh: vi.fn(), push: vi.fn() },
}));

vi.mock("next/navigation", () => ({ useRouter: () => mocks.router }));
// The real client talks to the network; here each call is a spy, and `unwrap`
// passes the spy's answer (or its ApiError) straight through.
vi.mock("@/lib/api/client", () => ({
  api: {
    PUT: (...args: unknown[]) => mocks.put(...args),
    POST: (...args: unknown[]) => mocks.post(...args),
  },
  unwrap: (request: Promise<unknown>) => request,
}));

const attempt = (
  over: Partial<components["schemas"]["QuizAttempt"]> = {},
): components["schemas"]["QuizAttempt"] => ({
  attempt_id: "att-1",
  quiz_id: "quiz-1",
  title: "Weekly quiz",
  duration_minutes: 10,
  started_at: "2026-12-20T10:00:00Z",
  deadline_at: "2026-12-20T10:10:00Z",
  server_time: "2026-12-20T10:00:00Z",
  remaining_seconds: 600,
  is_new: true,
  submitted: false,
  result: null,
  questions: [
    { id: "q1", position: 1, prompt: "Pick the noun", options: ["run", "table"] },
    { id: "q2", position: 2, prompt: "Pick the verb", options: ["jump", "blue"] },
  ],
  answers: [],
  ...over,
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <ToastProvider>{children}</ToastProvider>
);
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const submitCalls = () =>
  mocks.post.mock.calls.filter(([path]) => String(path).endsWith("/submit"));

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date"],
  });
  mocks.put.mockReset().mockResolvedValue({ remaining_seconds: 590 });
  mocks.post.mockReset().mockResolvedValue({});
  mocks.router.replace.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("QuizRunner", () => {
  it("resumes with the saved answers and saves each new choice as it is made", async () => {
    render(
      <QuizRunner attempt={attempt({ answers: [{ question_id: "q1", selected_index: 1 }] })} />,
      { wrapper },
    );
    expect(screen.getByRole("timer")).toHaveTextContent("10:00");
    expect(screen.getByRole("radio", { name: "table" })).toBeChecked();
    expect(screen.getByText("1 of 2 answered")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Question 2, not answered" }));
    fireEvent.click(screen.getByRole("radio", { name: "jump" }));
    await tick(0);
    expect(mocks.put).toHaveBeenCalledTimes(1);
    expect(mocks.put.mock.calls[0]![1]).toMatchObject({
      params: { path: { attempt_id: "att-1", question_id: "q2" } },
      body: { selected_index: 0 },
    });
    expect(screen.getByText("All answers saved")).toBeInTheDocument();
    expect(screen.getByText("2 of 2 answered")).toBeInTheDocument();
    // The countdown now follows the server's answer (590 s), not our own guess.
    await tick(1_000);
    expect(screen.getByRole("timer")).toHaveTextContent("9:49");
  });

  it("keeps an answer through a dropped connection and says so", async () => {
    mocks.put.mockRejectedValueOnce(new NetworkError());
    render(<QuizRunner attempt={attempt()} />, { wrapper });
    fireEvent.click(screen.getByRole("radio", { name: "run" }));
    await tick(0);
    expect(screen.getByText(/1 answer not saved yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry now" }));
    await tick(0);
    expect(mocks.put).toHaveBeenCalledTimes(2);
    expect(screen.getByText("All answers saved")).toBeInTheDocument();
  });

  it("submits by itself when the time runs out, once, and goes to the result", async () => {
    render(<QuizRunner attempt={attempt({ remaining_seconds: 3 })} />, { wrapper });
    await tick(2_500);
    expect(submitCalls()).toHaveLength(0);
    await tick(1_000);
    expect(submitCalls()).toHaveLength(1);
    expect(mocks.router.replace).toHaveBeenCalledWith("/quizzes/quiz-1/result");
    // No more answers are taken once time is up.
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    await tick(5_000);
    expect(submitCalls()).toHaveLength(1);
  });

  it("keeps trying to submit when the connection is down at time-up", async () => {
    mocks.post.mockRejectedValueOnce(new NetworkError()).mockResolvedValue({});
    render(<QuizRunner attempt={attempt({ remaining_seconds: 1 })} />, { wrapper });
    await tick(1_250);
    expect(submitCalls()).toHaveLength(1);
    expect(mocks.router.replace).not.toHaveBeenCalled();
    await tick(1_000);
    expect(submitCalls()).toHaveLength(2);
    expect(mocks.router.replace).toHaveBeenCalledWith("/quizzes/quiz-1/result");
  });

  it("asks before a manual submit and states how many are unanswered", async () => {
    render(<QuizRunner attempt={attempt()} />, { wrapper });
    fireEvent.click(screen.getByRole("radio", { name: "table" }));
    await tick(0);
    fireEvent.click(screen.getByRole("button", { name: "Submit quiz" }));
    const dialog = screen.getByRole("dialog", { name: "Submit your quiz?" });
    expect(within(dialog).getByText(/1 question is not answered/)).toBeInTheDocument();
    expect(submitCalls()).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Submit" }));
    await tick(0);
    expect(submitCalls()).toHaveLength(1);
    expect(mocks.router.replace).toHaveBeenCalledWith("/quizzes/quiz-1/result");
  });

  it("hands in when the server says time is over on a save", async () => {
    mocks.put.mockRejectedValueOnce(
      new ApiError(409, { code: "time_over", message: "Time is over for this quiz." }),
    );
    render(<QuizRunner attempt={attempt()} />, { wrapper });
    fireEvent.click(screen.getByRole("radio", { name: "run" }));
    await tick(0);
    expect(submitCalls()).toHaveLength(1);
    expect(mocks.router.replace).toHaveBeenCalledWith("/quizzes/quiz-1/result");
  });

  it("goes to the result when the attempt was already submitted elsewhere", async () => {
    mocks.put.mockRejectedValueOnce(
      new ApiError(409, { code: "attempt_submitted", message: "Already submitted." }),
    );
    render(<QuizRunner attempt={attempt()} />, { wrapper });
    fireEvent.click(screen.getByRole("radio", { name: "run" }));
    await tick(0);
    expect(submitCalls()).toHaveLength(0);
    expect(mocks.router.replace).toHaveBeenCalledWith("/quizzes/quiz-1/result");
  });
});
