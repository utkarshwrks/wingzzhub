import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConfirmButton } from "@/components/ui/confirm-dialog";
import { focusAfterClose } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/state";
import { ToastProvider } from "@/components/ui/toast";
import { ApiError, isServiceBusy, parseRetryAfter, toApiError } from "@/lib/api/errors";
import { useCooldown } from "@/lib/use-cooldown";
import { useSingleFlight, useSingleMutation } from "@/lib/use-single-mutation";

/*
 * Regression tests for the Phase 3 browser QA and security review: the parts
 * shared by many screens, and the staff counselling and settings screens.
 */

const h = vi.hoisted(() => ({
  calls: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() },
  me: { role: "student", features: [] as unknown[], enrollments: [] as unknown[] },
}));

vi.mock("@/lib/api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/client")>();
  return { ...actual, api: h.calls };
});
vi.mock("@/lib/auth/guard", () => ({
  requireMe: async () => h.me,
  requireStaff: async () => h.me,
  requireAdmin: async () => h.me,
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/admin/counselling/bookings",
  useSearchParams: () => new URLSearchParams(),
}));
// The student screen talks to the API; the page tests only need to know
// whether the page chose to show it.
vi.mock("@/features/counselling/counselling-screen", () => ({
  CounsellingScreen: () => <div data-testid="counselling-screen" />,
}));

// The page asks the API for the screen's first data; that is the server's
// business and is tested with the seed itself.
vi.mock("@/features/counselling/server-seed", () => ({
  loadCounsellingSeed: async () => ({ now: 0 }),
}));

import SectionPage from "@/app/(student)/[section]/page";
import CounsellingPage from "@/app/(student)/counselling/page";
import { BookingActions, type ActionBooking } from "@/features/admin/counselling/booking-actions";
import { BookingFilterBar, RANGE_ERROR } from "@/features/admin/counselling/booking-filters";
import type { BookingFilters } from "@/features/admin/counselling/filters";
import { SettingRow } from "@/features/admin/settings/settings-screen";
import { SETTING_TITLES, settingTitle, type Setting } from "@/features/admin/settings/validation";

const SRC = join(process.cwd(), "src");
const read = (path: string) => readFileSync(join(SRC, path), "utf8");

const ok = (data: unknown, status = 200) => ({ data, response: new Response(null, { status }) });

