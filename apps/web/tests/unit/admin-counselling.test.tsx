import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import { ApiError } from "@/lib/api/errors";

const { calls } = vi.hoisted(() => ({
  calls: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn(), DELETE: vi.fn() },
}));

vi.mock("@/lib/api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/client")>();
  return { ...actual, api: calls };
});

import type {
  AvailabilityException,
  Scope,
  TrainerProfile,
  TrainerState,
  Window,
} from "@/features/admin/counselling/api";
import {
  BookingActions,
  reasonProblem,
  type ActionBooking,
} from "@/features/admin/counselling/booking-actions";
import { ADMIN_COUNSELLING_TABS } from "@/features/admin/counselling/admin-only/admin-tabs";
import { CounsellingTabs } from "@/features/admin/counselling/counselling-tabs";
import { Exceptions } from "@/features/admin/counselling/exceptions";
import {
  bookingPageQuery,
  exportHref,
  parseBookingFilters,
  rangeIsBackwards,
  serializeBookingFilters,
} from "@/features/admin/counselling/filters";
import { ProfileForm } from "@/features/admin/counselling/profile-form";
import {
  bookedWarning,
  checkSpan,
  exceptionBody,
  exceptionSchema,
  meetingLinkProblem,
  notBookableReasons,
  profileSchema,
  staffProblem,
  windowBody,
  windowSchema,
} from "@/features/admin/counselling/rules";
import { WeeklyHours } from "@/features/admin/counselling/weekly-hours";

const TRAINER = "0b6f4c1e-0000-4000-8000-0000000000a1";
const SELF: Scope = { kind: "self" };
const OTHER: Scope = { kind: "trainer", userId: TRAINER };

const ok = (data: unknown, status = 200) => ({ data, response: new Response(null, { status }) });
const refused = (status: number, code: string, message = "Refused.") => ({
  error: { error: { code, message, details: [] } },
  response: new Response(null, { status }),
});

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

beforeEach(() => {
  for (const fn of Object.values(calls)) fn.mockReset();
});

describe("hours that divide into slots", () => {
  it("counts the slots when they fit exactly", () => {
    expect(checkSpan("10:00", "13:00", 30)).toEqual({ ok: true, slots: 6 });
    expect(checkSpan("10:00", "13:00", 60)).toEqual({ ok: true, slots: 3 });
    expect(checkSpan("10:00", "13:00", 45)).toEqual({ ok: true, slots: 4 });
    expect(checkSpan("22:00", "24:00", 40)).toEqual({ ok: true, slots: 3 });
    expect(checkSpan("09:00", "09:10", 10)).toEqual({ ok: true, slots: 1 });
  });

  it("refuses hours that leave a part slot, and says what to change", () => {
    const span = checkSpan("10:00", "13:00", 50);
    expect(span).toEqual({
      ok: false,
      message:
        "These hours do not divide exactly into 50-minute slots. Change the end time or the slot length.",
    });
  });

  it("refuses an end before the start, hours shorter than a slot and odd slot lengths", () => {
    expect(checkSpan("13:00", "10:00", 30)).toMatchObject({
      ok: false,
      message: /after the start/,
    });
    expect(checkSpan("10:00", "10:00", 30)).toMatchObject({
      ok: false,
      message: /after the start/,
    });
    expect(checkSpan("10:00", "10:20", 30)).toMatchObject({
      ok: false,
      message: /shorter than one slot/,
    });
    expect(checkSpan("10:00", "13:00", 5)).toMatchObject({ ok: false, message: /10 to 240/ });
    expect(checkSpan("10:00", "13:00", 300)).toMatchObject({ ok: false, message: /10 to 240/ });
    expect(checkSpan("10:00", "13:00", 22.5)).toMatchObject({ ok: false });
    expect(checkSpan("", "13:00", 30)).toMatchObject({ ok: false, message: "Enter a start time." });
    expect(checkSpan("24:00", "24:00", 30)).toMatchObject({
      ok: false,
      message: "Enter a start time.",
    });
    expect(checkSpan("10:00", "25:00", 30)).toMatchObject({
      ok: false,
      message: "Enter an end time.",
    });
  });

  it("checks the weekly hours form the same way and builds the API body", () => {
    const values = {
      weekday: "1",
      start_time: "10:00",
      end_time: "13:00",
      ends_midnight: false,
      slot_minutes: "30",
    };
    expect(windowSchema.safeParse(values).success).toBe(true);
    expect(windowBody(values)).toEqual({
      weekday: 1,
      start_time: "10:00",
      end_time: "13:00",
      slot_minutes: 30,
    });

    const bad = windowSchema.safeParse({ ...values, slot_minutes: "50" });
    expect(bad.success ? null : bad.error.issues[0]).toMatchObject({
      path: ["end_time"],
      message: expect.stringContaining("do not divide exactly into 50-minute slots"),
    });
    expect(windowSchema.safeParse({ ...values, slot_minutes: "abc" }).success).toBe(false);
    expect(windowSchema.safeParse({ ...values, slot_minutes: "5" }).success).toBe(false);
    expect(windowSchema.safeParse({ ...values, weekday: "8" }).success).toBe(false);
    expect(windowSchema.safeParse({ ...values, end_time: "" }).success).toBe(false);

    const midnight = { ...values, start_time: "22:00", end_time: "", ends_midnight: true };
    expect(windowSchema.safeParse(midnight).success).toBe(true);
    expect(windowBody(midnight).end_time).toBe("24:00");
  });
});

