import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeQueryClient } from "@/app/providers";
import { ToastProvider } from "@/components/ui/toast";
import { ApiError } from "@/lib/api/errors";

/*
 * Regression tests for the counselling findings of the Phase 3 browser QA and
 * security review: double taps, stale numbers in messages, lost focus, the
 * day buttons' names, the new refusals of the API, and the device check.
 */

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
import {
  BookingCard,
  cancelledLine,
  downloadCalendar,
  MOVED_REASON,
  wasMoved,
} from "@/features/counselling/booking-card";
import { CounsellingScreen } from "@/features/counselling/counselling-screen";
import {
  bookingProblem,
  freshBookingProblem,
  TOO_MANY_TODAY_MESSAGE,
  WAIT_MESSAGE,
  type BookingLimits,
} from "@/features/counselling/problems";
import type { Booking, Slot, Trainer } from "@/features/counselling/queries";
import { indiaToday } from "@/features/counselling/lib/time";
import { dayButtonName, SlotPicker } from "@/features/counselling/slot-picker";
import { httpsUrl, isPlainHttpsLink, meetingLink } from "@/features/home/access";

const ASHA = "0b6f4c1e-0000-4000-8000-0000000000a1";

const LIMITS: BookingLimits = {
  upcoming: 1,
  max_upcoming: 3,
  max_per_week: 2,
  min_notice_minutes: 60,
  cancel_cutoff_minutes: 120,
  max_reschedules: 1,
  horizon_days: 14,
};

const TRAINERS: Trainer[] = [{ trainer_id: ASHA, trainer_name: "Asha Verma", bio: "" }];

const slot = (starts_at: string): Slot => ({
  trainer_id: ASHA,
  trainer_name: "Asha Verma",
  starts_at,
  ends_at: new Date(Date.parse(starts_at) + 30 * 60_000).toISOString(),
});
const SLOTS: Slot[] = [slot("2026-12-28T04:30:00Z"), slot("2026-12-28T08:30:00Z")];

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
const refused = (status: number, code: string, headers: Record<string, string> = {}) => ({
  error: { error: { code, message: "Refused.", details: [] } },
  response: new Response(null, { status, headers }),
});

