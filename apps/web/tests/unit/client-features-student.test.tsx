import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { studentNav } from "@/components/shell/nav";
import { hrefWith, oneOf, pageParam } from "@/features/corners/filters";
import { FunFactGame } from "@/features/fun-fact/fun-fact-game";
import { answersToSend, canPlay, gameTitle, pointsLine } from "@/features/fun-fact/games";
import { weekHref, weekLabel, weekParam } from "@/features/notice-board/week";
import { answeredCount, initialAnswers, moved, percent } from "@/features/practice/answers";
import { PracticePlayer } from "@/features/practice/practice-player";
import { ApiError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";
import { isMbaFileLink } from "@/lib/security";

type Schemas = components["schemas"];

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  router: { replace: vi.fn(), refresh: vi.fn(), push: vi.fn() },
}));
vi.mock("next/navigation", () => ({ useRouter: () => mocks.router }));
vi.mock("@/lib/api/client", () => ({
  api: { POST: (...args: unknown[]) => mocks.post(...args) },
  unwrap: (request: Promise<unknown>) => request,
}));

beforeEach(() => {
  mocks.post.mockReset();
  mocks.router.refresh.mockReset();
  window.scrollTo = vi.fn();
});

const attempt = (over: Partial<Schemas["PracticeAttempt"]> = {}): Schemas["PracticeAttempt"] => ({
  attempt_id: "att-1",
  set_id: "set-1",
  kind: "rc",
  track: "general",
  title: "The slow city",
  level: "basic",
  passage: "Cities are slowing down.",
  source_credit: null,
  time_limit_minutes: null,
  started_at: "2026-12-21T10:00:00Z",
  deadline_at: null,
  remaining_seconds: null,
  is_new: true,
  questions: [
    {
      id: "q1",
      position: 1,
      prompt: "What is slowing?",
      options: ["Cities", "Cars", "Rain", "Time"],
    },
    { id: "q2", position: 2, prompt: "Why?", options: ["Choice", "Law", "Chance", "Cost"] },
  ],
  ...over,
});

describe("practice answers", () => {
  it("starts a parajumble in the order the server showed and a reading set empty", () => {
    const jumble = attempt({
      kind: "parajumble",
      passage: null,
      questions: [{ id: "p1", position: 1, prompt: "", options: ["b", "a", "c", "d"] }],
    });
    expect(initialAnswers(jumble)).toEqual({ p1: [0, 1, 2, 3] });
    expect(initialAnswers(attempt())).toEqual({});
    expect(answeredCount(attempt(), { q2: 0 })).toBe(1);
  });

  it("moves a sentence one place and stays inside the list", () => {
    expect(moved([0, 1, 2], 1, -1)).toEqual([1, 0, 2]);
    expect(moved([0, 1, 2], 1, 1)).toEqual([0, 2, 1]);
    expect(moved([0, 1, 2], 0, -1)).toEqual([0, 1, 2]);
    expect(moved([0, 1, 2], 2, 1)).toEqual([0, 1, 2]);
  });

  it("rounds a score to a percentage without dividing by zero", () => {
    expect(percent(2, 3)).toBe(67);
    expect(percent(0, 0)).toBe(0);
  });
});

