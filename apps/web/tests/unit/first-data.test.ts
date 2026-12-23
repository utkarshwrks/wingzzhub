import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The server's head start for screens that then load in the browser (`seed`),
 * and asking for a page's data at the same time as "who is signed in"
 * (`early`). Neither may change who is let in or what a failure looks like.
 */

const { redirect } = vi.hoisted(() => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));
vi.mock("next/navigation", () => ({ redirect }));

import { early, seed } from "@/features/home/server-load";
import { ApiError, NetworkError } from "@/lib/api/errors";

const refuse = (status: number, code: string) => () =>
  Promise.reject(new ApiError(status, { code, message: "Refused." }));

beforeEach(() => {
  redirect.mockClear();
});

describe("seed: first data for a screen that loads in the browser", () => {
  it("hands over what the API answered", async () => {
    await expect(seed(async () => ({ items: [1, 2] }))).resolves.toEqual({ items: [1, 2] });
    expect(redirect).not.toHaveBeenCalled();
  });

  it.each([
    [
      "the account moved to another device",
      403,
      "device_not_current",
      "/auth/expired?reason=device",
    ],
    ["the account is on hold", 403, "account_blocked", "/auth/expired?reason=blocked"],
    ["the session has ended", 401, "unauthorized", "/auth/expired?reason=session"],
  ])("leaves for the sign-in page when %s", async (_name, status, code, to) => {
    await expect(seed(refuse(status, code))).rejects.toThrow(`NEXT_REDIRECT ${to}`);
    expect(redirect).toHaveBeenCalledExactlyOnceWith(to);
  });

  it.each([
    ["the section is not open to this person", refuse(403, "feature_not_available")],
    ["the person is not enrolled", refuse(403, "not_enrolled")],
    ["the tool is not set up", refuse(503, "ai_not_configured")],
    ["something is not found", refuse(404, "not_found")],
    ["the API is down", refuse(500, "server_error")],
    ["the API is busy", refuse(429, "rate_limited")],
    ["the network failed", () => Promise.reject(new NetworkError())],
    ["the call timed out", () => Promise.reject(new DOMException("Timed out", "TimeoutError"))],
  ])(
    "gives nothing, so the screen asks and decides for itself, when %s",
    async (_name, request) => {
      await expect(seed(request)).resolves.toBeUndefined();
      expect(redirect).not.toHaveBeenCalled();
    },
  );
});

describe("early: a request started before the sign-in check is awaited", () => {
  it("starts at once and gives its answer when awaited", async () => {
    const request = vi.fn(async () => "courses");
    const started = early(request);
    expect(request).toHaveBeenCalledTimes(1);
    await expect(started).resolves.toBe("courses");
  });

  it("a failure waits to be looked at: it is not an unhandled error, and is still thrown", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const started = early(refuse(500, "server_error"));
      // The sign-in check has its say first.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).not.toHaveBeenCalled();
      await expect(started).rejects.toBeInstanceOf(ApiError);
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});
