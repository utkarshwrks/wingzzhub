import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";

const { calls } = vi.hoisted(() => ({ calls: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn() } }));

vi.mock("@/lib/api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/client")>();
  return { ...actual, api: calls };
});

import type { Schemas } from "@/features/admin/queries";
import { OutboxSection } from "@/features/admin/settings/outbox-section";
import { SettingRow, SettingsScreen } from "@/features/admin/settings/settings-screen";
import {
  checkSettingValue,
  sendResultMessage,
  settingTitle,
  withUnit,
  type Setting,
} from "@/features/admin/settings/validation";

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

const setting = (extra: Partial<Setting> = {}): Setting => ({
  key: "booking_max_upcoming",
  value: 3,
  min_value: 1,
  max_value: 10,
  unit: "sessions",
  description: "The most sessions a student can have booked at one time.",
  updated_at: "2026-12-20T04:30:00Z",
  updated_by_name: "Priya Admin",
  ...extra,
});

beforeEach(() => {
  for (const fn of Object.values(calls)) fn.mockReset();
});

describe("setting value check", () => {
  const range = { min_value: 1, max_value: 10 };

  it("accepts whole numbers inside the range, ends included", () => {
    expect(checkSettingValue("1", range)).toEqual({ ok: true, value: 1 });
    expect(checkSettingValue(" 10 ", range)).toEqual({ ok: true, value: 10 });
    expect(checkSettingValue("-5", { min_value: -10, max_value: 0 })).toEqual({
      ok: true,
      value: -5,
    });
  });

  it.each(["0", "11", "-1", "999999999"])(
    "refuses %j as out of range, naming the range",
    (text) => {
      expect(checkSettingValue(text, range)).toEqual({
        ok: false,
        message: "Enter a number from 1 to 10.",
      });
    },
  );

  it.each(["5.5", "5.0", "1e1", "five", "5 sessions", "0x5", "1,000", "12345678901"])(
    "refuses %j as not a whole number",
    (text) => {
      expect(checkSettingValue(text, range)).toMatchObject({ ok: false, message: /whole number/ });
    },
  );

  it("asks for a number when the box is empty", () => {
    expect(checkSettingValue("  ", range)).toEqual({ ok: false, message: "Enter a number." });
  });

  it("words keys and units", () => {
    expect(settingTitle("booking_max_upcoming")).toBe("Booking max upcoming");
    expect(withUnit(30, "minutes")).toBe("30 minutes");
    expect(withUnit(30, "")).toBe("30");
  });
});