describe("PracticePlayer", () => {
  it("shows nothing of the set before the server starts it, then sends the answers once", async () => {
    mocks.post.mockResolvedValueOnce(attempt());
    render(<PracticePlayer setId="set-1" backHref="/cat" />);
    expect(screen.queryByText("What is slowing?")).toBeNull();
    expect(mocks.post).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    const first = await screen.findByRole("group", { name: /What is slowing/ });
    expect(screen.getByText("Cities are slowing down.")).toBeTruthy();
    fireEvent.click(within(first).getByLabelText("Cities"));

    const result: Schemas["PracticeResult"] = {
      attempt_id: "att-1",
      set_id: "set-1",
      score: 1,
      total: 2,
      time_seconds: 40,
      timed_out: false,
      submitted_at: "2026-12-21T10:01:00Z",
      items: [
        {
          question_id: "q1",
          position: 1,
          prompt: "What is slowing?",
          options: ["Cities", "Cars", "Rain", "Time"],
          selected: 0,
          correct_index: 0,
          correct_order: null,
          is_correct: true,
          explanation: "The passage says so.",
        },
        {
          question_id: "q2",
          position: 2,
          prompt: "Why?",
          options: ["Choice", "Law", "Chance", "Cost"],
          selected: null,
          correct_index: 0,
          correct_order: null,
          is_correct: false,
          explanation: "",
        },
      ],
    };
    mocks.post.mockResolvedValueOnce(result);
    fireEvent.click(screen.getByRole("button", { name: /Submit/ }));
    await screen.findByText("The passage says so.");

    const [path, options] = mocks.post.mock.calls[1] as [string, { body: unknown }];
    expect(path).toBe("/api/v1/practice/attempts/{attempt_id}/submit");
    expect(options.body).toEqual({ answers: { q1: 0 } });
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("says why a set could not be started and lets the student try again", async () => {
    mocks.post.mockRejectedValueOnce(
      new ApiError(404, { code: "not_found", message: "We could not find that practice set." }),
    );
    render(<PracticePlayer setId="set-1" backHref="/notice-board" />);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect((await screen.findByRole("alert")).textContent).toContain("not available");
    expect(screen.getByRole("button", { name: "Start" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back" }).getAttribute("href")).toBe("/notice-board");
  });
});

const home = (over: Partial<Schemas["FunFactHome"]> = {}): Schemas["FunFactHome"] => ({
  today: "2026-12-22",
  week_start: "2026-12-21",
  has_week_words: true,
  rounds_today: 1,
  rounds_limit: 30,
  rounds_left: 29,
  point_rounds_left: 4,
  points_today: 7,
  points_week: 7,
  points_total: 40,
  streak: 3,
  best: { meaning_match: 9 },
  open_round: null,
  games: [
    { game: "meaning_match", words: 80, week_words: 12, can_play: true, can_play_week: true },
    { game: "fill_blank", words: 60, week_words: 2, can_play: true, can_play_week: false },
    { game: "scramble", words: 3, week_words: 0, can_play: false, can_play_week: false },
  ],
  leaderboard: [],
  ...over,
});

describe("Fun Fact helpers", () => {
  it("sends choices and typed words, and leaves blanks out", () => {
    expect(answersToSend({ 1: 2, 2: "  candid ", 3: "   ", 4: "x".repeat(80) })).toEqual({
      "1": 2,
      "2": "candid",
      "4": "x".repeat(60),
    });
  });

  it("knows which games can be played, by mode and by the day's cap", () => {
    expect(canPlay(home(), "meaning_match", "week")).toBe(true);
    expect(canPlay(home(), "fill_blank", "week")).toBe(false);
    expect(canPlay(home(), "fill_blank", "all")).toBe(true);
    expect(canPlay(home(), "scramble", "all")).toBe(false);
    expect(canPlay(home({ rounds_left: 0 }), "meaning_match", "all")).toBe(false);
  });

  it("names the games and explains the points of a round", () => {
    expect(gameTitle("scramble")).toBe("Word Scramble");
    const result = { points_earned: 1, score: 1 } as Schemas["RoundResult"];
    expect(pointsLine(result)).toBe("+1 point");
    expect(pointsLine({ ...result, points_earned: 6, score: 6 })).toBe("+6 points");
    expect(pointsLine({ ...result, points_earned: 0, score: 6 })).toMatch(/first 5 rounds/);
    expect(pointsLine({ ...result, points_earned: 0, score: 0 })).toBe("No points this round.");
  });
});

describe("FunFactGame", () => {
  it("plays a round in two calls: start, then every answer at once", async () => {
    const round: Schemas["Round"] = {
      round_id: "r1",
      game: "meaning_match",
      mode: "all",
      started_at: "2026-12-22T10:00:00Z",
      total: 2,
      questions: [
        { position: 1, prompt: "candid", options: ["honest", "tired", "loud", "late"] },
        { position: 2, prompt: "frugal", options: ["careful with money", "angry", "tall", "new"] },
      ] as Schemas["Round"]["questions"],
    };
    mocks.post.mockResolvedValueOnce(round);
    render(<FunFactGame home={home()} initialMode="all" />);
    fireEvent.click(screen.getByRole("button", { name: /Meaning Match/ }));

    await screen.findByText("Question 1 of 2");
    expect(mocks.post.mock.calls[0]).toEqual([
      "/api/v1/fun-fact/rounds",
      { body: { game: "meaning_match", mode: "all" } },
    ]);
    fireEvent.click(screen.getByLabelText("honest"));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByLabelText("angry"));

    mocks.post.mockResolvedValueOnce({
      round_id: "r1",
      game: "meaning_match",
      mode: "all",
      score: 1,
      total: 2,
      points_earned: 1,
      submitted_at: "2026-12-22T10:01:00Z",
      items: [],
    } satisfies Schemas["RoundResult"]);
    fireEvent.click(screen.getByRole("button", { name: "Finish" }));
    await screen.findByText("+1 point");

    expect(mocks.post).toHaveBeenCalledTimes(2);
    const [, options] = mocks.post.mock.calls[1] as [string, { body: unknown }];
    expect(options.body).toEqual({ answers: { "1": 0, "2": 1 } });
    await waitFor(() => expect(mocks.router.refresh).toHaveBeenCalled());
  });

  it("does not offer a game the bank is too small for", () => {
    render(<FunFactGame home={home()} initialMode="all" />);
    const scramble = screen.getByRole("button", { name: /Word Scramble/ });
    expect((scramble as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("addresses and filters", () => {
  it("accepts only a plain day as a week", () => {
    expect(weekParam("2026-12-21")).toBe("2026-12-21");
    for (const bad of ["21-12-2026", "2026-12-21T00:00", "../x", "", ["2026-12-21"], undefined]) {
      expect(weekParam(bad)).toBeUndefined();
    }
    expect(weekHref("2026-12-21", "2026-12-21")).toBe("/notice-board");
    expect(weekHref("2026-12-14", "2026-12-21")).toBe("/notice-board?week=2026-12-14");
    expect(weekLabel("2026-12-21")).toMatch(/^Week of .*2026/);
  });

  it("builds filter links and reads them back strictly", () => {
    expect(hrefWith("/cat", { kind: "rc", level: undefined, page: 2 })).toBe("/cat?kind=rc&page=2");
    expect(hrefWith("/cat", { kind: "" })).toBe("/cat");
    expect(pageParam("3")).toBe(3);
    for (const bad of ["0", "-1", "abc", "99999999", ["2"], undefined]) {
      expect(pageParam(bad)).toBe(1);
    }
    expect(oneOf("rc", ["rc", "parajumble"])).toBe("rc");
    expect(oneOf("quiz", ["rc", "parajumble"])).toBeUndefined();
    expect(oneOf(["rc"], ["rc", "parajumble"])).toBeUndefined();
  });

  it("opens only the API's own signed link for an MBA PDF", () => {
    const token = "a".repeat(60);
    expect(isMbaFileLink(`/api/v1/mba/media?token=${token}`)).toBe(true);
    for (const bad of [
      `https://evil.example/api/v1/mba/media?token=${token}`,
      `//evil.example/api/v1/mba/media?token=${token}`,
      `/api/v1/mba/media?token=${token}&next=https://evil.example`,
      `/api/v1/media?token=${token}`,
      "javascript:alert(1)",
      null,
    ]) {
      expect(isMbaFileLink(bad)).toBe(false);
    }
  });

  it("lists the new sections in navigation without adding phone tab-bar items", () => {
    const keys = ["notice_board", "cat_corner", "mba_corner", "movies", "fun_fact"];
    const features = keys.map((key) => ({
      key,
      mode: key === "mba_corner" ? "coming_soon" : "enrolled",
      allowed: key !== "mba_corner" && key !== "cat_corner",
    })) as Schemas["FeatureState"][];
    const items = studentNav(features).slice(1);
    expect(items.map((item) => item.href)).toEqual([
      "/notice-board",
      "/cat",
      "/mba",
      "/movies",
      "/fun-fact",
    ]);
    expect(items.map((item) => item.state)).toEqual(["open", "locked", "soon", "open", "open"]);
    expect(items.some((item) => item.primary)).toBe(false);
    expect(items[4]!.label).toBe("Fun Fact");
  });
});
