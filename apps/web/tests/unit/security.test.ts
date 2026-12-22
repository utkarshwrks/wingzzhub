import { describe, expect, it } from "vitest";

import {
  AttemptLimiter,
  buildCsp,
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  isForwardablePath,
  parseOrigins,
  passesCsrfCheck,
  safeNextPath,
} from "@/lib/security";

const ORIGINS = ["https://hub.example.com"];
const headers = (h: Record<string, string>) => new Headers(h);

describe("CSRF check", () => {
  it("lets reads through", () => {
    expect(passesCsrfCheck("GET", headers({}), ORIGINS)).toBe(true);
  });

  it("refuses a write from another site", () => {
    const h = headers({ origin: "https://evil.example", [CSRF_HEADER]: CSRF_HEADER_VALUE });
    expect(passesCsrfCheck("POST", h, ORIGINS)).toBe(false);
  });

  it("refuses a write with no Origin header", () => {
    expect(passesCsrfCheck("POST", headers({ [CSRF_HEADER]: CSRF_HEADER_VALUE }), ORIGINS)).toBe(
      false,
    );
  });

  it("refuses a same-origin write without the custom header (plain form post)", () => {
    expect(passesCsrfCheck("POST", headers({ origin: ORIGINS[0]! }), ORIGINS)).toBe(false);
  });

  it("accepts a same-origin write with the custom header", () => {
    const h = headers({ origin: ORIGINS[0]!, [CSRF_HEADER]: CSRF_HEADER_VALUE });
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect(passesCsrfCheck(method, h, ORIGINS)).toBe(true);
    }
  });
});

describe("safeNextPath (open redirect protection)", () => {
  it.each([
    ["/courses", "/courses"],
    ["/admin/students?page=2", "/admin/students?page=2"],
  ])("keeps %s", (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });

  it.each([
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "javascript:alert(1)",
    "courses",
    "",
    null,
    undefined,
  ])("rejects %s", (input) => {
    expect(safeNextPath(input, "/")).toBe("/");
  });
});

describe("API gateway path filter", () => {
  it("allows normal API paths", () => {
    expect(isForwardablePath(["admin", "students", "0b6f4c1e-0000-4000-8000-000000000001"])).toBe(
      true,
    );
  });

  it("forwards a file-style name such as an export", () => {
    expect(isForwardablePath(["admin", "fees", "export.csv"])).toBe(true);
  });

  it.each([
    [[]],
    [[".."]],
    [["."]],
    [["a", "..", "b"]],
    [["a..b"]],
    [[".a"]],
    [["a."]],
    [["a/b"]],
    [["a%2fb"]],
    [["a?b"]],
    [[""]],
    [["a".repeat(65)]],
  ])("refuses %j", (segments) => {
    expect(isForwardablePath(segments)).toBe(false);
  });
});

describe("Content Security Policy", () => {
  const base = { nonce: "abc123", supabaseOrigin: "https://x.supabase.co", turnstile: false };

  it("is strict in production", () => {
    const csp = buildCsp({ ...base, isDev: false });
    expect(csp).toContain("script-src 'self' 'nonce-abc123' 'strict-dynamic'");
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("upgrade-insecure-requests");
    // The browser may only connect to our own origin: never straight to Supabase or the API.
    expect(csp).toContain("connect-src 'self';");
  });

  it("never allows inline scripts", () => {
    const scriptSrc = buildCsp({ ...base, isDev: false })
      .split("; ")
      .find((d) => d.startsWith("script-src"));
    expect(scriptSrc).not.toContain("unsafe-inline");
  });

  it("allows the CAPTCHA frame only when it is switched on", () => {
    expect(buildCsp({ ...base, isDev: false })).toContain("frame-src 'none'");
    expect(buildCsp({ ...base, isDev: false, turnstile: true })).toContain(
      "frame-src https://challenges.cloudflare.com",
    );
  });
});

describe("storage origins in the CSP", () => {
  const base = {
    nonce: "abc123",
    supabaseOrigin: "https://x.supabase.co",
    turnstile: false,
    isDev: false,
  };

  it("adds the storage origin for uploads and media, and nothing else", () => {
    const csp = buildCsp({ ...base, storageOrigins: ["https://acct.r2.cloudflarestorage.com"] });
    expect(csp).toContain("connect-src 'self' https://acct.r2.cloudflarestorage.com;");
    expect(csp).toContain("media-src 'self' blob: https://acct.r2.cloudflarestorage.com;");
    expect(csp).not.toContain("*");
  });

  it("accepts only well-formed https origins", () => {
    expect(parseOrigins("https://a.example.com/path, http://b.example.com, nonsense, ")).toEqual([
      "https://a.example.com",
    ]);
    expect(parseOrigins("http://127.0.0.1:9000", true)).toEqual(["http://127.0.0.1:9000"]);
    expect(parseOrigins(undefined)).toEqual([]);
  });
});

describe("AttemptLimiter", () => {
  it("blocks after the limit and recovers in the next window", () => {
    let now = 0;
    const limiter = new AttemptLimiter(3, 1000, () => now);
    expect([1, 2, 3].map(() => limiter.allow("ip"))).toEqual([true, true, true]);
    expect(limiter.allow("ip")).toBe(false);
    expect(limiter.allow("other-ip")).toBe(true);
    now = 1000;
    expect(limiter.allow("ip")).toBe(true);
  });
});
