// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The two auth GET routes, opened the way a link on another website (or in an
 * email) would open them. Supabase and the API are stubs.
 */

const auth = vi.hoisted(() => ({
  getClaims: vi.fn(),
  signOut: vi.fn(),
  verifyOtp: vi.fn(),
}));
const completeSignIn = vi.hoisted(() => vi.fn());
const redirect = vi.hoisted(() =>
  vi.fn((path: string) => {
    throw new Error(`REDIRECT ${path}`);
  }),
);
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth }),
}));
vi.mock("@/lib/auth/session", () => ({ completeSignIn }));
vi.mock("@/lib/api/server", () => ({ call: vi.fn(), serverApi: vi.fn() }));
vi.mock("@/lib/auth/device", () => ({ clientIp: async () => "203.0.113.7" }));
vi.mock("next/navigation", () => ({ redirect }));

import { GET as confirm } from "@/app/auth/confirm/route";
import { GET as expired } from "@/app/auth/expired/route";
import { continueWithEmailLinkAction, signOutAction } from "@/lib/auth/actions";
import { parseEmailLink } from "@/lib/auth/email-link";

const SITE = "http://localhost:3000";
const get = (path: string, headers: Record<string, string> = {}) =>
  new NextRequest(`${SITE}${path}`, { headers });
const OWN: Record<string, string>[] = [
  { "sec-fetch-site": "same-origin" },
  { "sec-fetch-site": "none" },
  {},
];
const FROM_EMAIL: Record<string, string>[] = [
  { "sec-fetch-site": "none" },
  { "sec-fetch-site": "cross-site" },
  {},
];
const where = (response: Response) => response.headers.get("location")!.replace(SITE, "");

beforeEach(() => {
  auth.getClaims.mockReset().mockResolvedValue({ data: null });
  auth.signOut.mockReset().mockResolvedValue({ error: null });
  auth.verifyOtp.mockReset().mockResolvedValue({ error: null });
  completeSignIn.mockReset().mockResolvedValue({ ok: true, path: "/" });
  redirect.mockClear();
});

describe("/auth/expired", () => {
  it.each(["cross-site", "same-site"])(
    "does not sign anyone out for a %s link, and sends them home",
    async (site) => {
      const response = await expired(
        get("/auth/expired?reason=blocked", { "sec-fetch-site": site }),
      );
      expect(auth.signOut).not.toHaveBeenCalled();
      expect(where(response)).toBe("/");
    },
  );

  it.each(OWN)("signs out when our own pages send the browser here: %j", async (headers) => {
    const response = await expired(get("/auth/expired?reason=device", headers));
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(where(response)).toBe("/login?error=device");
  });

  it("does not echo an unknown reason", async () => {
    const response = await expired(get("/auth/expired?reason=%3Cscript%3E"));
    expect(where(response)).toBe("/login?error=session");
  });
});

describe("/auth/confirm", () => {
  const LINK = "/auth/confirm?token_hash=abc123&type=magiclink";

  it.each(FROM_EMAIL)("uses an emailed link when nobody is signed in here: %j", async (headers) => {
    const response = await confirm(get(LINK, headers));
    expect(auth.verifyOtp).toHaveBeenCalledWith({ type: "magiclink", token_hash: "abc123" });
    expect(where(response)).toBe("/");
  });

  it("does NOT use the link silently when this browser is already signed in", async () => {
    auth.getClaims.mockResolvedValue({ data: { claims: { sub: "victim" } } });
    const response = await confirm(
      get(`${LINK}&next=/courses`, { "sec-fetch-site": "cross-site" }),
    );
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(completeSignIn).not.toHaveBeenCalled();
    expect(where(response)).toBe("/auth/switch?token_hash=abc123&type=magiclink&next=%2Fcourses");
  });

  it("sends a reset link to the password page", async () => {
    const response = await confirm(get("/auth/confirm?token_hash=abc&type=recovery&next=/x"));
    expect(completeSignIn).toHaveBeenCalledWith("/change-password");
    expect(where(response)).toBe("/change-password");
  });

  it.each([
    "/auth/confirm",
    "/auth/confirm?token_hash=abc&type=nonsense",
    `/auth/confirm?token_hash=${"a".repeat(257)}&type=email`,
    "/auth/confirm?token_hash=a%20b%3Cscript%3E&type=email",
  ])("refuses a malformed link: %s", async (path) => {
    const response = await confirm(get(path));
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    expect(where(response)).toBe("/login?error=link");
  });

  it("reports a used or expired token", async () => {
    auth.verifyOtp.mockResolvedValue({ error: { message: "expired" } });
    expect(where(await confirm(get(LINK)))).toBe("/login?error=link");
    expect(completeSignIn).not.toHaveBeenCalled();
  });

  it("never lets `next` leave the site", () => {
    const link = parseEmailLink(
      new URLSearchParams("token_hash=abc&type=email&next=//evil.example"),
    );
    expect(link).toEqual({ tokenHash: "abc", type: "email", next: "" });
  });
});

describe("continuing with a link after being asked (/auth/switch)", () => {
  const form = (values: Record<string, string>) => {
    const data = new FormData();
    for (const [name, value] of Object.entries(values)) data.set(name, value);
    return data;
  };

  it("signs out of the current account first, then uses the link", async () => {
    const order: string[] = [];
    auth.signOut.mockImplementation(async () => void order.push("signOut"));
    auth.verifyOtp.mockImplementation(async () => {
      order.push("verify");
      return { error: null };
    });
    await expect(
      continueWithEmailLinkAction(form({ token_hash: "abc", type: "magiclink", next: "/fees" })),
    ).rejects.toThrow("REDIRECT /");
    expect(order).toEqual(["signOut", "verify"]);
    expect(completeSignIn).toHaveBeenCalledWith("/fees");
  });

  it("does nothing with a malformed form", async () => {
    await expect(continueWithEmailLinkAction(form({ type: "magiclink" }))).rejects.toThrow(
      "REDIRECT /login?error=link",
    );
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });
});

describe("signing out", () => {
  it("ends the session and leaves the navigation to the browser (a full page load)", async () => {
    await signOutAction();
    expect(auth.signOut).toHaveBeenCalledTimes(1);
    expect(redirect).not.toHaveBeenCalled();
  });
});
