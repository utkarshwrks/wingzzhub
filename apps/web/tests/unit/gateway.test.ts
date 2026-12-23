// @vitest-environment node
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CSRF_HEADER, CSRF_HEADER_VALUE } from "@/lib/security";

/**
 * The same-origin gateway, called the way a browser (or an attacker's page
 * driving a browser) would call it. The API behind it is a stub.
 */

const getAccessToken = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ getAccessToken }));
vi.mock("@/lib/api/server", () => ({
  apiHeaders: async (token: string) => ({ Authorization: `Bearer ${token}` }),
}));
vi.mock("@/env.server", () => ({
  serverEnv: () => ({
    API_URL: "http://api.internal:8000",
    NODE_ENV: "production",
    STORAGE_ORIGINS: "https://acct.r2.cloudflarestorage.com",
  }),
}));

import { GET, POST } from "@/app/api/v1/[...path]/route";

const SITE = "http://localhost:3000";
const upstream = vi.fn<typeof fetch>();

function call(
  method: "GET" | "POST",
  path: string,
  init: { headers?: Record<string, string>; body?: BodyInit; duplex?: "half" } = {},
) {
  const request = new NextRequest(`${SITE}/api/v1/${path}`, { method, ...init } as never);
  const context = { params: Promise.resolve({ path: path.split("?")[0]!.split("/") }) };
  return (method === "GET" ? GET : POST)(request, context);
}

const ours = { origin: SITE, [CSRF_HEADER]: CSRF_HEADER_VALUE, "sec-fetch-site": "same-origin" };