describe("meeting link", () => {
  it("accepts https links and an empty box", () => {
    expect(meetingLinkProblem("")).toBeNull();
    expect(meetingLinkProblem("   ")).toBeNull();
    expect(meetingLinkProblem("https://meet.google.com/abc-defg-hij")).toBeNull();
    expect(meetingLinkProblem("HTTPS://zoom.us/j/123?pwd=x")).toBeNull();
  });

  it.each([
    "http://meet.example.com/x",
    "meet.example.com/x",
    "javascript:alert(1)",
    "data:text/html,hi",
    "//meet.example.com/x",
  ])("refuses %j", (value) => {
    expect(meetingLinkProblem(value)).toBe("Enter a full link that starts with https://");
  });

  // The API's rule: the host shown is the host opened.
  it.each([
    ["https://user:pw@meet.example.com/x", /before the @ sign/],
    ["https://meet.example.com@evil.example/x", /before the @ sign/],
    ["https://meet.example.com\\@evil.example/x", /backslashes/],
    ["https://meet.example.com\\x", /backslashes/],
    ["https://meet.example.com/a b", /spaces/],
    ["https://meet.example.com/a\nb", /spaces/],
    ["https://", /full site name/],
    ["https://localhost/room", /full site name/],
    ["https://meet:8443/room", /full site name/],
    ["https://m\u0435et.google.com/abc", /plain English letters/],
    ["https://meet.google.com/caf\u00e9", /plain English letters/],
    ["https://meet.example.com/a\u0007b", /plain English letters/],
    ['https://meet.example.com/a"b', /not allowed/],
    ["https://meet.example.com/<b>", /not allowed/],
    ["https://-meet.example.com/x", /not allowed/],
    ["https://meet..example.com/x", /not allowed/],
  ])("refuses %j and says why", (value, why) => {
    expect(meetingLinkProblem(value)).toMatch(why);
  });

  it("accepts what the API accepts", () => {
    for (const link of [
      "https://meet.google.com/abc-defg-hij",
      "https://zoom.us/j/123?pwd=x#top",
      "https://xn--mnchen-3ya.example/room",
      "https://meet.example.com:8443/room",
      "https://teams.microsoft.com",
    ]) {
      expect(meetingLinkProblem(link)).toBeNull();
    }
  });

  it("refuses a link that is too long", () => {
    expect(meetingLinkProblem(`https://meet.example.com/${"a".repeat(500)}`)).toMatch(
      /500 characters/,
    );
  });

  it("needs a link before bookings can be accepted", () => {
    const issue = (values: { bio: string; meeting_url: string; accepts_bookings: boolean }) => {
      const result = profileSchema.safeParse(values);
      return result.success ? null : result.error.issues[0];
    };
    expect(issue({ bio: "", meeting_url: "", accepts_bookings: false })).toBeNull();
    expect(
      issue({ bio: "", meeting_url: "https://meet.example.com/x", accepts_bookings: true }),
    ).toBeNull();
    expect(issue({ bio: "", meeting_url: " ", accepts_bookings: true })).toMatchObject({
      path: ["meeting_url"],
      message: "Add a meeting link before you accept bookings.",
    });
    expect(
      issue({ bio: "x".repeat(1001), meeting_url: "", accepts_bookings: false }),
    ).toMatchObject({
      path: ["bio"],
    });
  });
});

