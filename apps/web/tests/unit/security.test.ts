import { describe, expect, it } from "vitest";

import { isLinkedInUrl } from "@/lib/linkedin-url";
import {
  AttemptLimiter,
  buildCsp,
  clientIpFromHeaders,
  contentLengthProblem,
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  isAllowedRedirect,
  isCrossSiteRequest,
  isForwardablePath,
  isWritingPictureLink,
  waitsOnModel,
  isIpAddress,
  isMediaLink,
  isSubmissionFileLink,
  maskEmail,
  parseOrigins,
  passesCsrfCheck,
  readBodyCapped,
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

describe("cross-site requests (Sec-Fetch-Site)", () => {
  it.each(["same-origin", "none", "Same-Origin"])("lets our own pages through: %s", (site) => {
    expect(isCrossSiteRequest(headers({ "sec-fetch-site": site }))).toBe(false);
  });

  it("lets a client that sends no such header fall through to the other checks", () => {
    expect(isCrossSiteRequest(headers({}))).toBe(false);
  });

  it.each(["cross-site", "same-site", "garbage"])("refuses another site: %s", (site) => {
    expect(isCrossSiteRequest(headers({ "sec-fetch-site": site }))).toBe(true);
  });
});

describe("links returned by the API", () => {
  it("accepts only a media link on our own site", () => {
    expect(isMediaLink("/api/v1/media?token=abc.DEF_123-x")).toBe(true);
  });

  it.each([
    "//evil.example/api/v1/media?token=abc",
    "https://evil.example/api/v1/media?token=abc",
    "http://localhost:3000/api/v1/media?token=abc",
    "/auth/expired",
    "/auth/expired?x=/api/v1/media?token=abc",
    "/api/v1/media/../admin/fees/export.csv?token=abc",
    "/api/v1/admin/fees/export.csv?token=abc",
    "/api/v1/media?token=",
    "/api/v1/media?token=abc#x",
    "/api/v1/media?token=abc&next=//evil.example",
    "/api/v1/media?token=abc def",
    "\\/api/v1/media?token=abc",
    " /api/v1/media?token=abc",
    "javascript:alert(1)",
    "",
    null,
    undefined,
    42,
  ])("refuses %j as a media link", (url) => {
    expect(isMediaLink(url)).toBe(false);
  });

  it("accepts only the staff file route for a submission file", () => {
    expect(isSubmissionFileLink("/api/v1/staff/submission-files?token=abc.DEF")).toBe(true);
    expect(isSubmissionFileLink("/api/v1/media?token=abc")).toBe(false);
    expect(isSubmissionFileLink("//evil.example/api/v1/staff/submission-files?token=a")).toBe(
      false,
    );
    expect(isSubmissionFileLink("https://evil.example/")).toBe(false);
    expect(isSubmissionFileLink("/auth/expired")).toBe(false);
  });
});

describe("redirects passed on by the gateway", () => {
  const storage = ["https://acct.r2.cloudflarestorage.com"];

  it("allows an https address on a configured storage origin", () => {
    expect(
      isAllowedRedirect(
        "https://acct.r2.cloudflarestorage.com/bucket/key?X-Amz-Signature=1",
        storage,
      ),
    ).toBe(true);
  });

  it.each([
    "https://evil.example/file",
    "https://acct.r2.cloudflarestorage.com.evil.example/file",
    "https://acct.r2.cloudflarestorage.com@evil.example/file",
    "http://acct.r2.cloudflarestorage.com/file",
    "//acct.r2.cloudflarestorage.com/file",
    "/login",
    "javascript:alert(1)",
    "https:/\\evil.example",
    "",
    null,
    undefined,
  ])("refuses %j", (location) => {
    expect(isAllowedRedirect(location, storage)).toBe(false);
  });

  it("allows plain http only for storage on this machine that is in the list", () => {
    const local = ["http://127.0.0.1:9000", "http://localhost:9000"];
    expect(isAllowedRedirect("http://127.0.0.1:9000/b/k", local)).toBe(true);
    expect(isAllowedRedirect("http://localhost:9000/b/k", local)).toBe(true);
    expect(isAllowedRedirect("http://127.0.0.1:9001/b/k", local)).toBe(false);
    expect(isAllowedRedirect("http://127.0.0.1:9000/b/k", [])).toBe(false);
    expect(isAllowedRedirect("http://storage.internal/b/k", ["http://storage.internal"])).toBe(
      false,
    );
  });
});

describe("request size cap", () => {
  it("judges the declared length before reading anything", () => {
    expect(contentLengthProblem(null, 100)).toBeNull();
    expect(contentLengthProblem("100", 100)).toBeNull();
    expect(contentLengthProblem("101", 100)).toBe("too_large");
    expect(contentLengthProblem("99999999999999", 100)).toBe("too_large");
    for (const bad of ["", "abc", "-1", "1e9", "10, 10", "0x10", "1".repeat(40)]) {
      expect(contentLengthProblem(bad, 100)).toBe("malformed");
    }
  });

  const stream = (chunks: number[], onPull?: () => void) => {
    let i = 0;
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        onPull?.();
        if (i < chunks.length) controller.enqueue(new Uint8Array(chunks[i++]!).fill(7));
        else controller.close();
      },
    });
  };

  it("reads a body that fits", async () => {
    const body = await readBodyCapped(stream([40, 60]), 100);
    expect(body?.byteLength).toBe(100);
    expect(body?.[99]).toBe(7);
    expect((await readBodyCapped(null, 100))?.byteLength).toBe(0);
  });

  it("stops reading a chunked body as soon as it passes the cap", async () => {
    let pulls = 0;
    const endless = stream(
      Array.from({ length: 1000 }, () => 60),
      () => (pulls += 1),
    );
    expect(await readBodyCapped(endless, 100)).toBeNull();
    expect(pulls).toBeLessThan(10);
  });
});

