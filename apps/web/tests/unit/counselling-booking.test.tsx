import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import { ApiError, NetworkError } from "@/lib/api/errors";

const { calls } = vi.hoisted(() => ({ calls: { GET: vi.fn(), POST: vi.fn() } }));

vi.mock("@/lib/api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/client")>();
  return { ...actual, api: calls };
});
// "Now" is 23 Dec 2026, 11:30 am in India.
vi.mock("@/features/counselling/lib/use-now", () => ({
  useNow: () => Date.parse("2026-12-23T06:00:00Z"),
}));

import { BookSession } from "@/features/counselling/book-session";
import { BookingCard, calendarHref } from "@/features/counselling/booking-card";
import { isUpcoming, splitBookings } from "@/features/counselling/counselling-screen";
import {
  bookingProblem,
  SLOT_GONE_MESSAGE,
  type BookingLimits,
} from "@/features/counselling/problems";
import type { Booking, Slot, Trainer } from "@/features/counselling/queries";
import { SlotPicker } from "@/features/counselling/slot-picker";

const ASHA = "0b6f4c1e-0000-4000-8000-0000000000a1";
const RAVI = "0b6f4c1e-0000-4000-8000-0000000000b2";
const NOW = Date.parse("2026-12-23T06:00:00Z");

const LIMITS: BookingLimits = {
  upcoming: 1,
  max_upcoming: 3,
  max_per_week: 2,
  min_notice_minutes: 60,
  cancel_cutoff_minutes: 120,
  max_reschedules: 1,
  horizon_days: 14,
};

const TRAINERS: Trainer[] = [
  { trainer_id: ASHA, trainer_name: "Asha Verma", bio: "Placement prep and interviews." },
  { trainer_id: RAVI, trainer_name: "Ravi Kumar", bio: "" },
];

const slot = (starts_at: string, trainer_id = ASHA): Slot => ({
  trainer_id,
  trainer_name: trainer_id === ASHA ? "Asha Verma" : "Ravi Kumar",
  starts_at,
  ends_at: new Date(Date.parse(starts_at) + 30 * 60_000).toISOString(),
});

const SLOTS: Slot[] = [
  slot("2026-12-28T04:30:00Z"), // Mon 28 Dec, 10:00 am
  slot("2026-12-28T04:30:00Z", RAVI), // the same time with the other trainer
  slot("2026-12-28T08:30:00Z"), // 2:00 pm
  slot("2026-12-28T12:30:00Z"), // 6:00 pm
  slot("2026-12-29T18:45:00Z"), // Wed 30 Dec, 12:15 am in India
];

const booking = (extra: Partial<Booking> = {}): Booking => ({
  id: "0b6f4c1e-0000-4000-8000-000000000010",
  trainer_id: ASHA,
  trainer_name: "Asha Verma",
  starts_at: "2026-12-28T04:30:00Z",
  ends_at: "2026-12-28T05:00:00Z",
  status: "booked",
  topic: "Mock interview",
  meeting_url: "https://meet.example.com/asha",
  cancel_reason: null,
  cancelled_by: null,
  rescheduled_from: null,
  reschedule_count: 0,
  can_change: true,
  created_at: "2026-12-20T10:00:00Z",
  replayed: false,
  ...extra,
});

const ok = (data: unknown, status = 200) => ({ data, response: new Response(null, { status }) });
const refused = (status: number, code: string, message = "Refused.") => ({
  error: { error: { code, message, details: [] } },
  response: new Response(null, { status }),
});

/** What `/counselling/limits` answers now; a test changes it to show the numbers moved. */
let limitsNow: BookingLimits | "down" = LIMITS;
const limitsAnswer = () => (limitsNow === "down" ? refused(503, "server_error") : ok(limitsNow));

function serveSlots(slots: Slot[] = SLOTS) {
  calls.GET.mockImplementation(async (path: string, init?: { params?: { query?: unknown } }) => {
    if (path === "/api/v1/counselling/limits") return limitsAnswer();
    if (path === "/api/v1/counselling/slots") {
      const query = (init?.params?.query ?? {}) as { trainer_id?: string };
      const list = query.trainer_id
        ? slots.filter((s) => s.trainer_id === query.trainer_id)
        : slots;
      return ok({
        from_date: "2026-12-23",
        to_date: "2027-01-06",
        timezone: "Asia/Kolkata",
        slots: list,
      });
    }
    throw new Error(`unexpected GET ${path}`);
  });
}