const profile = (extra: Partial<TrainerProfile> = {}): TrainerProfile => ({
  user_id: TRAINER,
  full_name: "Asha Verma",
  bio: "",
  meeting_url: null,
  accepts_bookings: false,
  weekly_windows: 2,
  updated_at: null,
  ...extra,
});

describe("profile form", () => {
  it("shows a bad link under the field while typing, and does not send it", async () => {
    render(wrap(<ProfileForm scope={SELF} profile={profile()} />));
    const link = screen.getByLabelText("Meeting link");
    fireEvent.change(link, { target: { value: "http://meet.example.com/x" } });
    fireEvent.blur(link);
    expect(
      await screen.findByText("Enter a full link that starts with https://"),
    ).toBeInTheDocument();
    expect(link).toHaveAttribute("aria-invalid", "true");
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    await waitFor(() => expect(link).toHaveFocus());
    expect(calls.PUT).not.toHaveBeenCalled();
  });

  it("asks for a link, in the link field, before bookings are switched on", async () => {
    render(wrap(<ProfileForm scope={SELF} profile={profile()} />));
    fireEvent.click(screen.getByLabelText(/Accept bookings/));
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    expect(
      await screen.findByText("Add a meeting link before you accept bookings."),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("Meeting link")).toHaveFocus());
    expect(calls.PUT).not.toHaveBeenCalled();
  });

  it("puts the API's 'meeting link required' on the link field and focuses it", async () => {
    calls.PUT.mockResolvedValue(
      refused(422, "meeting_link_required", "Add a meeting link before accepting bookings."),
    );
    render(
      wrap(
        <ProfileForm
          scope={SELF}
          profile={profile({ meeting_url: "https://meet.example.com/x", accepts_bookings: true })}
        />,
      ),
    );
    fireEvent.change(screen.getByLabelText(/About/), { target: { value: "Interview practice." } });
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    await waitFor(() => expect(calls.PUT).toHaveBeenCalledTimes(1));
    expect(
      await screen.findByText("Add a meeting link before you accept bookings."),
    ).toBeInTheDocument();
    const link = screen.getByLabelText("Meeting link");
    await waitFor(() => expect(link).toHaveFocus());
    expect(link).toHaveAttribute("aria-invalid", "true");
    // The message is on the field, not repeated in a banner.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("saves the caller's own profile through the staff route", async () => {
    calls.PUT.mockResolvedValue(
      ok(
        profile({
          bio: "Hello",
          meeting_url: "https://meet.example.com/x",
          accepts_bookings: true,
        }),
      ),
    );
    render(wrap(<ProfileForm scope={SELF} profile={profile()} />));
    fireEvent.change(screen.getByLabelText(/About/), { target: { value: " Hello " } });
    fireEvent.change(screen.getByLabelText("Meeting link"), {
      target: { value: " https://meet.example.com/x " },
    });
    fireEvent.click(screen.getByLabelText(/Accept bookings/));
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    await waitFor(() => expect(calls.PUT).toHaveBeenCalledTimes(1));
    expect(calls.PUT.mock.calls[0]).toEqual([
      "/api/v1/staff/counselling/profile",
      { body: { bio: "Hello", meeting_url: "https://meet.example.com/x", accepts_bookings: true } },
    ]);
    expect(await screen.findByText("Saved. Bookings are open.")).toBeInTheDocument();
  });

  it("saves another trainer's profile through the admin route, with no link as null", async () => {
    calls.PUT.mockResolvedValue(ok(profile({ bio: "Hi" })));
    render(wrap(<ProfileForm scope={OTHER} profile={profile()} />));
    fireEvent.change(screen.getByLabelText(/About/), { target: { value: "Hi" } });
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    await waitFor(() => expect(calls.PUT).toHaveBeenCalledTimes(1));
    expect(calls.PUT.mock.calls[0]).toEqual([
      "/api/v1/admin/counselling/trainers/{user_id}/profile",
      {
        params: { path: { user_id: TRAINER } },
        body: { bio: "Hi", meeting_url: null, accepts_bookings: false },
      },
    ]);
  });
});

