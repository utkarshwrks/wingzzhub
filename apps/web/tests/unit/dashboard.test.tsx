import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { INTENT_DELAY_MS } from "@/components/ui/intent-link";
import { Dashboard } from "@/features/home/dashboard/dashboard";
import {
  accessWarning,
  buildHeatmap,
  continueTarget,
  dayName,
  intensity,
  isUntouched,
  streakWords,
  weekBars,
  type CourseProgress,
  type Dashboard as DashboardData,
} from "@/features/home/dashboard/grid";
import { ProgressSection } from "@/features/home/dashboard/section";

/* The student's progress dashboard on the home page. */

const day = (date: string, lessons = 0, quizzes = 0, practice = 0, counselling = 0) => ({
  date,
  lessons,
  quizzes,
  practice,
  counselling,
  total: lessons + quizzes + practice + counselling,
});

const course = (over: Partial<CourseProgress> = {}): CourseProgress => ({
  course_id: "c1",
  slug: "spoken-english",
  title: "Spoken English",
  icon: null,
  lessons_total: 11,
  lessons_completed: 6,
  percent: 54,
  access_until: "2027-05-13",
  days_left: 140,
  last_activity_at: "2026-12-22T10:00:00Z",
  next_lesson: { id: "l7", title: "Relative pronouns", module_id: "m3", module_title: "Pronouns" },
  ...over,
});

// 2026-06-29 is a Monday; 2026-12-24 is the Thursday of the 26th week.
const FROM = "2026-06-29";
const TODAY = "2026-12-24";

const filled = (over: Partial<DashboardData> = {}): DashboardData => ({
  today: TODAY,
  activity_from: FROM,
  activity: [day("2026-12-22", 2, 1), day("2026-12-24", 1)],
  streak: { current: 3, longest: 12, active_today: true },
  totals: {
    lessons_completed: 7,
    lessons_available: 21,
    quizzes_taken: 2,
    average_score_percent: 79,
    best_score_percent: 80,
    practice_questions: 4,
    ai_sessions: 0,
    counselling_attended: 1,
  },
  courses: [course()],
  recent_quizzes: [
    {
      quiz_id: "q1",
      title: "Tenses in everyday conversation",
      course_title: "Spoken English",
      score: 8,
      total: 10,
      percent: 80,
      submitted_at: "2026-11-24T05:00:00Z",
      rank: 4,
    },
  ],
  upcoming: {
    counselling: {
      booking_id: "b1",
      starts_at: "2026-12-26T12:30:00Z",
      ends_at: "2026-12-26T13:00:00Z",
      trainer_name: "Asha Verma",
    },
    quizzes: [
      {
        id: "q2",
        title: "Articles and prepositions",
        course_title: "Spoken English",
        closes_at: "2026-12-26T16:30:00Z",
      },
    ],
  },
  weekly: [
    { week_start: "2026-12-14", lessons: 3, quizzes: 1, practice: 2, counselling: 1 },
    { week_start: "2026-12-21", lessons: 4, quizzes: 0, practice: 0, counselling: 0 },
  ],
  ...over,
});

const untouched = (): DashboardData =>
  filled({
    activity: [],
    streak: { current: 0, longest: 0, active_today: false },
    totals: {
      lessons_completed: 0,
      lessons_available: 21,
      quizzes_taken: 0,
      average_score_percent: null,
      best_score_percent: null,
      practice_questions: 0,
      ai_sessions: 0,
      counselling_attended: 0,
    },
    recent_quizzes: [],
    upcoming: { counselling: null, quizzes: [] },
    weekly: [],
  });