function wrap(children: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return (
    <QueryClientProvider client={client}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
}
const wrapper = ({ children }: { children: ReactNode }) => wrap(children);

function held<T>() {
  let release!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

beforeEach(() => {
  for (const fn of Object.values(h.calls)) fn.mockReset();
  h.me = { role: "student", features: [], enrollments: [] };
});
afterEach(() => vi.useRealTimers());

describe("A1: one request at a time", () => {
  it("useSingleMutation: calls made before the first has answered do nothing", async () => {
    const answer = held<string>();
    const mutationFn = vi.fn(() => answer.promise);
    const onSuccess = vi.fn();
    const { result } = renderHook(() => useSingleMutation({ mutationFn, onSuccess }), { wrapper });

    act(() => {
      result.current.mutate();
      result.current.mutate();
      void result.current.mutateAsync();
    });
    await waitFor(() => expect(mutationFn).toHaveBeenCalledTimes(1));
    await act(async () => {
      answer.release("done");
      await answer.promise;
    });
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(mutationFn).toHaveBeenCalledTimes(1);

    // Once it has answered, the next call goes out.
    act(() => result.current.mutate());
    await waitFor(() => expect(mutationFn).toHaveBeenCalledTimes(2));
  });

  it("useSingleMutation: a failure frees it again, and reaches onError once", async () => {
    const mutationFn = vi.fn().mockRejectedValueOnce(new Error("no")).mockResolvedValue("ok");
    const onError = vi.fn();
    const { result } = renderHook(() => useSingleMutation({ mutationFn, onError }), { wrapper });
    act(() => {
      result.current.mutate();
      result.current.mutate();
    });
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(mutationFn).toHaveBeenCalledTimes(1);
    act(() => result.current.mutate());
    await waitFor(() => expect(mutationFn).toHaveBeenCalledTimes(2));
  });

  it("useSingleMutation: a key lets different rows go together, the same row once", async () => {
    const answer = held<string>();
    const mutationFn = vi.fn<(row: string) => Promise<string>>(() => answer.promise);
    const key = (row: string) => row;
    const { result } = renderHook(() => useSingleMutation({ mutationFn }, key), { wrapper });
    act(() => {
      result.current.mutate("a");
      result.current.mutate("b");
      result.current.mutate("a");
    });
    await waitFor(() => expect(mutationFn).toHaveBeenCalledTimes(2));
    expect(mutationFn.mock.calls.map((c) => c[0])).toEqual(["a", "b"]);
    answer.release("done");
  });

  it("useSingleFlight: a second run while the first is going does nothing", async () => {
    const answer = held<string>();
    const work = vi.fn(() => answer.promise);
    const { result } = renderHook(() => useSingleFlight());
    const first = result.current(work);
    const second = result.current(work);
    expect(work).toHaveBeenCalledTimes(1);
    expect(await second).toBeUndefined();
    answer.release("done");
    expect(await first).toBe("done");
    await result.current(work);
    expect(work).toHaveBeenCalledTimes(2);
  });

  it("ConfirmButton: the action runs once however fast Confirm is pressed", async () => {
    const answer = held<void>();
    const onConfirm = vi.fn(() => answer.promise);
    render(
      <ConfirmButton
        title="Delete it?"
        description="Gone for good."
        confirmLabel="Delete"
        onConfirm={onConfirm}
      >
        Remove
      </ConfirmButton>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    const confirm = within(await screen.findByRole("dialog")).getByRole("button", {
      name: "Delete",
    });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await act(async () => {
      answer.release();
      await answer.promise;
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("no Phase 3 screen sends a write through a bare useMutation", () => {
    const AREAS = [
      "features/counselling",
      "features/question-bank",
      "features/admin/counselling",
      "features/admin/question-bank",
      "features/admin/settings",
    ];
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
      });
    const bare = AREAS.flatMap((area) => files(join(SRC, area)))
      .filter((file) => /\buseMutation\(/.test(readFileSync(file, "utf8")))
      .map((file) => file.slice(SRC.length + 1));
    expect(bare).toEqual([]);
  });
});

describe("D: waits the server asks for", () => {
  it("reads Retry-After as seconds, and ignores what is not a number of seconds", () => {
    expect(parseRetryAfter("5")).toBe(5);
    expect(parseRetryAfter(" 30 ")).toBe(30);
    expect(parseRetryAfter(null)).toBeNull();
    expect(parseRetryAfter("")).toBeNull();
    expect(parseRetryAfter("soon")).toBeNull();
    // The other form the header may take: a date.
    const now = Date.parse("2026-12-23T10:00:00Z");
    expect(parseRetryAfter("Wed, 23 Dec 2026 10:00:20 GMT", now)).toBe(20);
    // Never zero or less (a button would come back at once), never longer than an hour.
    expect(parseRetryAfter("0")).toBe(1);
    expect(parseRetryAfter("Wed, 23 Dec 2026 09:00:00 GMT", now)).toBe(1);
    expect(parseRetryAfter("999999")).toBe(3600);
  });

  it("an API error carries the wait from the response", async () => {
    const response = new Response(
      JSON.stringify({ error: { code: "rate_limited", message: "Slow down." } }),
      { status: 429, headers: { "Retry-After": "12", "Content-Type": "application/json" } },
    );
    const error = await toApiError(response);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 429, code: "rate_limited", retryAfter: 12 });
  });

  it("knows a busy service from other failures", () => {
    expect(isServiceBusy(new ApiError(503, { code: "service_busy", message: "x" }))).toBe(true);
    expect(isServiceBusy(new ApiError(503, { code: "ai_busy", message: "x" }))).toBe(false);
    expect(isServiceBusy(new Error("x"))).toBe(false);
  });

  it("useCooldown: on for the seconds given, then off by itself", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useCooldown());
    expect(result.current.active).toBe(false);
    act(() => result.current.start(5));
    expect(result.current.active).toBe(true);
    act(() => void vi.advanceTimersByTime(4_999));
    expect(result.current.active).toBe(true);
    act(() => void vi.advanceTimersByTime(1));
    expect(result.current.active).toBe(false);
    // Nothing to wait for: stays off.
    act(() => result.current.start(0));
    expect(result.current.active).toBe(false);
  });
});

describe("focus when a dialog closes", () => {
  it("does not go to a button that has been switched off", () => {
    document.body.innerHTML = `<section id="list"><div id="bar"><button id="b" disabled>Reject</button></div></section>`;
    const button = document.getElementById("b")!;
    const list = document.getElementById("list")!;
    const target = focusAfterClose(button, [document.getElementById("bar")!, list], () => list);
    expect(target).toBe(list);
    expect(list).toHaveFocus();
    document.body.innerHTML = "";
  });

  it("still goes back to the opener when it can take focus", () => {
    document.body.innerHTML = `<section id="list"><button id="b">Reject</button></section>`;
    const button = document.getElementById("b")!;
    expect(focusAfterClose(button, [document.getElementById("list")!])).toBe(button);
    expect(button).toHaveFocus();
    document.body.innerHTML = "";
  });
});

describe("C: every page has one top heading", () => {
  it("EmptyState is an h2 inside a page and an h1 when it is the page", () => {
    const inside = render(<EmptyState title="Nothing here" />);
    expect(screen.getByRole("heading", { level: 2, name: "Nothing here" })).toBeInTheDocument();
    inside.unmount();
    render(<EmptyState heading="h1" title="Coming soon" />);
    expect(screen.getByRole("heading", { level: 1, name: "Coming soon" })).toBeInTheDocument();
  });

  it("a section that is coming soon has an h1", async () => {
    h.me.features = [
      { key: "leaderboard", title: "Leaderboard", mode: "coming_soon", allowed: false },
    ];
    render(await SectionPage({ params: Promise.resolve({ section: "leaderboard" }) }));
    expect(
      screen.getByRole("heading", { level: 1, name: "Leaderboard is coming soon" }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("heading")).toHaveLength(1);
  });

  it("a locked section has an h1", async () => {
    h.me.features = [
      { key: "leaderboard", title: "Leaderboard", mode: "enrolled", allowed: false },
    ];
    render(await SectionPage({ params: Promise.resolve({ section: "leaderboard" }) }));
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("counselling that is coming soon has an h1, and loads nothing from the API", async () => {
    h.me.features = [
      { key: "counselling", title: "Counselling", mode: "coming_soon", allowed: false },
    ];
    render(<>{await CounsellingPage()}</>);
    expect(
      screen.getByRole("heading", { level: 1, name: "Counselling is coming soon" }),
    ).toBeInTheDocument();
    // m9: the screen that asks for /counselling/limits is not on the page.
    expect(screen.queryByTestId("counselling-screen")).not.toBeInTheDocument();
    expect(h.calls.GET).not.toHaveBeenCalled();
  });

  it("counselling that is locked: the same", async () => {
    h.me.features = [
      { key: "counselling", title: "Counselling", mode: "enrolled", allowed: false },
    ];
    render(<>{await CounsellingPage()}</>);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.queryByTestId("counselling-screen")).not.toBeInTheDocument();
  });
});

describe("C: staff who open the student counselling page", () => {
  const open = { key: "counselling", title: "Counselling", mode: "all_users", allowed: true };

  it.each(["admin", "trainer"])(
    "a %s is told why, with the way to the staff pages",
    async (role) => {
      h.me = { role, features: [open], enrollments: [] };
      render(<>{await CounsellingPage()}</>);
      expect(screen.getByRole("heading", { level: 1, name: "Counselling" })).toBeInTheDocument();
      expect(screen.getByText("You are signed in as staff")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Counselling for staff" })).toHaveAttribute(
        "href",
        "/admin/counselling",
      );
      // No booking form that could only be refused.
      expect(screen.queryByTestId("counselling-screen")).not.toBeInTheDocument();
    },
  );

  it("a student gets the booking screen and no staff note", async () => {
    h.me = { role: "student", features: [open], enrollments: [] };
    render(<>{await CounsellingPage()}</>);
    expect(screen.getByTestId("counselling-screen")).toBeInTheDocument();
    expect(screen.queryByText("You are signed in as staff")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Counselling for staff" })).not.toBeInTheDocument();
  });
});

describe("C: settings are named in plain words", () => {
  it("has a title for every setting of Phase 3", () => {
    expect(settingTitle("counselling_max_bookings_per_day")).toBe(
      "Bookings a student can make in a day",
    );
    for (const key of [
      "counselling_max_upcoming",
      "counselling_max_per_week",
      "counselling_max_bookings_per_day",
      "counselling_min_notice_minutes",
      "counselling_cancel_cutoff_minutes",
      "counselling_max_reschedules",
      "counselling_horizon_days",
      "ai_daily_mock_interview",
      "ai_daily_extempore",
      "ai_max_turns",
    ]) {
      expect(SETTING_TITLES[key], key).toBeTruthy();
      expect(SETTING_TITLES[key], key).not.toMatch(/_|counselling max|Counselling max/);
    }
  });

  it("has a title for every setting the migrations create", () => {
    const dir = join(process.cwd(), "../../supabase/migrations");
    const keys = new Set<string>();
    for (const name of readdirSync(dir)) {
      const text = readFileSync(join(dir, name), "utf8");
      for (const block of text.matchAll(/insert into app\.settings\b[\s\S]*?;/gi)) {
        for (const key of block[0].matchAll(/\(\s*'([a-z_]+)'\s*,/g)) keys.add(key[1]!);
      }
    }
    expect(keys.size).toBeGreaterThan(5);
    expect([...keys].filter((key) => !SETTING_TITLES[key])).toEqual([]);
  });

  it("a setting from a newer API is still shown, from its key", () => {
    expect(settingTitle("some_new_limit")).toBe("Some new limit");
  });

  it("the row's heading and its Change button use the title, in one piece", () => {
    const setting: Setting = {
      key: "counselling_max_bookings_per_day",
      value: 6,
      min_value: 1,
      max_value: 20,
      unit: "bookings",
      description: "How many times a student can book or move a session in one day.",
      updated_at: "2026-12-20T04:30:00Z",
      updated_by_name: null,
    };
    render(
      wrap(
        <ul>
          <SettingRow setting={setting} />
        </ul>,
      ),
    );
    expect(
      screen.getByRole("heading", { name: "Bookings a student can make in a day" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Counselling max bookings per day/)).not.toBeInTheDocument();
    const change = screen.getByRole("button", { name: /^Change/ });
    expect(change).toHaveAttribute("aria-label", "Change, Bookings a student can make in a day");
    expect(change.getAttribute("aria-label")!.startsWith(change.textContent!.trim())).toBe(true);
  });
});

describe("C: accessible names are whole sentences, not pieces joined with ' : '", () => {
  const session = (extra: Partial<ActionBooking> = {}): ActionBooking => ({
    id: "0b6f4c1e-0000-4000-8000-000000000010",
    student_name: "Meera Nair",
    starts_at: "2026-12-28T04:30:00Z",
    status: "booked",
    ...extra,
  });
  const names = () =>
    screen.getAllByRole("button").map((button) => ({
      name: button.getAttribute("aria-label") ?? button.textContent ?? "",
      text: (button.textContent ?? "").trim(),
    }));

  it("staff session buttons", () => {
    const before = render(
      wrap(<BookingActions booking={session()} now={Date.parse("2026-12-28T04:00:00Z")} />),
    );
    expect(names().map((n) => n.name)).toEqual(["Cancel, session with Meera Nair"]);
    before.unmount();
    render(wrap(<BookingActions booking={session()} now={Date.parse("2026-12-28T05:00:00Z")} />));
    expect(names().map((n) => n.name)).toEqual([
      "Mark completed, session with Meera Nair",
      "No-show, session with Meera Nair",
    ]);
    for (const { name, text } of names()) {
      expect(name).not.toMatch(/ : |\s{2,}/);
      // Speech control: the name starts with the words on the button.
      expect(name.startsWith(text)).toBe(true);
    }
  });

  it("no Phase 3 screen builds a name out of a visible label and a hidden ' : ' part", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? files(path) : /\.tsx$/.test(name) ? [path] : [];
      });
    const offenders = [
      "features/counselling",
      "features/question-bank",
      "features/admin/counselling",
      "features/admin/question-bank",
      "features/admin/settings",
    ]
      .flatMap((area) => files(join(SRC, area)))
      .filter((file) => /sr-only[^>]*>\s*(\{" "\})?\s*:/.test(readFileSync(file, "utf8")))
      .map((file) => file.slice(SRC.length + 1));
    expect(offenders).toEqual([]);
  });
});

describe("A1: a trainer cancelling a session", () => {
  it("two taps on Cancel session send one request, and no error follows the success", async () => {
    const answer = held<ReturnType<typeof ok>>();
    h.calls.POST.mockReturnValue(answer.promise);
    render(
      wrap(
        <BookingActions
          booking={{
            id: "0b6f4c1e-0000-4000-8000-000000000010",
            student_name: "Meera Nair",
            starts_at: "2026-12-28T04:30:00Z",
            status: "booked",
          }}
          now={Date.parse("2026-12-28T04:00:00Z")}
        />,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Cancel/ }));
    const dialog = await screen.findByRole("dialog", { name: "Cancel this session?" });
    fireEvent.change(within(dialog).getByLabelText("Reason"), { target: { value: "Unwell" } });
    const confirm = within(dialog).getByRole("button", { name: "Cancel session" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    fireEvent.submit(confirm.closest("form")!);
    await waitFor(() => expect(h.calls.POST).toHaveBeenCalledTimes(1));
    await act(async () => {
      answer.release(
        ok({ id: "x", status: "cancelled", cancelled_by: "trainer", cancelled_at: null }),
      );
      await answer.promise;
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(h.calls.POST).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("marking an outcome twice is one request", async () => {
    const answer = held<ReturnType<typeof ok>>();
    h.calls.POST.mockReturnValue(answer.promise);
    render(
      wrap(
        <BookingActions
          booking={{
            id: "0b6f4c1e-0000-4000-8000-000000000010",
            student_name: "Meera Nair",
            starts_at: "2026-12-28T04:30:00Z",
            status: "booked",
          }}
          now={Date.parse("2026-12-28T05:00:00Z")}
        />,
      ),
    );
    const done = screen.getByRole("button", { name: /^Mark completed/ });
    fireEvent.click(done);
    fireEvent.click(done);
    await waitFor(() => expect(h.calls.POST).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.calls.POST).toHaveBeenCalledTimes(1);
    answer.release(ok({ id: "x", status: "completed" }));
  });
});

describe("C: My sessions filter with From after To", () => {
  const filters = (extra: Partial<BookingFilters>): BookingFilters =>
    ({ status: null, from: null, to: null, trainer: null, page: 1, ...extra }) as BookingFilters;

  it("says so beside the dates, and ties the message to both boxes", () => {
    render(
      <BookingFilterBar
        idPrefix="mine"
        filters={filters({ from: "2026-12-28", to: "2026-12-24" })}
        onChange={() => {}}
      />,
    );
    const message = screen.getByRole("alert");
    expect(message).toHaveTextContent("From must be on or before To");
    expect(RANGE_ERROR).toMatch(/^From must be on or before To/);
    for (const label of ["From (India date)", "To (India date)"]) {
      const box = screen.getByLabelText(label);
      expect(box).toHaveAttribute("aria-invalid", "true");
      expect(box).toHaveAttribute("aria-describedby", message.id);
    }
    // What was typed stays as typed.
    expect(screen.getByLabelText("From (India date)")).toHaveValue("2026-12-28");
    expect(screen.getByLabelText("To (India date)")).toHaveValue("2026-12-24");
  });

  it.each([
    { from: "2026-12-24", to: "2026-12-28" },
    { from: "2026-12-24", to: "2026-12-24" },
    { from: "2026-12-28", to: null },
    { from: null, to: "2026-12-24" },
  ])("says nothing for $from to $to", (range) => {
    render(<BookingFilterBar idPrefix="mine" filters={filters(range)} onChange={() => {}} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByLabelText("From (India date)")).not.toHaveAttribute("aria-invalid");
  });
});

describe("m7 and m10: small things on the admin pages", () => {
  it("the amounts on the dashboard are links a finger can hit", () => {
    const text = read("features/admin/dashboard.tsx");
    const links = [...text.matchAll(/<Link\s+href="\/admin\/fees\?[^"]*"\s+className="([^"]*)"/g)];
    expect(links.length).toBeGreaterThanOrEqual(2);
    for (const link of links) expect(link[1]).toMatch(/\btouch-target\b/);
  });

  it("the team page says what a trainer can do now", () => {
    const text = read("features/admin/team/team-screen.tsx");
    expect(text).toMatch(/run their own counselling sessions/);
    expect(text).toMatch(/approve question-bank content/);
    expect(text).not.toMatch(/can only review|reviews only/i);
  });
});

describe("D: nothing in the browser promises what only the API decides", () => {
  it("AI practice screens make no promise about a use being given back", () => {
    const dir = join(SRC, "features/ai-practice");
    for (const name of readdirSync(dir).filter((n) => n.endsWith(".tsx"))) {
      const text = readFileSync(join(dir, name), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      expect(text, name).not.toMatch(/given back|refunded|not counted|Nothing was used up/i);
    }
  });
});
