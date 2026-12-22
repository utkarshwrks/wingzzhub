import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";

const { post } = vi.hoisted(() => ({ post: vi.fn() }));

vi.mock("@/lib/api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/client")>();
  return { ...actual, api: { POST: post } };
});

import { PaymentForm, paymentSchema } from "@/features/admin/fees/payment-form";

const STUDENT = "0b6f4c1e-0000-4000-8000-000000000002";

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

const failed = () => ({
  error: { error: { code: "server_error", message: "Something broke. Try again.", details: [] } },
  response: new Response(null, { status: 503 }),
});
const recorded = () => ({
  data: { id: "p1", amount: "5000.00", replayed: false },
  response: new Response(null, { status: 201 }),
});

function keyOf(call: unknown[]): string {
  return (call[1] as { params: { header: { "Idempotency-Key": string } } }).params.header[
    "Idempotency-Key"
  ];
}

describe("payment form validation", () => {
  const schema = paymentSchema("2026-12-23");
  const valid = {
    amount: "5000",
    mode: "upi",
    enrollment_id: "",
    paid_on: "2026-12-23",
    reference: "",
    note: "",
  };
  const messageFor = (patch: Partial<typeof valid>) => {
    const result = schema.safeParse({ ...valid, ...patch });
    return result.success ? null : result.error.issues[0]?.message;
  };

  it("accepts rupees with up to two decimals", () => {
    expect(messageFor({})).toBeNull();
    expect(messageFor({ amount: "5000.5" })).toBeNull();
    expect(messageFor({ amount: " 12000.75 " })).toBeNull();
  });

  it.each(["", "abc", "5,000", "-50", "12.345", "1e3", "₹500", "5000."])(
    "refuses the amount %j",
    (amount) => {
      expect(messageFor({ amount })).toMatch(/amount in rupees/);
    },
  );

  it("refuses zero", () => {
    expect(messageFor({ amount: "0" })).toBe("The amount must be more than zero.");
    expect(messageFor({ amount: "0.00" })).toBe("The amount must be more than zero.");
  });

  it("accepts today and the past, refuses a future date", () => {
    expect(messageFor({ paid_on: "2026-12-23" })).toBeNull();
    expect(messageFor({ paid_on: "2025-01-01" })).toBeNull();
    expect(messageFor({ paid_on: "2026-12-24" })).toBe("The payment date cannot be in the future.");
    expect(messageFor({ paid_on: "2026-02-30" })).toBe("Enter the date it was paid.");
  });

  it("refuses a mode the API does not take", () => {
    expect(messageFor({ mode: "card" })).toBe("Choose how it was paid.");
  });
});

describe("PaymentForm", () => {
  beforeEach(() => post.mockReset());

  it("shows the problem inline and sends nothing when the amount is wrong", async () => {
    render(
      wrap(
        <PaymentForm
          studentId={STUDENT}
          studentName="Asha"
          enrollments={[]}
          onRecorded={vi.fn()}
        />,
      ),
    );
    fireEvent.change(screen.getByLabelText("Amount (₹)"), { target: { value: "five" } });
    fireEvent.click(screen.getByRole("button", { name: "Record payment" }));
    expect(await screen.findByText(/Enter the amount in rupees/)).toBeInTheDocument();
    expect(screen.getByLabelText("Amount (₹)")).toHaveAttribute("aria-invalid", "true");
    expect(post).not.toHaveBeenCalled();
  });

  it("sends the same Idempotency-Key again when a failed save is retried", async () => {
    post.mockResolvedValueOnce(failed()).mockResolvedValueOnce(recorded());
    const onRecorded = vi.fn();
    render(
      wrap(
        <PaymentForm
          studentId={STUDENT}
          studentName="Asha"
          enrollments={[]}
          onRecorded={onRecorded}
        />,
      ),
    );
    fireEvent.change(screen.getByLabelText("Amount (₹)"), { target: { value: "5000" } });

    fireEvent.click(screen.getByRole("button", { name: "Record payment" }));
    expect(await screen.findByText("The payment was not recorded")).toBeInTheDocument();
    expect(onRecorded).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Record payment" }));
    await waitFor(() => expect(onRecorded).toHaveBeenCalledTimes(1));

    expect(post).toHaveBeenCalledTimes(2);
    const [first, second] = post.mock.calls as unknown[][];
    expect(keyOf(first!)).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    expect(keyOf(second!)).toBe(keyOf(first!));
    expect(first![0]).toBe("/api/v1/admin/students/{student_id}/payments");
    expect((second![1] as { body: unknown }).body).toEqual({
      amount: "5000.00",
      mode: "upi",
      enrollment_id: null,
      paid_on: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as string,
      reference: null,
      note: null,
    });
  });

  it("uses a new key each time the form is opened", async () => {
    post.mockImplementation(() => Promise.resolve(recorded()));
    for (let i = 0; i < 2; i++) {
      const onRecorded = vi.fn();
      const view = render(
        wrap(
          <PaymentForm
            studentId={STUDENT}
            studentName="Asha"
            enrollments={[]}
            onRecorded={onRecorded}
          />,
        ),
      );
      fireEvent.change(screen.getByLabelText("Amount (₹)"), { target: { value: "100" } });
      fireEvent.click(screen.getByRole("button", { name: "Record payment" }));
      await waitFor(() => expect(onRecorded).toHaveBeenCalled());
      view.unmount();
    }
    const [first, second] = post.mock.calls as unknown[][];
    expect(keyOf(second!)).not.toBe(keyOf(first!));
  });

  it("explains a payment that was already saved instead of offering to record it again", async () => {
    post.mockResolvedValueOnce({
      error: {
        error: {
          code: "idempotency_key_reused",
          message: "This Idempotency-Key was already used.",
        },
      },
      response: new Response(null, { status: 409 }),
    });
    render(
      wrap(
        <PaymentForm
          studentId={STUDENT}
          studentName="Asha"
          enrollments={[]}
          onRecorded={vi.fn()}
        />,
      ),
    );
    fireEvent.change(screen.getByLabelText("Amount (₹)"), { target: { value: "5000" } });
    fireEvent.click(screen.getByRole("button", { name: "Record payment" }));
    expect(
      await screen.findByText(/A payment was already saved from this form/),
    ).toBeInTheDocument();
  });
});