describe("client address", () => {
  it.each(["203.0.113.7", "0.0.0.0", "255.255.255.255", "2001:db8::1", "::1", "::ffff:1.2.3.4"])(
    "accepts %s",
    (ip) => expect(isIpAddress(ip)).toBe(true),
  );

  it.each([
    "256.1.1.1",
    "1.2.3",
    "1.2.3.4:80",
    "[::1]",
    "2001:db8:::1",
    "1:2:3:4:5:6:7:8:9",
    "gggg::1",
    "unknown",
    "<script>",
    "",
  ])("refuses %j", (ip) => expect(isIpAddress(ip)).toBe(false));

  it("never takes the left-most X-Forwarded-For entry, which the caller chooses", () => {
    const forged = headers({ "x-forwarded-for": "1.1.1.1, 9.9.9.9, 203.0.113.7" });
    expect(clientIpFromHeaders(forged)).toBe("203.0.113.7");
    expect(clientIpFromHeaders(forged, "x-forwarded-for", 2)).toBe("9.9.9.9");
    // More hops than entries: nothing trustworthy to read.
    expect(clientIpFromHeaders(forged, "x-forwarded-for", 4)).toBeNull();
    // A nonsense hop count falls back to the right-most entry.
    expect(clientIpFromHeaders(forged, "x-forwarded-for", 0)).toBe("203.0.113.7");
  });

  it("reads only the header it was told to trust", () => {
    const h = headers({
      "x-forwarded-for": "1.1.1.1",
      "x-real-ip": "2.2.2.2",
      "cf-connecting-ip": "203.0.113.7",
    });
    expect(clientIpFromHeaders(h, "cf-connecting-ip")).toBe("203.0.113.7");
    expect(clientIpFromHeaders(h, "fly-client-ip")).toBeNull();
    expect(clientIpFromHeaders(h, "x-vercel-forwarded-for")).toBeNull();
  });

  it("gives null for anything that is not an address", () => {
    expect(clientIpFromHeaders(headers({ "x-forwarded-for": '1.1.1.1, evil"key' }))).toBeNull();
    expect(
      clientIpFromHeaders(headers({ "x-real-ip": "1.1.1.1, 2.2.2.2" }), "x-real-ip"),
    ).toBeNull();
    expect(clientIpFromHeaders(headers({ "x-forwarded-for": "" }))).toBeNull();
    expect(clientIpFromHeaders(headers({}))).toBeNull();
    expect(clientIpFromHeaders(headers({ "x-forwarded-for": "2001:DB8::1" }))).toBe("2001:db8::1");
  });
});