describe("a setting row", () => {
  const row = (s: Setting = setting()) =>
    render(
      wrap(
        <ul>
          <SettingRow setting={s} />
        </ul>,
      ),
    );

  it("shows the description, value with unit, allowed range and who saved it", () => {
    row();
    expect(screen.getByRole("heading", { name: "Booking max upcoming" })).toBeInTheDocument();
    expect(
      screen.getByText("The most sessions a student can have booked at one time."),
    ).toBeInTheDocument();
    expect(screen.getByText("3 sessions")).toBeInTheDocument();
    expect(
      screen.getByText(/Allowed: 1 to 10 sessions · Saved by Priya Admin, 20 Dec 2026/),
    ).toBeInTheDocument();
  });

  it("says so when nobody has changed it", () => {
    row(setting({ updated_by_name: null }));
    expect(screen.getByText(/Not changed yet/)).toBeInTheDocument();
  });

  it("checks the range while typing and never sends a value outside it", async () => {
    row();
    fireEvent.click(screen.getByRole("button", { name: /Change/ }));
    const input = screen.getByLabelText("New value (sessions)");
    expect(input).toHaveValue("3");
    expect(input).toHaveFocus();

    fireEvent.change(input, { target: { value: "99" } });
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a number from 1 to 10.");
    expect(input).toHaveAttribute("aria-invalid", "true");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(calls.PUT).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "2.5" } });
    expect(screen.getByRole("alert")).toHaveTextContent(/whole number/);
    fireEvent.submit(input.closest("form")!);
    expect(calls.PUT).not.toHaveBeenCalled();
  });

  it("saves a valid value as a number and shows it", async () => {
    calls.PUT.mockResolvedValue(ok(setting({ value: 5 })));
    row();
    fireEvent.click(screen.getByRole("button", { name: /Change/ }));
    fireEvent.change(screen.getByLabelText("New value (sessions)"), { target: { value: " 5 " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.PUT).toHaveBeenCalledTimes(1));
    expect(calls.PUT.mock.calls[0]).toEqual([
      "/api/v1/admin/settings/{key}",
      { params: { path: { key: "booking_max_upcoming" } }, body: { value: 5 } },
    ]);
    expect(await screen.findByText(/Saved: 5 sessions/)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByLabelText("New value (sessions)")).not.toBeInTheDocument(),
    );
  });

  it("does not call the API when the value is unchanged, and Cancel closes the editor", () => {
    row();
    fireEvent.click(screen.getByRole("button", { name: /Change/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(calls.PUT).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("New value (sessions)")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Change/ }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("3 sessions")).toBeInTheDocument();
  });

  it("keeps the editor open and explains when the API refuses the value", async () => {
    calls.PUT.mockResolvedValue(refused(422, "invalid_request", "value must be between 1 and 4"));
    row();
    fireEvent.click(screen.getByRole("button", { name: /Change/ }));
    fireEvent.change(screen.getByLabelText("New value (sessions)"), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That value was refused. Enter a whole number from 1 to 10.",
    );
    expect(screen.getByLabelText("New value (sessions)")).toHaveValue("8");
  });
});