/** A request the test answers when it chooses to. */
function held<T>() {
  let release!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

let limitsNow: BookingLimits | "down" = LIMITS;
let bookingsNow: Booking[] = [];
const leave = vi.fn();

function serve() {
  calls.GET.mockImplementation(async (path: string) => {
    if (path === "/api/v1/counselling/limits") {
      return limitsNow === "down" ? refused(503, "server_error") : ok(limitsNow);
    }
    if (path === "/api/v1/counselling/bookings") {
      return ok({
        items: bookingsNow,
        page: { total: bookingsNow.length, limit: 100, offset: 0 },
      });
    }
    if (path === "/api/v1/counselling/trainers") return ok({ items: TRAINERS });
    if (path === "/api/v1/counselling/slots") {
      return ok({
        from_date: "2026-12-23",
        to_date: "2027-01-06",
        timezone: "Asia/Kolkata",
        slots: SLOTS,
      });
    }
    throw new Error(`unexpected GET ${path}`);
  });
}

/** One request went out, and no second one follows it. */
async function sentOnce(mock: { mock: { calls: unknown[] } }) {
  await waitFor(() => expect(mock.mock.calls).toHaveLength(1));
  for (let round = 0; round < 5; round += 1) await act(async () => Promise.resolve());
  expect(mock.mock.calls).toHaveLength(1);
}

const getsOf = (path: string) => calls.GET.mock.calls.filter((c) => c[0] === path);

function wrap(children: ReactNode) {
  const client = makeQueryClient(leave);
  client.setDefaultOptions({ queries: { retry: false }, mutations: { retry: false } });
  return (
    <QueryClientProvider client={client}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
}

const card = (b: Booking, extra: { movedTo?: Booking | null; upcoming?: boolean } = {}) =>
  render(
    wrap(
      <ul>
        <BookingCard
          booking={b}
          limits={LIMITS}
          upcoming={extra.upcoming ?? true}
          movedTo={extra.movedTo}
        />
      </ul>,
    ),
  );

async function pickAndReview() {
  fireEvent.click(await screen.findByRole("button", { name: "10:00 am" }));
  fireEvent.click(screen.getByRole("button", { name: "Review and book" }));
  return screen.findByRole("dialog", { name: "Book this session?" });
}

beforeEach(() => {
  calls.GET.mockReset();
  calls.POST.mockReset();
  leave.mockReset();
  limitsNow = LIMITS;
  bookingsNow = [];
  serve();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("A1: two taps on a confirm button send one request", () => {
  it("Confirm booking: one POST, the booking, and no error", async () => {
    const answer = held<ReturnType<typeof ok>>();
    calls.POST.mockReturnValue(answer.promise);
    render(wrap(<BookSession limits={LIMITS} trainers={TRAINERS} />));
    const dialog = await pickAndReview();
    const confirm = within(dialog).getByRole("button", { name: "Confirm booking" });

    // Both taps land before React has drawn the button as disabled.
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await sentOnce(calls.POST);

    answer.release(ok(booking(), 201));
    expect(await screen.findByText(/Booked: Mon 28 Dec, 10:00 am IST/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(calls.POST).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("the guard lets the next try through once the first has been answered", async () => {
    calls.POST.mockResolvedValueOnce(refused(503, "server_error")).mockResolvedValue(
      ok(booking(), 201),
    );
    render(wrap(<BookSession limits={LIMITS} trainers={TRAINERS} />));
    const dialog = await pickAndReview();
    const confirm = within(dialog).getByRole("button", { name: "Confirm booking" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(await within(dialog).findByRole("alert")).toBeInTheDocument();
    expect(calls.POST).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm booking" }));
    await waitFor(() => expect(calls.POST).toHaveBeenCalledTimes(2));
    // The retry carries the same key, so the API can never book twice.
    const key = (call: unknown[]) =>
      (call[1] as { params: { header: Record<string, string> } }).params.header["Idempotency-Key"];
    expect(key(calls.POST.mock.calls[1]!)).toBe(key(calls.POST.mock.calls[0]!));
  });

  it("Cancel session: one POST and no error after the success", async () => {
    const answer = held<ReturnType<typeof ok>>();
    calls.POST.mockReturnValue(answer.promise);
    card(booking());
    fireEvent.click(screen.getByRole("button", { name: /^Cancel/ }));
    const dialog = await screen.findByRole("dialog", { name: "Cancel this session?" });
    const confirm = within(dialog).getByRole("button", { name: "Cancel session" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await sentOnce(calls.POST);
    answer.release(ok(booking({ status: "cancelled", cancelled_by: "student" })));
    expect(
      await screen.findByText("Session cancelled. Your trainer has been told."),
    ).toBeInTheDocument();
    expect(calls.POST).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("Move session: one POST and no error after the success", async () => {
    const answer = held<ReturnType<typeof ok>>();
    calls.POST.mockReturnValue(answer.promise);
    card(booking());
    fireEvent.click(screen.getByRole("button", { name: /Reschedule/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("button", { name: "2:00 pm" }));
    const move = within(dialog).getByRole("button", { name: "Move session" });
    fireEvent.click(move);
    fireEvent.click(move);
    await sentOnce(calls.POST);
    answer.release(ok(booking({ starts_at: "2026-12-28T08:30:00Z", reschedule_count: 1 })));
    expect(await screen.findByText("Moved to Mon 28 Dec, 2:00 pm IST.")).toBeInTheDocument();
    expect(calls.POST).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("m4: a refusal is worded with the numbers as they are now", () => {
  it("too late to cancel: quotes the cut-off the academy has since changed", async () => {
    // The page loaded with a 2 hour cut-off; it is 6 hours now.
    limitsNow = { ...LIMITS, cancel_cutoff_minutes: 360 };
    calls.POST.mockResolvedValue(refused(409, "too_late_to_change"));
    card(booking());
    fireEvent.click(screen.getByRole("button", { name: /^Cancel/ }));
    const dialog = await screen.findByRole("dialog", { name: "Cancel this session?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel session" }));

    expect(await screen.findByText(/up to 6 hours before it begins/)).toBeInTheDocument();
    expect(screen.queryByText(/up to 2 hours before it begins/)).not.toBeInTheDocument();
    expect(getsOf("/api/v1/counselling/limits")).toHaveLength(1);
  });

  it("too late to book: quotes the notice needed now", async () => {
    limitsNow = { ...LIMITS, min_notice_minutes: 240 };
    calls.POST.mockResolvedValue(refused(409, "too_late_to_book"));
    render(wrap(<BookSession limits={LIMITS} trainers={TRAINERS} />));
    const dialog = await pickAndReview();
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm booking" }));
    expect(
      await screen.findByText(/must be booked at least 4 hours before it starts/),
    ).toBeInTheDocument();
  });

  it("a lowered limit: quotes the new limit, not the one on screen", async () => {
    limitsNow = { ...LIMITS, max_upcoming: 1 };
    calls.POST.mockResolvedValue(refused(409, "too_many_upcoming"));
    render(wrap(<BookSession limits={LIMITS} trainers={TRAINERS} />));
    const dialog = await pickAndReview();
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm booking" }));
    expect(
      await screen.findByText(
        "You can have 1 session booked at a time. Attend or cancel one before you book another.",
      ),
    ).toBeInTheDocument();
  });

  it("names no number when the limits cannot be read (never a stale one)", async () => {
    limitsNow = "down";
    const client = makeQueryClient(leave);
    const problem = await freshBookingProblem(
      client,
      new ApiError(409, { code: "too_late_to_change", message: "x" }),
    );
    expect(problem.message).toBe("It is too close to the start to cancel or move this session.");
    expect(problem.bookingChanged).toBe(true);
  });

  it("does not ask for the limits when the refusal has nothing to do with them", async () => {
    const client = makeQueryClient(leave);
    const problem = await freshBookingProblem(
      client,
      new ApiError(409, { code: "slot_taken", message: "x" }),
    );
    expect(problem.slotGone).toBe(true);
    expect(getsOf("/api/v1/counselling/limits")).toHaveLength(0);
  });
});

describe("D: the API's new refusals", () => {
  const error = (status: number, code: string, retryAfter: number | null = null) =>
    new ApiError(status, { code, message: "From the API." }, retryAfter);

  it("too_many_bookings_today: says to come back tomorrow, with nothing to retry", () => {
    expect(bookingProblem(error(429, "too_many_bookings_today"), LIMITS)).toMatchObject({
      message: "You have booked or moved sessions too many times today. Please try again tomorrow.",
      retryable: false,
      retryAfter: null,
    });
    expect(TOO_MANY_TODAY_MESSAGE).toMatch(/try again tomorrow/);
  });

  it("rate_limited: a short wait, taken from Retry-After", () => {
    expect(bookingProblem(error(429, "rate_limited", 7), LIMITS)).toMatchObject({
      message: "Please wait a moment and try again.",
      retryable: true,
      retryAfter: 7,
    });
    expect(bookingProblem(error(429, "rate_limited"), LIMITS).retryAfter).toBe(10);
    expect(WAIT_MESSAGE).toBe("Please wait a moment and try again.");
  });

  it("service_busy: retryable, with its wait", () => {
    expect(bookingProblem(error(503, "service_busy", 3), LIMITS)).toMatchObject({
      message: "WINGZHub is busy right now. Please wait a moment and try again.",
      retryable: true,
      retryAfter: 3,
    });
  });

  it("slot_not_available (also: the trainer is busy as a student) frees the choice", () => {
    expect(bookingProblem(error(409, "slot_not_available"), LIMITS)).toMatchObject({
      slotGone: true,
      retryable: false,
    });
  });

  it("booking too often today closes the confirm step and says so on the page", async () => {
    calls.POST.mockResolvedValue(refused(429, "too_many_bookings_today"));
    render(wrap(<BookSession limits={LIMITS} trainers={TRAINERS} />));
    const dialog = await pickAndReview();
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm booking" }));
    expect(await screen.findByText(TOO_MANY_TODAY_MESSAGE)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("rate limited: Confirm stays off for the seconds in Retry-After, then comes back", async () => {
    calls.POST.mockResolvedValueOnce(
      refused(429, "rate_limited", { "Retry-After": "5" }),
    ).mockResolvedValue(ok(booking(), 201));
    render(wrap(<BookSession limits={LIMITS} trainers={TRAINERS} />));
    const dialog = await pickAndReview();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm booking" }));
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(within(dialog).getByRole("alert")).toHaveTextContent(WAIT_MESSAGE);
    const confirm = () => within(dialog).getByRole("button", { name: "Confirm booking" });
    expect(confirm()).toBeDisabled();

    await act(() => vi.advanceTimersByTimeAsync(4_000));
    expect(confirm()).toBeDisabled();
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(confirm()).toBeEnabled();

    fireEvent.click(confirm());
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(calls.POST).toHaveBeenCalledTimes(2);
  });

  it("rate limited on cancel: the dialog stays, with the wait", async () => {
    calls.POST.mockResolvedValue(refused(429, "rate_limited", { "Retry-After": "3" }));
    card(booking());
    fireEvent.click(screen.getByRole("button", { name: /^Cancel/ }));
    const dialog = await screen.findByRole("dialog", { name: "Cancel this session?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel session" }));
    expect(await within(dialog).findByText(WAIT_MESSAGE)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Cancel session" })).toBeDisabled();
  });
});

describe("D: the device check on counselling calls", () => {
  const deviceRefusal = () => refused(403, "device_not_current");

  it("a list that is refused sends this device to the sign-in page, not to an error", async () => {
    calls.GET.mockImplementation(async () => deviceRefusal());
    render(wrap(<CounsellingScreen />));
    await waitFor(() => expect(leave).toHaveBeenCalled());
    const error = leave.mock.calls[0]![0] as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("device_not_current");
  });

  it("the real handler goes to /auth/expired?reason=device", async () => {
    const replace = vi.fn();
    vi.stubGlobal("location", { ...window.location, origin: "http://localhost", replace });
    const client = makeQueryClient();
    await client
      .fetchQuery({
        queryKey: ["x"],
        queryFn: () => Promise.reject(new ApiError(403, { code: "device_not_current" })),
        retry: false,
      })
      .catch(() => undefined);
    expect(replace).toHaveBeenCalledTimes(1);
    expect(String(replace.mock.calls[0]![0])).toBe("http://localhost/auth/expired?reason=device");
  });

  it("leaves other refusals alone", async () => {
    const replace = vi.fn();
    vi.stubGlobal("location", { ...window.location, origin: "http://localhost", replace });
    const client = makeQueryClient();
    await client
      .fetchQuery({
        queryKey: ["y"],
        queryFn: () => Promise.reject(new ApiError(403, { code: "feature_not_available" })),
        retry: false,
      })
      .catch(() => undefined);
    expect(replace).not.toHaveBeenCalled();
  });

  describe("the calendar file", () => {
    const fetchMock = vi.fn();
    beforeEach(() => {
      fetchMock.mockReset();
      vi.stubGlobal("fetch", fetchMock);
    });

    it("is fetched through our own API with the CSRF header, then saved", async () => {
      const created = vi.fn(() => "blob:calendar");
      const revoked = vi.fn();
      vi.stubGlobal(
        "URL",
        Object.assign(URL, { createObjectURL: created, revokeObjectURL: revoked }),
      );
      const clicked: { href: string; download: string }[] = [];
      const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
        this: HTMLAnchorElement,
      ) {
        clicked.push({ href: this.href, download: this.download });
      });
      fetchMock.mockResolvedValue(
        new Response("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n", {
          status: 200,
          headers: { "Content-Type": "text/calendar" },
        }),
      );

      await downloadCalendar(booking().id);

      const [address, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
      expect(address).toBe(
        "/api/v1/counselling/bookings/0b6f4c1e-0000-4000-8000-000000000010/calendar.ics",
      );
      expect(init.credentials).toBe("same-origin");
      expect(Object.keys(init.headers as Record<string, string>).length).toBe(1);
      expect(created).toHaveBeenCalledTimes(1);
      expect(clicked).toHaveLength(1);
      expect(clicked[0]!.download).toMatch(/\.ics$/);
      // Nothing is left in the page.
      expect(document.querySelector("a[download]")).toBeNull();
      click.mockRestore();
    });

    it("a device refusal signs this device out instead of showing raw JSON", async () => {
      fetchMock.mockImplementation(
        async () =>
          new Response(JSON.stringify({ error: { code: "device_not_current", message: "x" } }), {
            status: 403,
          }),
      );
      await expect(downloadCalendar(booking().id)).rejects.toMatchObject({
        status: 403,
        code: "device_not_current",
      });

      const replace = vi.fn();
      vi.stubGlobal("location", { ...window.location, origin: "http://localhost", replace });
      card(booking());
      fireEvent.click(screen.getByRole("button", { name: /Add to calendar/ }));
      await waitFor(() => expect(replace).toHaveBeenCalled());
      expect(String(replace.mock.calls[0]![0])).toContain("/auth/expired?reason=device");
      expect(screen.queryByText(/could not get the calendar file/)).not.toBeInTheDocument();
    });

    it("any other failure is said in plain words, and two taps fetch once", async () => {
      const answer = held<Response>();
      fetchMock.mockReturnValue(answer.promise);
      card(booking());
      const button = screen.getByRole("button", { name: /Add to calendar/ });
      fireEvent.click(button);
      fireEvent.click(button);
      await sentOnce(fetchMock);
      answer.release(new Response("{}", { status: 404 }));
      expect(
        await screen.findByText("We could not get the calendar file. Please try again."),
      ).toBeInTheDocument();
    });
  });
});

describe("m5: focus after a student cancels a session", () => {
  it("goes to the Past sessions heading once the session has moved there", async () => {
    bookingsNow = [booking()];
    render(wrap(<CounsellingScreen />));
    const cancelButton = await screen.findByRole("button", { name: /^Cancel/ });
    cancelButton.focus();
    fireEvent.click(cancelButton);
    const dialog = await screen.findByRole("dialog", { name: "Cancel this session?" });

    calls.POST.mockImplementation(async () => {
      bookingsNow = [booking({ status: "cancelled", cancelled_by: "student", can_change: false })];
      return ok(bookingsNow[0]);
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel session" }));

    // (The open dialog hides the page from the accessibility tree for now.)
    const heading = screen.getByRole("heading", { name: "Past sessions", hidden: true });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(document.activeElement).not.toBe(document.body);
    // The session is now listed under it.
    expect(await screen.findByText("Cancelled by you.")).toBeInTheDocument();
    expect(screen.getByText("No session booked")).toBeInTheDocument();
  });
});

describe("m6 and headings: the slot picker", () => {
  it("names a day button with its visible words first", () => {
    expect(dayButtonName("2026-12-23", "2026-12-23", 4)).toBe("Today 23 Dec, 4 open times");
    expect(dayButtonName("2026-12-28", "2026-12-23", 1)).toBe("Mon 28 Dec, 1 open time");
    expect(dayButtonName("2026-12-24", "2026-12-23", 0)).toBe("Thu 24 Dec, no open times");
  });

  it("every day button's accessible name starts with the text it shows", async () => {
    render(
      wrap(
        <SlotPicker
          idPrefix="t"
          trainerId={null}
          horizonDays={14}
          selected={null}
          onSelect={() => {}}
        />,
      ),
    );
    await screen.findByText("Open times on Mon 28 Dec");
    const days = within(screen.getByRole("group", { name: "Day" })).getAllByRole("button");
    expect(days).toHaveLength(15);
    for (const day of days) {
      const shown = [...day.querySelectorAll("span")].map((s) => s.textContent).join(" ");
      expect(day.getAttribute("aria-label")!.startsWith(shown)).toBe(true);
    }
    expect(days[0]).toHaveAttribute("aria-label", "Today 23 Dec, no open times");
  });

  it("puts Morning and Afternoon one level under the section heading, not two", async () => {
    render(
      wrap(
        <section>
          <h2>Book a session</h2>
          <SlotPicker
            idPrefix="t"
            trainerId={null}
            horizonDays={14}
            selected={null}
            onSelect={() => {}}
          />
        </section>,
      ),
    );
    expect(await screen.findByRole("heading", { level: 3, name: "Morning" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Afternoon" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 4 })).not.toBeInTheDocument();
  });
});

describe("C: a moved session in Past sessions", () => {
  const old = booking({
    id: "0b6f4c1e-0000-4000-8000-000000000011",
    status: "cancelled",
    cancelled_by: "student",
    cancel_reason: MOVED_REASON,
    can_change: false,
  });
  const next = booking({
    id: "0b6f4c1e-0000-4000-8000-000000000012",
    starts_at: "2026-12-29T08:30:00Z",
    ends_at: "2026-12-29T09:00:00Z",
    rescheduled_from: old.id,
    reschedule_count: 1,
  });

  it("says where it was moved to, and not that it was cancelled", () => {
    expect(cancelledLine(old, next)).toBe("Moved to Tue 29 Dec, 2:00 pm IST.");
    expect(wasMoved(old, next)).toBe(true);
    card(old, { movedTo: next, upcoming: false });
    expect(screen.getByText("Moved to Tue 29 Dec, 2:00 pm IST.")).toBeInTheDocument();
    expect(screen.getByText("Moved")).toBeInTheDocument();
    expect(screen.queryByText(/Cancelled/)).not.toBeInTheDocument();
  });

  it("without the new session on the page: moved to another time, still not cancelled", () => {
    expect(cancelledLine(old, null)).toBe("Moved to another time.");
    card(old, { upcoming: false });
    expect(screen.getByText("Moved to another time.")).toBeInTheDocument();
    expect(screen.queryByText(/Cancelled/)).not.toBeInTheDocument();
  });

  it("a real cancellation still says who cancelled and why", () => {
    const gone = booking({ status: "cancelled", cancelled_by: "trainer", cancel_reason: "Unwell" });
    expect(wasMoved(gone)).toBe(false);
    expect(cancelledLine(gone)).toBe("Cancelled by the trainer: Unwell");
    // A student who types the same words as a reason for a trainer's
    // cancellation is not shown as a move.
    expect(
      wasMoved(
        booking({ status: "cancelled", cancelled_by: "trainer", cancel_reason: MOVED_REASON }),
      ),
    ).toBe(false);
  });

  it("the screen pairs the old session with the new one", async () => {
    bookingsNow = [old, next];
    render(wrap(<CounsellingScreen />));
    expect(await screen.findByText("Moved to Tue 29 Dec, 2:00 pm IST.")).toBeInTheDocument();
  });
});

describe("D: which meeting links are shown, and where they go", () => {
  it("shows the host the Join link really opens", () => {
    card(booking({ meeting_url: "https://meet.google.com/abc-defg-hij" }));
    const link = screen.getByRole("link", { name: /Join/ });
    expect(link).toHaveAttribute("href", "https://meet.google.com/abc-defg-hij");
    expect(link).toHaveTextContent("Join (meet.google.com)");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it.each([
    "https://meet.google.com@evil.example/room",
    "https://user:pw@meet.example.com/x",
    "https://meet.example.com\\@evil.example/x",
    "https://meet.example.com\\evil",
    "https://meet.example.com/a\u0007b",
    "https://meet.example.com/a b",
    "https://m\u0435et.google.com/abc",
    "https://localhost/room",
    "https://meet.example.com/\u202Egnp.exe",
    'https://meet.example.com/"x',
  ])("shows no Join link for %j", (meeting_url) => {
    expect(meetingLink(meeting_url)).toBeNull();
    card(booking({ meeting_url }));
    expect(screen.queryByRole("link", { name: /Join/ })).not.toBeInTheDocument();
    expect(screen.getByText(/meeting link is not here yet/)).toBeInTheDocument();
  });

  it("httpsUrl refuses a user part, backslashes and control characters everywhere", () => {
    expect(httpsUrl("https://example.com/page?x=1")).toBe("https://example.com/page?x=1");
    for (const bad of [
      "https://good.example@evil.example/",
      "https://u:p@evil.example/",
      "https://good.example\\@evil.example/",
      "https://evil.example\\path",
      "https://evil.example/a\nb",
      "https://evil.example/a\tb",
      "https://evil.example/ a",
      "http://example.com/",
      "javascript:alert(1)",
    ]) {
      expect(httpsUrl(bad)).toBeNull();
    }
    // An "@" after the host is an ordinary part of a path.
    expect(httpsUrl("https://example.com/@handle")).toBe("https://example.com/@handle");
  });

  it("isPlainHttpsLink is the API's rule", () => {
    expect(isPlainHttpsLink("https://zoom.us/j/123?pwd=x")).toBe(true);
    expect(isPlainHttpsLink("https://xn--mnchen-3ya.example/room")).toBe(true);
    expect(isPlainHttpsLink("https://meet.example.com:8443/room")).toBe(true);
    expect(isPlainHttpsLink(`https://meet.example.com/${"a".repeat(500)}`)).toBe(false);
    expect(isPlainHttpsLink("https://meet.example.com/<b>")).toBe(false);
    expect(isPlainHttpsLink("https://münchen.example/room")).toBe(false);
    expect(isPlainHttpsLink("https://meet/room")).toBe(false);
  });
});

describe("the page arrives with its first data from the server", () => {
  // The server's clock when it asked: 23 Dec 2026, 3 pm in India.
  const NOW = Date.parse("2026-12-23T09:30:00Z");
  const seeded = () => ({
    now: NOW,
    limits: LIMITS,
    bookings: { items: [booking()], page: { total: 1, limit: 100, offset: 0 } },
    trainers: { items: TRAINERS },
    slots: { now: NOW, today: "2026-12-23", horizonDays: LIMITS.horizon_days, slots: SLOTS },
  });

  // The app's own client, with its own "how long is data fresh" (30 seconds):
  // that is what decides whether a screen asks again.
  const wrap = (children: ReactNode) => (
    <QueryClientProvider client={makeQueryClient(leave)}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );

  it("shows the sessions and the open times at once, and asks the API for nothing", async () => {
    vi.useFakeTimers({ now: NOW });
    render(wrap(<CounsellingScreen initial={seeded()} />));
    // Already there in the first drawing: no loading state, no waiting.
    expect(screen.queryByRole("status", { name: /^Loading/ })).not.toBeInTheDocument();
    expect(screen.getByText(/You have 1 of 3 sessions booked/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Reschedule/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "10:00 am" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Trainer" })).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(calls.GET).not.toHaveBeenCalled();
  });

  it("asks for whatever the server could not get, and only that", async () => {
    render(wrap(<CounsellingScreen initial={{ ...seeded(), bookings: undefined }} />));
    expect(screen.getByRole("status", { name: "Loading your sessions" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "No session booked" })).toBeInTheDocument();
    expect(getsOf("/api/v1/counselling/bookings")).toHaveLength(1);
    expect(getsOf("/api/v1/counselling/limits")).toHaveLength(0);
    expect(getsOf("/api/v1/counselling/trainers")).toHaveLength(0);
  });

  it("open times sent for another day are not used: the picker asks for today's", async () => {
    vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
    const stale = { ...seeded().slots, today: "2026-12-22" };
    render(wrap(<CounsellingScreen initial={{ ...seeded(), slots: stale }} />));
    expect(screen.getByRole("status", { name: "Loading open times" })).toBeInTheDocument();
    await waitFor(() => expect(getsOf("/api/v1/counselling/slots").length).toBeGreaterThan(0));
  });

  it("open times for 'any trainer' are not shown for a chosen trainer", async () => {
    render(
      wrap(
        <SlotPicker
          idPrefix="t"
          trainerId={ASHA}
          horizonDays={LIMITS.horizon_days}
          selected={null}
          onSelect={() => undefined}
          initial={{ ...seeded().slots, now: Date.now(), today: indiaToday() }}
        />,
      ),
    );
    expect(screen.getByRole("status", { name: "Loading open times" })).toBeInTheDocument();
    await waitFor(() => expect(getsOf("/api/v1/counselling/slots")).toHaveLength(1));
  });

  it("with nothing from the server the screen loads everything itself, as before", async () => {
    render(wrap(<CounsellingScreen />));
    expect(screen.getByRole("status", { name: "Loading your sessions" })).toBeInTheDocument();
    await waitFor(() => expect(getsOf("/api/v1/counselling/limits")).toHaveLength(1));
    expect(getsOf("/api/v1/counselling/bookings")).toHaveLength(1);
    expect(getsOf("/api/v1/counselling/trainers")).toHaveLength(1);
  });
});