describe("strict LinkedIn link", () => {
  it.each([
    "https://www.linkedin.com/in/asha-verma",
    "https://linkedin.com/in/asha",
    "https://in.linkedin.com/in/asha?x=1",
  ])("accepts %s", (url) => expect(isLinkedInUrl(url)).toBe(true));

  it.each([
    "https://www.linkedin.com@evil.example/",
    "https://user:pw@www.linkedin.com/in/a",
    "https://www.linkedin.com:8443/in/a",
    "https://www.linkedin.com:/in/a",
    "https://www.linkedin.com\\@evil.example/in/a",
    "https://evil.example\\.linkedin.com/in/a",
    "https://www.linkedin.com.evil.example/in/a",
    "https://evillinkedin.com/in/a",
    "https://evil.example/www.linkedin.com/in/a",
    "https://www.linkedin.com/in/a b",
    "https://www.linkedin.com/in/a\n",
    "https://www.linkedin.com/in/a\u0000",
    "https://www.linkedin.com",
    "https://www.linkedin.com/",
    "https:www.linkedin.com/in/a",
    "http://www.linkedin.com/in/a",
    "javascript:alert(1)",
    " https://www.linkedin.com/in/a",
    "",
    null,
  ])("refuses %j", (url) => expect(isLinkedInUrl(url)).toBe(false));
});

describe("maskEmail", () => {
  it("shows enough to recognise, not enough to copy", () => {
    expect(maskEmail("asha.verma@example.com")).toBe("as***@example.com");
    expect(maskEmail("ab@example.com")).toBe("a***@example.com");
    expect(maskEmail("a@example.com")).toBe("a***@example.com");
    expect(maskEmail("nonsense")).toBe("another account");
    expect(maskEmail(null)).toBe("another account");
  });
});

describe("waitsOnModel", () => {
  it("gives the AI routes longer, and nothing else", () => {
    expect(waitsOnModel(["ai", "sessions"], "POST")).toBe(true);
    expect(waitsOnModel(["writing", "attempts", "a1", "review"], "POST")).toBe(true);
    expect(waitsOnModel(["gd", "sessions"], "POST")).toBe(true);
    expect(waitsOnModel(["gd", "sessions", "s1", "turns"], "POST")).toBe(true);
    expect(waitsOnModel(["gd", "sessions"], "GET")).toBe(false);
    expect(waitsOnModel(["gd", "topics"], "GET")).toBe(false);
    expect(waitsOnModel(["writing", "attempts", "a1", "submit"], "POST")).toBe(false);
    expect(waitsOnModel(["writing", "attempts", "a1", "draft"], "PUT")).toBe(false);
    expect(waitsOnModel(["quizzes"], "POST")).toBe(false);
  });
});

describe("isWritingPictureLink", () => {
  it("accepts only a picture link on our own site", () => {
    expect(isWritingPictureLink("/api/v1/writing/media?token=abc.DEF-123_~")).toBe(true);
    expect(isWritingPictureLink("https://evil.example/api/v1/writing/media?token=abc")).toBe(false);
    expect(isWritingPictureLink("//evil.example/api/v1/writing/media?token=abc")).toBe(false);
    expect(isWritingPictureLink("/api/v1/writing/media?token=abc&next=//evil")).toBe(false);
    expect(isWritingPictureLink("/api/v1/mba/media?token=abc")).toBe(false);
    expect(isWritingPictureLink(null)).toBe(false);
  });
});