const hours = (extra: Partial<Window> = {}): Window => ({
  id: "0b6f4c1e-0000-4000-8000-0000000000c1",
  weekday: 1,
  start_time: "10:00",
  end_time: "13:00",
  slot_minutes: 30,
  slots: 6,
  ...extra,
});

describe("weekly hours", () => {
  it("lists hours under their day with the number of slots, and the week's total", () => {
    render(
      wrap(
        <WeeklyHours
          scope={SELF}
          windows={[
            hours(),
            hours({
              id: "w2",
              weekday: 3,
              start_time: "22:00",
              end_time: "24:00",
              slot_minutes: 60,
              slots: 2,
            }),
          ]}
        />,
      ),
    );
    expect(screen.getByText("8 slots a week.")).toBeInTheDocument();
    expect(screen.getByText("10:00 am to 1:00 pm")).toBeInTheDocument();
    expect(screen.getByText(/6 slots of 30 minutes/)).toBeInTheDocument();
    expect(screen.getByText("10:00 pm to midnight")).toBeInTheDocument();
    expect(screen.getByText(/hours must divide exactly into slots/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Add hours\s*on / })).toHaveLength(7);
    expect(screen.getAllByText("No hours.")).toHaveLength(5);
  });

  it("says so when there are none", () => {
    render(wrap(<WeeklyHours scope={SELF} windows={[]} />));
    expect(screen.getByText("No weekly hours yet, so students see no times.")).toBeInTheDocument();
  });

  it("shows the slot count while typing and blocks hours that do not divide", async () => {
    render(wrap(<WeeklyHours scope={SELF} windows={[]} />));
    fireEvent.click(screen.getByRole("button", { name: /^Add hours\s*on Tuesday$/ }));
    const dialog = await screen.findByRole("dialog", { name: "Add weekly hours" });
    expect(within(dialog).getByLabelText("Day")).toHaveValue("2");
    fireEvent.change(within(dialog).getByLabelText("From"), { target: { value: "10:00" } });
    fireEvent.change(within(dialog).getByLabelText("To"), { target: { value: "13:00" } });
    expect(
      await within(dialog).findByText("This gives 6 slots of 30 minutes each week."),
    ).toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText("Slot length"), { target: { value: "50" } });
    expect(
      await within(dialog).findAllByText(/do not divide exactly into 50-minute slots/),
    ).not.toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Add hours" }));
    await waitFor(() =>
      expect(within(dialog).getByLabelText("To")).toHaveAttribute("aria-invalid", "true"),
    );
    expect(calls.POST).not.toHaveBeenCalled();
  });

  it.each([
    [
      "availability_overlap",
      409,
      "These hours overlap other hours on the same day. Change the times.",
    ],
    [
      "too_many_windows",
      409,
      "That day already has the most sets of hours allowed. Remove one first.",
    ],
    [
      "invalid_window",
      422,
      "The hours must divide into whole slots. Change the end time or the slot length.",
    ],
  ])("keeps the form open and explains %s", async (code, status, message) => {
    calls.POST.mockResolvedValue(refused(status, code, message));
    render(wrap(<WeeklyHours scope={OTHER} windows={[]} />));
    fireEvent.click(screen.getByRole("button", { name: /^Add hours\s*on Monday$/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("From"), { target: { value: "10:00" } });
    fireEvent.change(within(dialog).getByLabelText("To"), { target: { value: "13:00" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add hours" }));
    await waitFor(() => expect(calls.POST).toHaveBeenCalledTimes(1));
    expect(calls.POST.mock.calls[0]).toEqual([
      "/api/v1/admin/counselling/trainers/{user_id}/availability",
      {
        params: { path: { user_id: TRAINER } },
        body: { weekday: 1, start_time: "10:00", end_time: "13:00", slot_minutes: 30 },
      },
    ]);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(message);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("changes existing hours with the caller's own route", async () => {
    calls.PUT.mockResolvedValue(ok(hours({ end_time: "14:00", slots: 8 })));
    render(wrap(<WeeklyHours scope={SELF} windows={[hours()]} />));
    fireEvent.click(screen.getByRole("button", { name: /^Edit\s*Monday 10:00 am to 1:00 pm$/ }));
    const dialog = await screen.findByRole("dialog", { name: "Change weekly hours" });
    expect(within(dialog).getByLabelText("From")).toHaveValue("10:00");
    fireEvent.change(within(dialog).getByLabelText("To"), { target: { value: "14:00" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save hours" }));
    await waitFor(() => expect(calls.PUT).toHaveBeenCalledTimes(1));
    expect(calls.PUT.mock.calls[0]).toEqual([
      "/api/v1/staff/counselling/availability/{window_id}",
      {
        params: { path: { window_id: hours().id } },
        body: { weekday: 1, start_time: "10:00", end_time: "14:00", slot_minutes: 30 },
      },
    ]);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});

const entry = (extra: Partial<AvailabilityException> = {}): AvailabilityException => ({
  id: "0b6f4c1e-0000-4000-8000-0000000000e1",
  on_date: "2026-12-31",
  kind: "unavailable",
  start_time: null,
  end_time: null,
  slot_minutes: null,
  note: null,
  booked_sessions: 0,
  ...extra,
});

describe("time off and extra hours", () => {
  it("words the warning for one and for several booked sessions", () => {
    expect(bookedWarning(0)).toBeNull();
    expect(bookedWarning(1)).toBe(
      "1 session is already booked in this time. Time off does not cancel them: cancel each one from My sessions.",
    );
    expect(bookedWarning(3)).toBe(
      "3 sessions are already booked in this time. Time off does not cancel them: cancel each one from My sessions.",
    );
    expect(bookedWarning(2, "All bookings")).toMatch(/cancel each one from All bookings\.$/);
  });

  it("warns on time off that has sessions booked in it", () => {
    render(
      wrap(
        <Exceptions
          scope={SELF}
          entries={[
            entry({ booked_sessions: 2, note: "<b>Leave</b>" }),
            entry({
              id: "e2",
              on_date: "2027-01-02",
              kind: "extra",
              start_time: "18:00",
              end_time: "20:00",
              slot_minutes: 30,
            }),
          ]}
        />,
      ),
    );
    expect(screen.getByRole("heading", { name: "Thu 31 Dec 2026, All day" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "2 sessions are already booked in this time. Time off does not cancel them: cancel each one from My sessions.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Sat 2 Jan 2027, 6:00 pm to 8:00 pm" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Slots of 30 minutes")).toBeInTheDocument();
    // A note is text, never markup.
    expect(screen.getByText("<b>Leave</b>")).toBeInTheDocument();
  });

  it("shows no warning when nothing is booked, and an empty state with no entries", () => {
    const { unmount } = render(wrap(<Exceptions scope={SELF} entries={[entry()]} />));
    expect(screen.queryByText(/already booked/)).not.toBeInTheDocument();
    unmount();
    render(wrap(<Exceptions scope={SELF} entries={[]} />));
    expect(screen.getByText(/Your weekly hours apply on every date/)).toBeInTheDocument();
  });

  it("checks the form for each kind and builds the API body", () => {
    const schema = exceptionSchema("2026-12-23");
    const base = {
      on_date: "2026-12-31",
      kind: "unavailable" as const,
      whole_day: true,
      start_time: "",
      end_time: "",
      ends_midnight: false,
      slot_minutes: "30",
      note: " Family event ",
    };
    const issue = (
      patch: Partial<Omit<typeof base, "kind">> & { kind?: "unavailable" | "extra" },
    ) => {
      const result = schema.safeParse({ ...base, ...patch });
      return result.success ? null : result.error.issues[0]?.message;
    };
    expect(issue({})).toBeNull();
    expect(exceptionBody({ ...base })).toEqual({
      on_date: "2026-12-31",
      kind: "unavailable",
      start_time: null,
      end_time: null,
      slot_minutes: null,
      note: "Family event",
    });
    expect(issue({ on_date: "2026-12-22" })).toBe("Choose today or a later date.");
    expect(issue({ on_date: "2026-12-23" })).toBeNull();
    expect(issue({ on_date: "2028-01-01" })).toBe("Choose a date within the next year.");
    expect(issue({ on_date: "" })).toBe("Choose a date.");
    expect(issue({ whole_day: false })).toBe("Enter a start time.");
    expect(issue({ whole_day: false, start_time: "14:00", end_time: "12:00" })).toBe(
      "The end time must be after the start time.",
    );
    expect(issue({ whole_day: false, start_time: "14:00", end_time: "16:00" })).toBeNull();
    // Part-day time off need not divide into slots.
    expect(issue({ whole_day: false, start_time: "14:00", end_time: "14:25" })).toBeNull();

    expect(issue({ kind: "extra" })).toBe("Enter a start time.");
    expect(
      issue({ kind: "extra", start_time: "18:00", end_time: "20:00", slot_minutes: "50" }),
    ).toMatch(/do not divide exactly/);
    expect(
      issue({ kind: "extra", start_time: "18:00", end_time: "20:00", slot_minutes: "" }),
    ).toMatch(/slot length/);
    const extra = {
      ...base,
      kind: "extra" as const,
      start_time: "18:00",
      end_time: "",
      ends_midnight: true,
      note: "",
    };
    expect(issue(extra)).toBeNull();
    expect(exceptionBody(extra)).toEqual({
      on_date: "2026-12-31",
      kind: "extra",
      start_time: "18:00",
      end_time: "24:00",
      slot_minutes: 30,
      note: null,
    });
  });
});

const NOW = Date.parse("2026-12-28T04:00:00Z");
const session = (extra: Partial<ActionBooking> = {}): ActionBooking => ({
  id: "0b6f4c1e-0000-4000-8000-000000000010",
  student_name: "Meera Nair",
  starts_at: "2026-12-28T04:30:00Z",
  status: "booked",
  ...extra,
});

describe("session actions", () => {
  it("offers Cancel before the start and the outcomes after it", () => {
    const { unmount } = render(wrap(<BookingActions booking={session()} now={NOW} />));
    expect(screen.getByRole("button", { name: /Cancel/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Mark completed/ })).not.toBeInTheDocument();
    unmount();

    render(wrap(<BookingActions booking={session()} now={Date.parse("2026-12-28T04:30:00Z")} />));
    expect(screen.queryByRole("button", { name: /Cancel/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Mark completed/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /No-show/ })).toBeInTheDocument();
  });

  it("lets an outcome be corrected, and offers nothing for a cancelled session", () => {
    const { unmount } = render(
      wrap(<BookingActions booking={session({ status: "completed" })} now={NOW + 3_600_000} />),
    );
    expect(screen.getByRole("button", { name: /Change to no-show/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /completed/ })).not.toBeInTheDocument();
    unmount();
    render(wrap(<BookingActions booking={session({ status: "cancelled" })} now={NOW} />));
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("in the admin list only cancels, whenever the session is still booked", () => {
    const { unmount } = render(
      wrap(<BookingActions booking={session()} now={NOW + 3_600_000} outcomes={false} />),
    );
    expect(screen.getByRole("button", { name: /Cancel/ })).toBeInTheDocument();
    unmount();
    render(
      wrap(<BookingActions booking={session({ status: "no_show" })} now={NOW} outcomes={false} />),
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("needs a reason to cancel", async () => {
    expect(reasonProblem("  ")).toMatch(/Give a reason/);
    expect(reasonProblem("x".repeat(501))).toMatch(/500 characters/);
    expect(reasonProblem("Unwell")).toBeNull();

    calls.POST.mockResolvedValue(
      ok({ id: session().id, status: "cancelled", cancelled_by: "trainer", cancelled_at: null }),
    );
    render(wrap(<BookingActions booking={session()} now={NOW} />));
    fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
    const dialog = await screen.findByRole("dialog", { name: "Cancel this session?" });
    expect(within(dialog).getByText(/Meera Nair, Mon 28 Dec, 10:00 am IST/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel session" }));
    expect(
      await within(dialog).findByText("Give a reason. The student is told why."),
    ).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Reason")).toHaveFocus();
    expect(calls.POST).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText("Reason"), {
      target: { value: " I am unwell " },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel session" }));
    await waitFor(() => expect(calls.POST).toHaveBeenCalledTimes(1));
    expect(calls.POST.mock.calls[0]).toEqual([
      "/api/v1/staff/counselling/bookings/{booking_id}/cancel",
      { params: { path: { booking_id: session().id } }, body: { reason: "I am unwell" } },
    ]);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("closes the cancel dialog and explains when the session changed meanwhile", async () => {
    calls.POST.mockResolvedValue(refused(409, "booking_state"));
    render(wrap(<BookingActions booking={session()} now={NOW} />));
    fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Reason"), { target: { value: "Unwell" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel session" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("alert")).toHaveTextContent(/has changed since the page loaded/);
  });

  it.each([
    ["session_not_started", /has not started yet/],
    ["booking_state", /has changed since the page loaded/],
  ])("explains %s when marking an outcome", async (code, message) => {
    calls.POST.mockResolvedValue(refused(409, code));
    render(wrap(<BookingActions booking={session()} now={NOW + 3_600_000} />));
    fireEvent.click(screen.getByRole("button", { name: /Mark completed/ }));
    await waitFor(() => expect(calls.POST).toHaveBeenCalledTimes(1));
    expect(calls.POST.mock.calls[0]).toEqual([
      "/api/v1/staff/counselling/bookings/{booking_id}/outcome",
      { params: { path: { booking_id: session().id } }, body: { status: "completed" } },
    ]);
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
  });
});

describe("what a refusal means for staff", () => {
  it("has its own words for the known codes", () => {
    const error = (status: number, code: string, message = "From the API.") =>
      new ApiError(status, { code, message });
    expect(staffProblem(error(409, "availability_overlap"))).toMatch(/overlap/);
    expect(staffProblem(error(409, "too_many_windows"))).toMatch(/most sets of hours/);
    expect(staffProblem(error(409, "too_many_exceptions"))).toMatch(/most entries/);
    expect(staffProblem(error(422, "meeting_link_required"))).toMatch(/Add a meeting link/);
    expect(staffProblem(error(422, "invalid_window", "The hours are shorter than one slot."))).toBe(
      "The hours are shorter than one slot.",
    );
    expect(staffProblem(error(422, "invalid_exception", "The date is in the past."))).toBe(
      "The date is in the past.",
    );
    expect(staffProblem(error(503, "server_error"))).toMatch(/try again/);
    expect(staffProblem(new Error("boom"))).toMatch(/Something went wrong/);
  });
});

describe("trainers list", () => {
  const trainer = (extra: Partial<TrainerState> = {}): TrainerState => ({
    user_id: TRAINER,
    full_name: "Asha Verma",
    role: "trainer",
    account_status: "active",
    has_profile: true,
    accepts_bookings: true,
    meeting_url: "https://meet.example.com/x",
    weekly_windows: 2,
    upcoming_bookings: 0,
    bookable: true,
    ...extra,
  });

  it("says why a trainer cannot be booked", () => {
    expect(notBookableReasons(trainer())).toEqual([]);
    expect(
      notBookableReasons(
        trainer({
          bookable: false,
          accepts_bookings: false,
          meeting_url: null,
          weekly_windows: 0,
          has_profile: false,
        }),
      ),
    ).toEqual(["Not accepting bookings", "No meeting link", "No weekly hours"]);
    expect(notBookableReasons(trainer({ bookable: false, account_status: "blocked" }))).toEqual([
      "The account is blocked",
    ]);
    expect(notBookableReasons(trainer({ bookable: false, weekly_windows: 0 }))).toEqual([
      "No weekly hours",
    ]);
  });
});

describe("booking filters", () => {
  it("reads only well-formed values from the address", () => {
    const filters = parseBookingFilters(
      new URLSearchParams(`status=booked&from=2026-12-01&to=2026-12-31&trainer=${TRAINER}&page=3`),
    );
    expect(filters).toEqual({
      status: "booked",
      from: "2026-12-01",
      to: "2026-12-31",
      trainer: TRAINER,
      page: 3,
    });
    expect(
      parseBookingFilters(
        new URLSearchParams("status=deleted&from=2026-02-30&to=<script>&trainer=1&page=-2"),
      ),
    ).toEqual({ status: null, from: null, to: null, trainer: null, page: 1 });
  });

  it("keeps a plain list's address plain and builds the API query", () => {
    const none = parseBookingFilters(new URLSearchParams());
    expect(serializeBookingFilters(none).toString()).toBe("");
    const some = { ...none, status: "no_show" as const, from: "2026-12-01", page: 2 };
    expect(serializeBookingFilters(some).toString()).toBe("status=no_show&from=2026-12-01&page=2");
    expect(bookingPageQuery(some)).toEqual({
      status: "no_show",
      from: "2026-12-01",
      to: undefined,
      limit: 25,
      offset: 25,
    });
  });

  it("builds the export link from the filters, without the page", () => {
    const none = parseBookingFilters(new URLSearchParams());
    expect(exportHref(none)).toBe("/api/v1/admin/counselling/bookings/export.csv");
    expect(
      exportHref({
        ...none,
        trainer: TRAINER,
        status: "booked",
        from: "2026-12-01",
        to: "2026-12-31",
        page: 4,
      }),
    ).toBe(
      `/api/v1/admin/counselling/bookings/export.csv?trainer_id=${TRAINER}&status=booked&from=2026-12-01&to=2026-12-31`,
    );
  });

  it("notices a range that runs backwards", () => {
    const none = parseBookingFilters(new URLSearchParams());
    expect(rangeIsBackwards({ ...none, from: "2026-12-10", to: "2026-12-01" })).toBe(true);
    expect(rangeIsBackwards({ ...none, from: "2026-12-01", to: "2026-12-01" })).toBe(false);
    expect(rangeIsBackwards({ ...none, from: "2026-12-10" })).toBe(false);
  });
});

describe("counselling tabs", () => {
  it("gives a trainer their own two pages and an admin all four", () => {
    const { unmount } = render(<CounsellingTabs current="sessions" />);
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([
      "/admin/counselling",
      "/admin/counselling/availability",
    ]);
    expect(screen.getByRole("link", { name: "My sessions" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    unmount();
    render(<CounsellingTabs current="trainers" adminTabs={ADMIN_COUNSELLING_TABS} />);
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([
      "/admin/counselling",
      "/admin/counselling/availability",
      "/admin/counselling/bookings",
      "/admin/counselling/trainers",
    ]);
  });
});

describe("role checks on the counselling pages", () => {
  const page = (path: string) =>
    readFileSync(join(process.cwd(), "src/app/admin", path, "page.tsx"), "utf8");
  /** The first statement of the page's function body. */
  const firstStatement = (text: string) =>
    /export default async function \w+\([^]*?\) \{\n\s*([^\n]+)/.exec(text)![1]!;

  it.each(["counselling", "counselling/availability"])(
    "%s admits trainers and admins, and checks before anything else",
    (path) => {
      expect(firstStatement(page(path))).toMatch(/await requireStaff\(\);$/);
      expect(page(path)).not.toMatch(/requireAdmin/);
    },
  );

  it.each(["counselling/bookings", "counselling/trainers", "counselling/trainers/[userId]"])(
    "%s is for admins only, and checks before anything else",
    (path) => {
      expect(firstStatement(page(path))).toBe("await requireAdmin();");
      expect(page(path)).not.toMatch(/requireStaff/);
    },
  );

  it("the trainer pages render nothing that is only for admins", () => {
    for (const path of ["counselling", "counselling/availability"]) {
      expect(page(path)).not.toMatch(/bookings-screen|trainers-screen/);
    }
  });
});