beforeEach(() => {
  getAccessToken.mockReset().mockResolvedValue("token-1");
  upstream.mockReset().mockResolvedValue(new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", upstream);
});
afterEach(() => vi.unstubAllGlobals());

describe("gateway: requests started by another website", () => {
  it.each(["cross-site", "same-site"])(
    "refuses a %s GET (CSV export, lesson open) before touching the session or the API",
    async (site) => {
      const response = await call("GET", "admin/fees/export.csv?q=asha", {
        headers: { "sec-fetch-site": site },
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        error: {
          code: "csrf_failed",
          message: "This request was blocked for your safety.",
          request_id: null,
          details: [],
        },
      });
      expect(getAccessToken).not.toHaveBeenCalled();
      expect(upstream).not.toHaveBeenCalled();
    },
  );

  it("refuses a cross-site POST even with the right Origin and custom header", async () => {
    const response = await call("POST", "admin/students", {
      headers: { ...ours, "sec-fetch-site": "cross-site", "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each([
    ["a download link or <video src> on our own page", { "sec-fetch-site": "same-origin" }],
    ["an address typed by the user", { "sec-fetch-site": "none" }],
    ["a client that sends no Sec-Fetch-Site", {}],
  ])("still serves %s", async (_what, headers) => {
    const response = await call("GET", "admin/fees/export.csv?status=due", { headers });
    expect(response.status).toBe(200);
    expect(String(upstream.mock.calls[0]![0])).toBe(
      "http://api.internal:8000/api/v1/admin/fees/export.csv?status=due",
    );
  });

  it("still serves a same-origin write", async () => {
    const response = await call("POST", "me/session", {
      headers: { ...ours, "content-type": "application/json" },
      body: '{"a":1}',
    });
    expect(response.status).toBe(200);
    const sent = upstream.mock.calls[0]![1]!;
    expect(new TextDecoder().decode(sent.body as Uint8Array)).toBe('{"a":1}');
  });
});

describe("gateway: request size", () => {
  it("refuses an oversized declared length without reading the body or the session", async () => {
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(1024));
      },
    });
    const response = await call("POST", "uploads", {
      headers: { ...ours, "content-length": "1048577" },
      body,
      duplex: "half",
    });
    expect(response.status).toBe(413);
    expect((await response.json()).error.code).toBe("payload_too_large");
    // A stream fills its own one-chunk buffer when it is made; the gateway asks for nothing more.
    expect(pulls).toBeLessThanOrEqual(1);
    expect(getAccessToken).not.toHaveBeenCalled();
    expect(upstream).not.toHaveBeenCalled();
  });

  it("refuses a malformed Content-Length", async () => {
    const request = new NextRequest(`${SITE}/api/v1/uploads`, { method: "POST", headers: ours });
    request.headers.set("content-length", "12abc");
    const response = await POST(request, { params: Promise.resolve({ path: ["uploads"] }) });
    expect(response.status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("cuts off a chunked body (no declared length) at the cap", async () => {
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(256 * 1024));
      },
    });
    const response = await call("POST", "uploads", { headers: ours, body, duplex: "half" });
    expect(response.status).toBe(413);
    expect(pulls).toBeLessThan(12);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("sends no body with a GET", async () => {
    await call("GET", "me", { headers: { "sec-fetch-site": "same-origin" } });
    expect(upstream.mock.calls[0]![1]!.body).toBeUndefined();
  });
});

describe("gateway: redirects from the API", () => {
  const redirect = (location: string | null, status = 307) =>
    new Response(null, { status, headers: location === null ? {} : { location } });

  it("passes on a redirect to configured file storage", async () => {
    const target = "https://acct.r2.cloudflarestorage.com/b/key?X-Amz-Signature=abc";
    upstream.mockResolvedValue(redirect(target));
    const response = await call("GET", "media?token=abc");
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(target);
  });

  it.each([
    "https://evil.example/phish",
    "//evil.example/phish",
    "/login",
    "http://acct.r2.cloudflarestorage.com/b/key",
    "http://127.0.0.1:9000/b/key",
    null,
  ])("answers 502 instead of passing on a redirect to %j", async (location) => {
    upstream.mockResolvedValue(redirect(location));
    const response = await call("GET", "media?token=abc");
    expect(response.status).toBe(502);
    expect(response.headers.get("location")).toBeNull();
    expect((await response.json()).error).toMatchObject({ code: "bad_gateway", details: [] });
  });

  it("drops a Location header on an answer that is not a redirect", async () => {
    upstream.mockResolvedValue(
      new Response("{}", { status: 201, headers: { location: "https://evil.example/" } }),
    );
    const response = await call("POST", "admin/students", { headers: ours, body: "{}" });
    expect(response.status).toBe(201);
    expect(response.headers.get("location")).toBeNull();
  });
});

describe("gateway: how long it waits for the API", () => {
  const timeouts = vi.fn<typeof AbortSignal.timeout>();
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);
  let spy: { mockRestore: () => void };
  beforeEach(() => {
    timeouts.mockReset().mockImplementation(realTimeout);
    spy = vi.spyOn(AbortSignal, "timeout").mockImplementation(timeouts);
  });
  afterEach(() => spy.mockRestore());

  const waited = async (method: "GET" | "POST", path: string) => {
    await call(method, path, method === "POST" ? { headers: ours, body: "{}" } : {});
    expect(timeouts).toHaveBeenCalledTimes(1);
    expect(upstream.mock.calls[0]![1]!.signal).toBe(timeouts.mock.results[0]!.value);
    return timeouts.mock.calls[0]![0];
  };

  it.each([
    ["POST", "ai/interview/sessions"],
    ["POST", "ai/interview/sessions/s1/answers"],
    ["POST", "ai/extempore/sessions/e1/speech"],
    ["GET", "ai/status"],
  ] as const)("%s /%s: 25 seconds, longer than the API's own AI timeout", async (method, path) => {
    expect(await waited(method, path)).toBe(25_000);
  });

  it.each([
    ["GET", "counselling/slots"],
    ["POST", "counselling/bookings"],
    ["GET", "question-bank/questions"],
    ["GET", "admin/fees/export.csv"],
    // Only a first segment of exactly "ai" counts.
    ["GET", "aid/status"],
    ["GET", "admin/ai/usage"],
    ["GET", "AI/status"],
  ] as const)("%s /%s: 15 seconds, as before", async (method, path) => {
    expect(await waited(method, path)).toBe(15_000);
  });

  it("answers in our error shape when the API takes longer than that", async () => {
    upstream.mockRejectedValue(new DOMException("The operation timed out.", "TimeoutError"));
    const response = await call("POST", "ai/interview/sessions/s1/answers", {
      headers: ours,
      body: "{}",
    });
    expect(response.status).toBe(503);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("api_unreachable");
  });
});