describe("settings list", () => {
  it("lists every setting the API returns", async () => {
    calls.GET.mockResolvedValue(
      ok({
        items: [
          setting(),
          setting({
            key: "booking_horizon_days",
            value: 14,
            unit: "days",
            description: "How far ahead students can book.",
          }),
        ],
      }),
    );
    render(wrap(<SettingsScreen />));
    expect(await screen.findByText("How far ahead students can book.")).toBeInTheDocument();
    expect(screen.getByText("14 days")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Change/ })).toHaveLength(2);
    expect(calls.GET).toHaveBeenCalledWith("/api/v1/admin/settings");
  });

  it("offers a retry when the settings cannot be loaded", async () => {
    calls.GET.mockResolvedValue(refused(503, "server_error"));
    render(wrap(<SettingsScreen />));
    expect(await screen.findByText(/could not load this list of settings/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

type OutboxPage = Schemas["OutboxPage"];
const mail = (extra: Partial<Schemas["OutboxMail"]> = {}): Schemas["OutboxMail"] => ({
  id: "0b6f4c1e-0000-4000-8000-000000000031",
  kind: "booking_confirmed",
  status: "pending",
  attempts: 2,
  last_error: "<b>SMTP 451</b> try later",
  to_user_id: "0b6f4c1e-0000-4000-8000-000000000002",
  to_name: "Meera Nair",
  created_at: "2026-12-22T04:30:00Z",
  next_attempt_at: "2026-12-22T05:30:00Z",
  claimed_at: null,
  sent_at: null,
  ...extra,
});
const outbox = (extra: Partial<OutboxPage> = {}): OutboxPage => ({
  items: [mail()],
  page: { total: 1, limit: 25, offset: 0 },
  counts: { pending: 4, sending: 0, sent: 12, failed: 1 },
  sender_configured: true,
  ...extra,
});

describe("email outbox", () => {
  const NOT_SET_UP = "Email is not set up yet. Messages are waiting and will be sent once it is.";

  it("says when email is not set up", async () => {
    calls.GET.mockResolvedValue(ok(outbox({ sender_configured: false })));
    render(wrap(<OutboxSection />));
    expect(await screen.findByText(NOT_SET_UP)).toBeInTheDocument();
  });

  it("does not say it when email is set up, and shows the counts and the recent emails", async () => {
    calls.GET.mockResolvedValue(ok(outbox()));
    const { container } = render(wrap(<OutboxSection />));
    const table = await screen.findByRole("table", { name: "Recent emails" });
    expect(screen.queryByText(NOT_SET_UP)).not.toBeInTheDocument();

    const count = (label: string) =>
      screen.getAllByText(label).find((el) => el.tagName === "DT")!.nextElementSibling!.textContent;
    expect(count("Waiting")).toBe("4");
    expect(count("Sending")).toBe("0");
    expect(count("Sent")).toBe("12");
    expect(count("Failed")).toBe("1");

    const row = within(table).getAllByRole("row")[1]!;
    expect(within(row).getByText("Booking confirmed")).toBeInTheDocument();
    expect(within(row).getByText("Meera Nair")).toBeInTheDocument();
    expect(within(row).getByText("2")).toBeInTheDocument();
    // The mail server's error is shown as text, never as markup.
    expect(within(row).getByText("<b>SMTP 451</b> try later")).toBeInTheDocument();
    expect(container.querySelector("b")).toBeNull();
    expect(within(row).getByText(/Next try 22 Dec 2026/)).toBeInTheDocument();
  });

  it("sends the waiting emails and shows the counts that come back", async () => {
    calls.GET.mockResolvedValue(ok(outbox()));
    calls.POST.mockResolvedValue(
      ok({ configured: true, claimed: 4, sent: 3, retry_later: 1, gave_up: 0, unmarked: 0 }),
    );
    render(wrap(<OutboxSection />));
    fireEvent.click(await screen.findByRole("button", { name: "Send waiting emails now" }));
    await waitFor(() => expect(calls.POST).toHaveBeenCalledTimes(1));
    expect(calls.POST.mock.calls[0]).toEqual([
      "/api/v1/admin/outbox/send",
      { body: { limit: 20 } },
    ]);
    expect(
      await screen.findByText(
        "3 emails sent. 1 email could not be sent and will be tried again later.",
      ),
    ).toBeInTheDocument();
    // The list is reloaded after sending.
    await waitFor(() => expect(calls.GET.mock.calls.length).toBeGreaterThan(1));
  });

  it("filters by status", async () => {
    calls.GET.mockResolvedValue(ok(outbox()));
    render(wrap(<OutboxSection />));
    fireEvent.change(await screen.findByLabelText("Show"), { target: { value: "failed" } });
    await waitFor(() =>
      expect(calls.GET).toHaveBeenLastCalledWith("/api/v1/admin/outbox", {
        params: { query: { status: "failed", limit: 25, offset: 0 } },
      }),
    );
  });

  it("words every result of sending", () => {
    const result = (extra: Partial<Schemas["SendOutboxResult"]>) =>
      sendResultMessage({
        configured: true,
        claimed: 0,
        sent: 0,
        retry_later: 0,
        gave_up: 0,
        unmarked: 0,
        ...extra,
      });
    expect(result({ configured: false })).toEqual({
      tone: "warning",
      text: "Email is not set up yet, so nothing was sent. The messages are still waiting.",
    });
    expect(result({})).toEqual({ tone: "info", text: "No emails were due to be sent." });
    expect(result({ claimed: 1, sent: 1 })).toEqual({ tone: "success", text: "1 email sent." });
    expect(result({ claimed: 5, sent: 2, retry_later: 1, gave_up: 1, unmarked: 1 })).toMatchObject({
      tone: "warning",
      text: expect.stringMatching(
        /^2 emails sent\. 1 email could not be sent.*1 email failed for good.*1 email may have gone out/,
      ),
    });
  });
});

describe("the settings page", () => {
  it("is for admins only, and checks before anything else", () => {
    const text = readFileSync(join(process.cwd(), "src/app/admin/settings/page.tsx"), "utf8");
    const first = /export default async function \w+\([^]*?\) \{\n\s*([^\n]+)/.exec(text)![1];
    expect(first).toBe("await requireAdmin();");
    expect(text).not.toMatch(/requireStaff/);
  });
});