describe("the heatmap's grid", () => {
  it("fills every day from the first Monday to today, and leaves the days after today out", () => {
    const { weeks } = buildHeatmap(FROM, TODAY, [day("2026-12-22", 2, 1)]);
    expect(weeks).toHaveLength(26);
    expect(weeks.every((week) => week.length === 7)).toBe(true);
    expect(weeks[0]![0]!.date).toBe(FROM);
    // Days with nothing sent by the API are there, and empty.
    expect(weeks[0]!.map((cell) => cell?.level)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    // The last week: Monday to Thursday, then nothing for Friday to Sunday.
    expect(weeks[25]!.map((cell) => cell?.date ?? null)).toEqual([
      "2026-12-21",
      "2026-12-22",
      "2026-12-23",
      "2026-12-24",
      null,
      null,
      null,
    ]);
    expect(weeks[25]![1]).toMatchObject({ level: 2, name: "Tue 22 Dec: 2 lessons, 1 quiz" });
  });

  it("every column starts on a Monday, even if the first day sent is not one", () => {
    const { weeks } = buildHeatmap("2026-07-01", "2026-07-15", []);
    expect(weeks.map((week) => week[0]!.date)).toEqual(["2026-06-29", "2026-07-06", "2026-07-13"]);
  });

  it("counts the active days and says so in words", () => {
    const data = buildHeatmap(FROM, TODAY, [
      day("2026-12-22", 2),
      day("2026-12-24", 0, 1),
      // A day sent with nothing in it is not an active day.
      day("2026-12-23"),
    ]);
    expect(data.activeDays).toBe(2);
    expect(data.summary).toBe("2 active days in the last 26 weeks");
    expect(buildHeatmap(FROM, "2026-07-05", [day(FROM, 1)]).summary).toBe(
      "1 active day in the last 1 week",
    );
  });

  it("puts a month's name over the first week that starts in it", () => {
    const { months } = buildHeatmap(FROM, TODAY, []);
    // The first column is the last days of June: too short a run to label.
    expect(months).toEqual([
      { column: 1, label: "Jul" },
      { column: 5, label: "Aug" },
      { column: 10, label: "Sep" },
      { column: 14, label: "Oct" },
      { column: 18, label: "Nov" },
      { column: 23, label: "Dec" },
    ]);
    // No two labels closer than three columns.
    months.reduce((previous, month) => {
      expect(month.column - previous.column).toBeGreaterThanOrEqual(3);
      return month;
    });
  });

  it("is not shifted by the device's time zone", () => {
    const zone = process.env.TZ;
    try {
      for (const tz of ["America/Los_Angeles", "Pacific/Kiritimati"]) {
        process.env.TZ = tz;
        const { weeks } = buildHeatmap(FROM, TODAY, []);
        expect(weeks[0]![0]!.name).toBe("Mon 29 Jun: no activity");
        expect(weeks[25]![3]!.date).toBe(TODAY);
      }
    } finally {
      process.env.TZ = zone;
    }
  });

  it.each([
    [0, 0],
    [1, 1],
    [2, 2],
    [3, 2],
    [4, 3],
    [5, 3],
    [6, 4],
    [40, 4],
  ])("a day with %i things done is shaded at step %i", (total, level) => {
    expect(intensity(total)).toBe(level);
  });

  it("names a day by its date and everything done on it", () => {
    expect(dayName("2026-12-22")).toBe("Tue 22 Dec: no activity");
    expect(dayName("2026-12-22", day("2026-12-22", 1, 2, 3, 1))).toBe(
      "Tue 22 Dec: 1 lesson, 2 quizzes, 3 practice questions, 1 counselling session",
    );
  });
});

describe("the words beside the numbers", () => {
  it("the streak says in words whether today is done", () => {
    expect(streakWords({ current: 6, longest: 12, active_today: true })).toEqual({
      title: "6-day streak",
      note: "You have studied today. Come back tomorrow to keep it going.",
      longest: "Longest streak: 12 days",
    });
    expect(streakWords({ current: 6, longest: 6, active_today: false })).toEqual({
      title: "6-day streak",
      note: "Not studied yet today. A lesson or a quiz keeps your streak going.",
      longest: "This is your longest streak so far.",
    });
    expect(streakWords({ current: 0, longest: 1, active_today: false })).toEqual({
      title: "No streak yet",
      note: "Open a lesson or take a quiz today to start one.",
      longest: "Longest streak: 1 day",
    });
  });

  it("access about to end is said from ten days out, and not before", () => {
    expect(accessWarning(null)).toBeNull();
    expect(accessWarning(11)).toBeNull();
    expect(accessWarning(10)).toBe("Access ends in 10 days");
    expect(accessWarning(1)).toBe("Access ends in 1 day");
    expect(accessWarning(0)).toBe("Access ends today");
  });

  it("the lesson to continue comes from the course touched most recently", () => {
    const older = course({
      course_id: "a",
      title: "Older",
      last_activity_at: "2026-12-01T00:00:00Z",
    });
    const newer = course({
      course_id: "b",
      title: "Newer",
      last_activity_at: "2026-12-20T00:00:00Z",
    });
    const done = course({
      course_id: "c",
      last_activity_at: "2026-12-23T00:00:00Z",
      next_lesson: null,
    });
    expect(continueTarget([older, newer, done])?.title).toBe("Newer");
    expect(continueTarget([done])).toBeNull();
  });

  it("the weekly bars leave counselling out and find the tallest week", () => {
    const { bars, max } = weekBars(filled().weekly);
    expect(bars.map((bar) => [bar.label, bar.total])).toEqual([
      ["14 Dec", 6],
      ["21 Dec", 4],
    ]);
    expect(max).toBe(6);
    expect(weekBars([]).max).toBe(1);
  });
});

describe("the dashboard", () => {
  it("shows one clear next step, the streak, the figures, the grid, the chart and what is coming", () => {
    render(<Dashboard data={filled()} />);

    expect(
      screen.getByRole("heading", { level: 2, name: "Relative pronouns" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Continue lesson" })).toHaveAttribute(
      "href",
      "/courses/spoken-english/lessons/l7",
    );
    expect(screen.getByText("3-day streak")).toBeInTheDocument();
    expect(screen.getByText(/You have studied today/)).toBeInTheDocument();
    expect(screen.getByText("of 21 in your courses")).toBeInTheDocument();
    expect(screen.getByText("79%")).toBeInTheDocument();

    expect(screen.getByText("2 active days in the last 26 weeks")).toBeInTheDocument();
    // The legend: "Less", five swatches, "More".
    const legend = screen.getByText(
      (_text, el) => el?.tagName === "P" && el.textContent === "LessMore",
    );
    expect(legend.querySelectorAll("span")).toHaveLength(5);

    // The chart's numbers are also a table.
    const table = screen.getByRole("table", { name: /last eight weeks/ });
    expect(within(table).getByRole("row", { name: "14 Dec 3 1 2" })).toBeInTheDocument();

    expect(screen.getByText("6 of 11 lessons")).toBeInTheDocument();
    // The link's spoken name starts with the words on screen, and names the course.
    expect(
      screen.getByRole("link", { name: "Next: Relative pronouns, in Spoken English" }),
    ).toHaveAttribute("href", "/courses/spoken-english/lessons/l7");
    expect(screen.getByRole("progressbar", { name: /Spoken English/ })).toHaveAttribute(
      "aria-valuenow",
      "54",
    );
    expect(screen.getByText("8 / 10 · 80%")).toBeInTheDocument();
    expect(screen.getByText("Rank 4")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Counselling with Asha Verma" })).toBeInTheDocument();
    // 12:30 UTC is 6:00 pm in India, whatever the device is set to.
    expect(screen.getByText(/26 Dec 2026, 6:00 pm, India time/)).toBeInTheDocument();
    expect(screen.getByText(/closes 26 Dec 2026, 10:00 pm/)).toBeInTheDocument();
  });

  it("the grid is one Tab stop, and the arrow keys move a day or a week", () => {
    render(<Dashboard data={filled()} />);
    const grid = screen.getByRole("grid");
    const cells = within(grid).getAllByRole("gridcell");
    expect(cells).toHaveLength(25 * 7 + 4);
    expect(within(grid).getAllByRole("row")).toHaveLength(7);
    const stops = () => cells.filter((cell) => cell.tabIndex === 0);
    expect(stops()).toHaveLength(1);
    expect(stops()[0]).toHaveAccessibleName("Thu 24 Dec: 1 lesson");

    stops()[0]!.focus();
    fireEvent.keyDown(grid, { key: "ArrowUp" });
    expect(document.activeElement).toHaveAccessibleName("Wed 23 Dec: no activity");
    fireEvent.keyDown(grid, { key: "ArrowLeft" });
    expect(document.activeElement).toHaveAccessibleName("Wed 16 Dec: no activity");
    // Today is the last day: there is nowhere further to go.
    fireEvent.keyDown(grid, { key: "End" });
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    expect(document.activeElement).toHaveAccessibleName("Thu 24 Dec: 1 lesson");
    fireEvent.keyDown(grid, { key: "Home" });
    expect(document.activeElement).toHaveAccessibleName("Thu 2 Jul: no activity");
    expect(stops()).toHaveLength(1);
    // The day in hand is also written out under the grid, as plain text.
    expect(screen.getByText("Thu 2 Jul: no activity")).toBeInTheDocument();
  });

  it("a new account is encouraged, and is not shown an empty grid", () => {
    const data = untouched();
    expect(isUntouched(data)).toBe(true);
    expect(isUntouched(filled())).toBe(false);
    render(<Dashboard data={data} />);

    expect(
      screen.getByRole("heading", { name: "Your progress will grow here" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open your first lesson" })).toHaveAttribute(
      "href",
      "/courses/spoken-english/lessons/l7",
    );
    expect(screen.queryByRole("grid")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText(/-day streak|No streak yet/)).toBeNull();
    expect(screen.queryByText("Recent quiz results")).toBeNull();
    // Their courses and what is coming are still there.
    expect(screen.getByRole("heading", { name: "Your courses" })).toBeInTheDocument();
    expect(screen.getByText(/Nothing is scheduled/)).toBeInTheDocument();
  });

  it("warns calmly when access to a course is about to end", () => {
    render(
      <Dashboard
        data={filled({
          courses: [
            course({ days_left: 6, access_until: "2026-12-30" }),
            course({
              course_id: "c2",
              title: "Communication",
              slug: "communication",
              days_left: 11,
            }),
            course({
              course_id: "c3",
              title: "IELTS",
              slug: "ielts",
              days_left: null,
              access_until: null,
            }),
          ],
        })}
      />,
    );
    expect(screen.getByText("Access ends in 6 days")).toBeInTheDocument();
    expect(screen.getAllByText(/^Access ends/)).toHaveLength(1);
    expect(screen.getByText("Access until 13 May 2027")).toBeInTheDocument();
    expect(screen.getByText("Full access")).toBeInTheDocument();
  });

  it("with every lesson done it points at the quizzes", () => {
    render(<Dashboard data={filled({ courses: [course({ next_lesson: null, percent: 100 })] })} />);
    expect(screen.getByRole("heading", { name: "Every lesson is done" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to quizzes" })).toHaveAttribute("href", "/quizzes");
    expect(screen.getByRole("link", { name: "Open course: Spoken English" })).toHaveAttribute(
      "href",
      "/courses/spoken-english",
    );
  });

  it("with no quizzes and no scores it says so instead of showing nothing", () => {
    const t = filled().totals;
    render(
      <Dashboard
        data={filled({
          recent_quizzes: [],
          totals: { ...t, quizzes_taken: 0, average_score_percent: null, best_score_percent: null },
        })}
      />,
    );
    expect(screen.getByText(/No quizzes yet/)).toBeInTheDocument();
    expect(screen.getByText("After your first quiz")).toBeInTheDocument();
  });
});

describe("the dashboard's place on the home page", () => {
  const plain = <p>the plain course list</p>;

  it("when it could not be loaded, the plain home is shown under a calm note", () => {
    render(<ProgressSection data={undefined} fallback={plain} />);
    expect(screen.getByText("We could not load your progress")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Load the page again" })).toHaveAttribute("href", "/");
    expect(screen.getByText("the plain course list")).toBeInTheDocument();
    expect(screen.queryByRole("grid")).toBeNull();
  });

  it("with no course open today, the plain home is shown and nothing is called an error", () => {
    render(<ProgressSection data={filled({ courses: [] })} fallback={plain} />);
    expect(screen.getByText("the plain course list")).toBeInTheDocument();
    expect(screen.queryByText("We could not load your progress")).toBeNull();
  });

  it("loaded, it replaces the plain list", () => {
    render(<ProgressSection data={filled()} fallback={plain} />);
    expect(screen.getByRole("grid")).toBeInTheDocument();
    expect(screen.queryByText("the plain course list")).toBeNull();
  });
});

describe("one question to the API per page render", () => {
  const SRC = join(process.cwd(), "src");
  const read = (file: string) => readFileSync(join(SRC, file), "utf8");
  const files = (dir: string): string[] =>
    readdirSync(join(SRC, dir)).flatMap((name) => {
      const path = join(dir, name);
      return statSync(join(SRC, path)).isDirectory()
        ? files(path)
        : /\.tsx?$/.test(name) && !name.endsWith(".d.ts")
          ? [path]
          : [];
    });

  it("'who is signed in' and the dashboard are each asked once per request, however many parts need them", () => {
    const server = read("lib/api/server.ts");
    // React's `cache` shares one answer between the layout and the page of a request.
    expect(server).toMatch(/import \{ cache \} from "react"/);
    expect(server).toMatch(
      /export const getMe = cache\(async \(\): Promise<Me> => \{[^}]*api\.GET\("\/api\/v1\/me"\)/,
    );
    expect(server).toMatch(
      /export const getDashboard = cache\(async \(\): Promise<Dashboard> => \{[^}]*api\.GET\("\/api\/v1\/me\/dashboard"\)/,
    );
    expect(read("lib/auth/guard.ts")).toMatch(/me = await getMe\(\)/);
  });

  it("no layout, page or screen asks for /me on its own", () => {
    const asks = /GET\(\s*"\/api\/v1\/me"|GET\(\s*"\/api\/v1\/me\/dashboard"/;
    const allowed = new Set([
      // The shared, once-per-request fetchers.
      "lib/api/server.ts",
      // Signing in and changing a password: server actions, each its own request.
      "lib/auth/session.ts",
      "lib/auth/actions.ts",
    ]);
    const offenders = ["app", "features", "components", "lib"]
      .flatMap(files)
      .filter((file) => !allowed.has(file) && asks.test(read(file)));
    expect(offenders).toEqual([]);
  });

  it("the home page asks for the dashboard, the courses and 'who is signed in' at the same time, once each", () => {
    const page = read("app/(student)/page.tsx");
    expect(page.match(/requireMe\(\)/g)).toHaveLength(1);
    expect(page.match(/getDashboard/g)!.length).toBe(2); // the import and one use
    expect(page.match(/api\.GET\("\/api\/v1\/courses"\)/g)).toHaveLength(1);
    // Both are started before the sign-in answer is awaited.
    expect(page.indexOf("early(() => seed(getDashboard))")).toBeLessThan(
      page.indexOf("await requireMe()"),
    );
    expect(page.indexOf('api.GET("/api/v1/courses")')).toBeLessThan(
      page.indexOf("await requireMe()"),
    );
    // No client component on the home page fetches what the server already sent.
    expect(read("features/home/dashboard/heatmap.tsx")).not.toMatch(
      /fetch\(|useQuery|@\/lib\/api\/client/,
    );
  });

  it("a pointer passing over a link does not fetch its page; one that rests on it does", () => {
    expect(INTENT_DELAY_MS).toBeGreaterThanOrEqual(80);
    const link = read("components/ui/intent-link.tsx");
    expect(link).toMatch(/setTimeout\(\(\) => setWanted\(true\), INTENT_DELAY_MS\)/);
    expect(link).toMatch(/onPointerLeave=\{cancel\}/);
  });
});