const slotCalls = () => calls.GET.mock.calls.filter((c) => c[0] === "/api/v1/counselling/slots");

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

function Picker({
  onSelect = () => {},
  horizonDays = 14,
}: {
  onSelect?: (s: Slot | null) => void;
  horizonDays?: number;
}) {
  return (
    <SlotPicker
      idPrefix="t"
      trainers={TRAINERS}
      trainerId={null}
      onTrainerChange={() => {}}
      horizonDays={horizonDays}
      selected={null}
      onSelect={onSelect}
    />
  );
}

beforeEach(() => {
  calls.GET.mockReset();
  calls.POST.mockReset();
  limitsNow = LIMITS;
  calls.GET.mockImplementation(async (path: string) => {
    if (path === "/api/v1/counselling/limits") return limitsAnswer();
    throw new Error(`unexpected GET ${path}`);
  });
});

describe("slot picker", () => {
  it("opens on the first day with open times and groups them by part of the day", async () => {
    serveSlots();
    render(wrap(<Picker />));
    expect(screen.getByRole("status", { name: "Loading open times" })).toBeInTheDocument();

    expect(await screen.findByText("Open times on Mon 28 Dec")).toBeInTheDocument();
    const morning = screen.getByRole("group", { name: "Morning" });
    // Two trainers offer 10:00 am; the time is listed once.
    expect(within(morning).getAllByRole("button")).toHaveLength(1);
    expect(within(morning).getByRole("button", { name: "10:00 am" })).toBeInTheDocument();
    expect(
      within(screen.getByRole("group", { name: "Afternoon" })).getByRole("button", {
        name: "2:00 pm",
      }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("group", { name: "Evening" })).getByRole("button", {
        name: "6:00 pm",
      }),
    ).toBeInTheDocument();
  });

  it("asks for India dates from today to the horizon", async () => {
    serveSlots();
    render(wrap(<Picker />));
    await screen.findByText("Open times on Mon 28 Dec");
    expect(slotCalls()).toHaveLength(1);
    expect(slotCalls()[0]![1]).toEqual({
      params: { query: { from: "2026-12-23", to: "2027-01-06", trainer_id: undefined } },
    });
  });

  it("shows every day up to the horizon and switches off days with no open times", async () => {
    serveSlots();
    render(wrap(<Picker />));
    await screen.findByText("Open times on Mon 28 Dec");
    const days = within(screen.getByRole("group", { name: "Day" })).getAllByRole("button");
    expect(days).toHaveLength(15);
    expect(screen.getByRole("button", { name: "Today 23 Dec, no open times" })).toBeDisabled();
    const chosen = screen.getByRole("button", { name: "Mon 28 Dec, 3 open times" });
    expect(chosen).toHaveAttribute("aria-pressed", "true");
    expect(chosen).toBeEnabled();
  });

  it("puts a slot on its India day, not the day it has in UTC", async () => {
    serveSlots();
    render(wrap(<Picker />));
    await screen.findByText("Open times on Mon 28 Dec");
    // 18:45Z on the 29th is 12:15 am on the 30th in India.
    expect(screen.getByRole("button", { name: "Tue 29 Dec, no open times" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Wed 30 Dec, 1 open time" }));
    expect(screen.getByText("Open times on Wed 30 Dec")).toBeInTheDocument();
    expect(
      within(screen.getByRole("group", { name: "Morning" })).getByRole("button", {
        name: "12:15 am",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "10:00 am" })).not.toBeInTheDocument();
  });

  it("hands the chosen slot to the caller", async () => {
    serveSlots();
    const onSelect = vi.fn();
    render(wrap(<Picker onSelect={onSelect} />));
    fireEvent.click(await screen.findByRole("button", { name: "2:00 pm" }));
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ trainer_id: ASHA, starts_at: "2026-12-28T08:30:00Z" }),
    );
  });

  it("says so when nothing is open", async () => {
    serveSlots([]);
    render(wrap(<Picker />));
    expect(await screen.findByText("No open times in the next 14 days")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Look again" })).toBeInTheDocument();
  });

  it("says 'this week' for a one-week horizon", async () => {
    serveSlots([]);
    render(wrap(<Picker horizonDays={7} />));
    expect(await screen.findByText("No open times this week")).toBeInTheDocument();
  });

  it("offers a retry when the times cannot be loaded", async () => {
    calls.GET.mockResolvedValue(refused(503, "server_error"));
    render(wrap(<Picker />));
    expect(await screen.findByText(/could not load this list of open times/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

function keyOf(call: unknown[]): string {
  return (call[1] as { params: { header: { "Idempotency-Key": string } } }).params.header[
    "Idempotency-Key"
  ];
}

async function pickAndReview(time = "10:00 am") {
  fireEvent.click(await screen.findByRole("button", { name: time }));
  fireEvent.click(screen.getByRole("button", { name: "Review and book" }));
  return screen.findByRole("dialog", { name: "Book this session?" });
}

describe("booking a session", () => {
  it("shows the time in IST on the confirm step and books that exact slot", async () => {
    serveSlots();
    calls.POST.mockResolvedValue(ok(booking(), 201));
    render(wrap(<BookSession limits={LIMITS} trainers={TRAINERS} />));

    expect(screen.getByRole("button", { name: "Review and book" })).toBeDisabled();
    const dialog = await pickAndReview();
    expect(within(dialog).getByText("Mon 28 Dec, 10:00 am IST")).toBeInTheDocument();
    expect(within(dialog).getByText("10:00 am to 10:30 am")).toBeInTheDocument();
    expect(within(dialog).getByText("Asha Verma")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm booking" }));
    await waitFor(() => expect(calls.POST).toHaveBeenCalledTimes(1));
    const [path, init] = calls.POST.mock.calls[0]!;
    expect(path).toBe("/api/v1/counselling/bookings");
    expect((init as { body: unknown }).body).toEqual({
      trainer_id: ASHA,
      starts_at: "2026-12-28T04:30:00Z",
      topic: "",
    });
    expect(keyOf(calls.POST.mock.calls[0]!)).toMatch(/^[0-9a-f-]{36}$/);
    expect(
      await screen.findByText(/Booked: Mon 28 Dec, 10:00 am IST with Asha Verma/),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("sends the topic, trimmed, and refuses one that is too long", async () => {
    serveSlots();
    calls.POST.mockResolvedValue(ok(booking(), 201));
    render(wrap(<BookSession limits={LIMITS} trainers={TRAINERS} />));
    const topic = screen.getByLabelText(/Topic/);
    fireEvent.change(topic, { target: { value: "x".repeat(501) } });
    fireEvent.click(await screen.findByRole("button", { name: "10:00 am" }));
    expect(screen.getByText("Keep the topic to 500 characters or fewer.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review and book" })).toBeDisabled();

    fireEvent.change(topic, { target: { value: "  Resume gaps  " } });
    fireEvent.click(screen.getByRole("button", { name: "Review and book" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm booking" }));
    await waitFor(() => expect(calls.POST).toHaveBeenCalled());
    expect((calls.POST.mock.calls[0]![1] as { body: { topic: string } }).body.topic).toBe(
      "Resume gaps",
    );
  });

  it.each([
    ["slot_taken", "That time was just taken. Pick another."],
    ["slot_not_available", "That time was just taken. Pick another."],
    [
      "too_late_to_book",
      "That time is too soon to book now. A session must be booked at least 1 hour before it starts. Pick a later time.",
    ],
  ])("on %s it reloads the times and asks for another pick", async (code, message) => {
    serveSlots();
    calls.POST.mockResolvedValue(refused(409, code));
    render(wrap(<BookSession limits={LIMITS} trainers={TRAINERS} />));
    const dialog = await pickAndReview();
    const before = slotCalls().length;
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm booking" }));

    expect(await screen.findByText(message)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(slotCalls().length).toBeGreaterThan(before));
    // The old choice is dropped, so it cannot be sent again by mistake.
    expect(screen.getByRole("button", { name: "Review and book" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "10:00 am" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it.each([
    [
      "too_many_upcoming",
      "You can have 3 sessions booked at a time. Attend or cancel one before you book another.",
    ],
    ["weekly_limit", "You can book 2 sessions in one week. Pick a time in another week."],
    ["booking_clash", "You already have a session at that time. Pick another time."],
  ])("on %s it says why, with the numbers from the limits", async (code, message) => {
    serveSlots();
    calls.POST.mockResolvedValue(refused(409, code));
    render(wrap(<BookSession limits={LIMITS} trainers={TRAINERS} />));
    const dialog = await pickAndReview();
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm booking" }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("keeps the key for a retry and makes a new one each time the confirm step opens", async () => {
    serveSlots();
    calls.POST.mockResolvedValueOnce(refused(503, "server_error")).mockResolvedValue(
      ok(booking(), 201),
    );
    render(wrap(<BookSession limits={LIMITS} trainers={TRAINERS} />));

    // Open, go back, open again: nothing sent yet.
    let dialog = await pickAndReview();
    fireEvent.click(within(dialog).getByRole("button", { name: "Back" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Review and book" }));
    dialog = await screen.findByRole("dialog");

    // A failed try keeps the dialog open; trying again reuses the key.
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm booking" }));
    expect(await within(dialog).findByText(/could not reach WINGZHub/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm booking" }));
    await waitFor(() => expect(calls.POST).toHaveBeenCalledTimes(2));
    expect(keyOf(calls.POST.mock.calls[1]!)).toBe(keyOf(calls.POST.mock.calls[0]!));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    // A new booking gets a new key.
    dialog = await pickAndReview("2:00 pm");
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm booking" }));
    await waitFor(() => expect(calls.POST).toHaveBeenCalledTimes(3));
    expect(keyOf(calls.POST.mock.calls[2]!)).not.toBe(keyOf(calls.POST.mock.calls[0]!));
  });

  it("does not offer booking when the student already has the most sessions allowed", () => {
    serveSlots();
    render(wrap(<BookSession limits={{ ...LIMITS, upcoming: 3 }} trainers={TRAINERS} />));
    expect(screen.getByText("You cannot book another session yet")).toBeInTheDocument();
    expect(screen.getByText(/You have 3 sessions booked, and 3 is the most/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Review and book" })).not.toBeInTheDocument();
    expect(calls.GET).not.toHaveBeenCalled();
  });

  it("says so when no trainer is taking bookings", () => {
    render(wrap(<BookSession limits={LIMITS} trainers={[]} />));
    expect(screen.getByText("No trainer is taking bookings right now")).toBeInTheDocument();
    expect(calls.GET).not.toHaveBeenCalled();
  });

  it("asks for one trainer's times when one is chosen", async () => {
    serveSlots();
    render(wrap(<BookSession limits={LIMITS} trainers={TRAINERS} />));
    await screen.findByRole("button", { name: "10:00 am" });
    fireEvent.change(screen.getByLabelText("Trainer"), { target: { value: RAVI } });
    await waitFor(() =>
      expect(
        slotCalls().some(
          (c) =>
            (c[1] as { params: { query: { trainer_id?: string } } }).params.query.trainer_id ===
            RAVI,
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "2:00 pm" })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "10:00 am" })).toBeInTheDocument();
  });
});

describe("what a refusal means", () => {
  const error = (status: number, code: string, message = "From the API.") =>
    new ApiError(status, { code, message });

  it.each(["slot_taken", "slot_not_available"])("%s: the slot is gone", (code) => {
    const problem = bookingProblem(error(409, code), LIMITS);
    expect(problem).toMatchObject({
      message: SLOT_GONE_MESSAGE,
      slotGone: true,
      retryable: false,
    });
  });

  it("too_late_to_book: the slot is gone, and the notice needed is said", () => {
    expect(bookingProblem(error(409, "too_late_to_book"), LIMITS)).toMatchObject({
      message: expect.stringContaining("at least 1 hour before it starts"),
      slotGone: true,
      limitsChanged: true,
      retryable: false,
    });
    expect(bookingProblem(error(409, "too_late_to_book"), null).message).toBe(
      "That time is too soon to book now. Pick a later time.",
    );
  });

  it("uses the numbers from the limits, and manages without them", () => {
    expect(bookingProblem(error(409, "too_many_upcoming"), LIMITS)).toMatchObject({
      message: expect.stringContaining("3 sessions"),
      limitsChanged: true,
    });
    expect(bookingProblem(error(409, "too_many_upcoming"), null).message).toMatch(
      /most upcoming sessions/,
    );
    expect(
      bookingProblem(error(409, "weekly_limit"), { ...LIMITS, max_per_week: 1 }).message,
    ).toMatch(/1 session in one week/);
    expect(bookingProblem(error(409, "weekly_limit")).message).toMatch(/allowed in one week/);
  });

  it("explains the reschedule and cut-off refusals and asks for a refresh", () => {
    expect(bookingProblem(error(409, "no_more_reschedules"), LIMITS)).toMatchObject({
      message: "A session can be moved once. This one cannot be moved again.",
      bookingChanged: true,
    });
    expect(
      bookingProblem(error(409, "no_more_reschedules"), { ...LIMITS, max_reschedules: 2 }).message,
    ).toMatch(/moved 2 times/);
    expect(bookingProblem(error(409, "too_late_to_change"), LIMITS)).toMatchObject({
      message: expect.stringContaining("up to 2 hours before it begins"),
      bookingChanged: true,
    });
    expect(bookingProblem(error(409, "booking_state"), LIMITS)).toMatchObject({
      message: expect.stringContaining("has been refreshed"),
      bookingChanged: true,
      slotGone: false,
    });
  });

  it("treats a clash as a slot the student cannot have", () => {
    expect(bookingProblem(error(409, "booking_clash"), LIMITS)).toMatchObject({ slotGone: true });
  });

  it("keeps network and server trouble retryable, and passes on other refusals", () => {
    expect(bookingProblem(new NetworkError())).toMatchObject({ retryable: true });
    expect(bookingProblem(error(503, "server_error"))).toMatchObject({ retryable: true });
    expect(bookingProblem(error(409, "request_in_progress"))).toMatchObject({ retryable: true });
    expect(bookingProblem(new TypeError("boom"))).toMatchObject({ retryable: true });
    expect(bookingProblem(error(403, "feature_not_available")).message).toMatch(
      /enrolled students/,
    );
    expect(bookingProblem(error(422, "invalid_request", "Topic is too long."))).toMatchObject({
      message: "Topic is too long.",
      retryable: false,
    });
  });
});

describe("a session card", () => {
  const card = (b: Booking, upcoming = true, limits: BookingLimits | null = LIMITS) =>
    render(
      wrap(
        <ul>
          <BookingCard booking={b} limits={limits} upcoming={upcoming} />
        </ul>,
      ),
    );

  it("shows the time in IST, the trainer, the topic and the status", () => {
    card(booking());
    expect(screen.getByRole("heading", { name: "Mon 28 Dec, 10:00 am IST" })).toBeInTheDocument();
    expect(screen.getByText(/10:00 am to 10:30 am · with Asha Verma/)).toBeInTheDocument();
    expect(screen.getByText("Mock interview")).toBeInTheDocument();
    expect(screen.getByText("Booked")).toBeInTheDocument();
  });

  it("links an https meeting link safely, in a new tab", () => {
    card(booking());
    const join = screen.getByRole("link", { name: /Join/ });
    expect(join).toHaveAttribute("href", "https://meet.example.com/asha");
    expect(join).toHaveAttribute("target", "_blank");
    expect(join).toHaveAttribute("rel", "noopener noreferrer");
  });

  it.each([
    "http://meet.example.com/asha",
    "javascript:alert(document.cookie)",
    "data:text/html,<script>alert(1)</script>",
    "//meet.example.com/asha",
    "meet.example.com/asha",
    " https://meet.example.com/asha",
    "",
    null,
  ])("shows no Join link for %j", (meeting_url) => {
    card(booking({ meeting_url }));
    expect(screen.queryByRole("link", { name: /Join/ })).not.toBeInTheDocument();
    expect(screen.getByText(/meeting link is not here yet/)).toBeInTheDocument();
    for (const link of screen.queryAllByRole("link")) {
      expect(link.getAttribute("href")).toMatch(/^\/api\/v1\/counselling\/bookings\//);
    }
  });

  it("offers the calendar file from our own API", () => {
    expect(calendarHref(booking().id)).toBe(
      "/api/v1/counselling/bookings/0b6f4c1e-0000-4000-8000-000000000010/calendar.ics",
    );
    card(booking());
    // A button that fetches the file, not a bare link: see "the calendar file" below.
    expect(screen.queryByRole("link", { name: /Add to calendar/ })).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Add to calendar, the session on Mon 28 Dec, 10:00 am IST",
      }),
    ).toBeEnabled();
  });

  it("offers Reschedule and Cancel while the session can still be changed", () => {
    card(booking());
    expect(screen.getByRole("button", { name: /Reschedule/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Cancel/ })).toBeInTheDocument();
  });

  it("hides them after the cut-off and explains it with the number from the limits", () => {
    card(booking({ can_change: false }));
    expect(screen.queryByRole("button", { name: /Reschedule/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Cancel/ })).not.toBeInTheDocument();
    expect(screen.getByText(/possible up to 2 hours before the start/)).toBeInTheDocument();
    // Joining and the calendar file stay.
    expect(screen.getByRole("link", { name: /Join/ })).toBeInTheDocument();
  });

  it("hides Reschedule once the session has been moved as often as allowed", () => {
    card(booking({ reschedule_count: 1 }));
    expect(screen.queryByRole("button", { name: /Reschedule/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Cancel/ })).toBeInTheDocument();
    expect(screen.getByText(/cannot be moved again/)).toBeInTheDocument();
  });

  it("offers nothing for a past or cancelled session, and says who cancelled", () => {
    card(
      booking({
        status: "cancelled",
        cancelled_by: "trainer",
        cancel_reason: "Unwell",
        meeting_url: null,
      }),
      false,
    );
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByText("Cancelled by the trainer: Unwell")).toBeInTheDocument();
  });

  it("renders the trainer's and student's text as text, not markup", () => {
    const { container } = card(
      booking({
        trainer_name: '<img src=x onerror="alert(1)">',
        topic: "<script>alert(2)</script>",
      }),
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(screen.getByText("<script>alert(2)</script>")).toBeInTheDocument();
  });

  it("cancels with an optional reason and handles a refusal after the cut-off", async () => {
    calls.POST.mockResolvedValue(refused(409, "too_late_to_change"));
    card(booking());
    fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
    const dialog = await screen.findByRole("dialog", { name: "Cancel this session?" });
    fireEvent.change(within(dialog).getByLabelText(/Reason/), {
      target: { value: " Exam that day " },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel session" }));
    await waitFor(() => expect(calls.POST).toHaveBeenCalledTimes(1));
    expect(calls.POST.mock.calls[0]![0]).toBe("/api/v1/counselling/bookings/{booking_id}/cancel");
    expect(calls.POST.mock.calls[0]![1]).toEqual({
      params: { path: { booking_id: booking().id } },
      body: { reason: "Exam that day" },
    });
    expect(await screen.findByText(/up to 2 hours before it begins/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("moves a session to another slot of the same trainer", async () => {
    serveSlots();
    calls.POST.mockResolvedValue(
      ok(booking({ starts_at: "2026-12-28T08:30:00Z", reschedule_count: 1 })),
    );
    card(booking());
    fireEvent.click(screen.getByRole("button", { name: /Reschedule/ }));
    const dialog = await screen.findByRole("dialog", { name: "Move this session" });
    expect(within(dialog).queryByLabelText("Trainer")).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Move session" })).toBeDisabled();
    fireEvent.click(await within(dialog).findByRole("button", { name: "2:00 pm" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Move session" }));
    await waitFor(() => expect(calls.POST).toHaveBeenCalledTimes(1));
    expect(calls.POST.mock.calls[0]![0]).toBe(
      "/api/v1/counselling/bookings/{booking_id}/reschedule",
    );
    expect(calls.POST.mock.calls[0]![1]).toEqual({
      params: { path: { booking_id: booking().id } },
      body: { starts_at: "2026-12-28T08:30:00Z" },
    });
    // Only this trainer's times were asked for.
    expect(
      (slotCalls()[0]![1] as { params: { query: { trainer_id: string } } }).params.query.trainer_id,
    ).toBe(ASHA);
    expect(await screen.findByText("Moved to Mon 28 Dec, 2:00 pm IST.")).toBeInTheDocument();
  });

  it.each([
    ["no_more_reschedules", /cannot be moved again/],
    ["too_late_to_change", /too close to the start/],
    ["booking_state", /has been refreshed/],
  ])("closes the move dialog and explains %s", async (code, message) => {
    serveSlots();
    calls.POST.mockResolvedValue(refused(409, code));
    card(booking());
    fireEvent.click(screen.getByRole("button", { name: /Reschedule/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("button", { name: "2:00 pm" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Move session" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("alert")).toHaveTextContent(message);
  });

  it("keeps the move dialog open when the new time was just taken", async () => {
    serveSlots();
    calls.POST.mockResolvedValue(refused(409, "slot_taken"));
    card(booking());
    fireEvent.click(screen.getByRole("button", { name: /Reschedule/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("button", { name: "2:00 pm" }));
    const before = slotCalls().length;
    fireEvent.click(within(dialog).getByRole("button", { name: "Move session" }));
    expect(
      await within(dialog).findByText("That time was just taken. Pick another."),
    ).toBeInTheDocument();
    await waitFor(() => expect(slotCalls().length).toBeGreaterThan(before));
    expect(within(dialog).getByRole("button", { name: "Move session" })).toBeDisabled();
  });
});

describe("upcoming and past", () => {
  it("counts a booked session as upcoming until it ends", () => {
    expect(isUpcoming(booking(), NOW)).toBe(true);
    expect(isUpcoming(booking(), Date.parse("2026-12-28T04:45:00Z"))).toBe(true);
    expect(isUpcoming(booking(), Date.parse("2026-12-28T05:00:00Z"))).toBe(false);
    expect(isUpcoming(booking({ status: "cancelled" }), NOW)).toBe(false);
    expect(isUpcoming(booking({ status: "completed" }), NOW)).toBe(false);
  });

  it("lists upcoming sessions soonest first and past ones latest first", () => {
    const list = [
      booking({ id: "late", starts_at: "2027-01-02T04:30:00Z", ends_at: "2027-01-02T05:00:00Z" }),
      booking({ id: "soon" }),
      booking({
        id: "old",
        status: "completed",
        starts_at: "2026-12-01T04:30:00Z",
        ends_at: "2026-12-01T05:00:00Z",
      }),
      booking({
        id: "older",
        status: "no_show",
        starts_at: "2026-11-01T04:30:00Z",
        ends_at: "2026-11-01T05:00:00Z",
      }),
    ];
    const { upcoming, past } = splitBookings(list, NOW);
    expect(upcoming.map((b) => b.id)).toEqual(["soon", "late"]);
    expect(past.map((b) => b.id)).toEqual(["old", "older"]);
  });
});

describe("student counselling code", () => {
  const root = process.cwd();
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : [path];
    });
  }
  const sources = [
    ...files(join(root, "src/features/counselling")),
    ...files(join(root, "src/app/(student)/counselling")),
  ].map((file) => ({ file: file.slice(root.length + 1), text: readFileSync(file, "utf8") }));

  it("finds the student files", () => {
    expect(sources.length).toBeGreaterThan(5);
  });

  it.each(sources)("$file imports nothing from the admin area", ({ text }) => {
    expect(text).not.toMatch(/features\/admin|\.\.\/admin/);
  });

  it("checks the counselling feature before showing the page", () => {
    const page = sources.find((s) => s.file.endsWith("counselling/page.tsx"))!.text;
    expect(page).toMatch(/featureGate\(me\.features, "counselling"\)/);
  });
});
