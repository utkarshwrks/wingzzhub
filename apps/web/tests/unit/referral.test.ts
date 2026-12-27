// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Referral codes on the web: the sign-up action checks a code before making
 * the account, the code is handed to the API at sign-in, and the admin form's
 * own rules.
 */

const auth = vi.hoisted(() => ({ signUp: vi.fn(), signInWithOAuth: vi.fn() }));
const check = vi.hoisted(() => vi.fn());
const jar = vi.hoisted(() => new Map<string, string>());
const redirect = vi.hoisted(() =>
  vi.fn((path: string) => {
    throw new Error(`REDIRECT ${path}`);
  }),
);
let ip = 0;
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth }),
}));
vi.mock("@/lib/auth/session", () => ({ completeSignIn: vi.fn() }));
vi.mock("@/lib/api/server", () => ({
  serverApi: vi.fn(),
  publicApi: async () => ({ POST: check }),
  call: async (request: () => Promise<unknown>) => request(),
}));
vi.mock("@/lib/auth/device", () => ({ clientIp: async () => `198.51.100.${ip}` }));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
}));

import {
  codeDiscount,
  generateCode,
  referralCodeSchema,
  signupLink,
  toCreateBody,
  usesLine,
  valuesOf,
} from "@/features/admin/referrals/logic";
import { signInWithGoogleAction, signUpAction } from "@/lib/auth/actions";
import {
  pendingReferralCode,
  REFERRAL_COOKIE,
  REFERRAL_INVALID,
  referralCodeFromToken,
} from "@/lib/auth/referral";
import { discountLabel, normalizeReferralCode, REFERRAL_CODE_SHAPE } from "@/lib/referral";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}
const signUp = (referralCode?: string) =>
  signUpAction(
    {},
    form({
      fullName: "Asha Rao",
      email: "asha@example.com",
      password: "long-enough-pass",
      ...(referralCode === undefined ? {} : { referralCode }),
    }),
  );
const usable = { valid: true, discount_type: "percent", discount_value: "10.00" };
const unusable = { valid: false, discount_type: null, discount_value: null };
const token = (metadata: unknown) =>
  `x.${Buffer.from(JSON.stringify({ user_metadata: metadata })).toString("base64url")}.y`;

beforeEach(() => {
  ip += 1;
  jar.clear();
  redirect.mockClear();
  check.mockReset().mockResolvedValue(usable);
  auth.signUp.mockReset().mockResolvedValue({ data: {}, error: null });
  auth.signInWithOAuth
    .mockReset()
    .mockResolvedValue({ data: { url: "https://accounts.google.com/o" }, error: null });
});

describe("signing up with a referral code", () => {
  it("without a code nothing is checked and nothing is added", async () => {
    for (const typed of [undefined, "", "   "]) {
      const state = await signUp(typed);
      expect(state.notice).toMatch(/^Check your email\./);
      expect(state.notice).not.toMatch(/Referral/);
    }
    expect(check).not.toHaveBeenCalled();
    expect(auth.signUp.mock.calls[0]![0].options.data).toEqual({ full_name: "Asha Rao" });
  });

  it("a usable code is stored in capitals and named in the confirmation", async () => {
    const state = await signUp(" wingz-10 ");

    expect(check).toHaveBeenCalledWith("/api/v1/referral-codes/check", {
      body: { code: "wingz-10" },
    });
    expect(auth.signUp.mock.calls[0]![0].options.data).toEqual({
      full_name: "Asha Rao",
      referral_code: "WINGZ10",
    });
    expect(state.notice).toContain("Referral code WINGZ10 (10% off your first course fee)");
  });

  it("a code that cannot be used is said beside the box and no account is made", async () => {
    check.mockResolvedValue(unusable);
    const refused = await signUp("NOSUCH1");
    expect(refused.fields).toEqual({ referralCode: REFERRAL_INVALID });
    // What they typed is put back; the password never is.
    expect(refused.values).toEqual({
      email: "asha@example.com",
      fullName: "Asha Rao",
      referralCode: "NOSUCH1",
    });

    // Not even the shape of a code: refused without asking the API.
    check.mockClear();
    expect((await signUp("<script>")).fields).toEqual({ referralCode: REFERRAL_INVALID });
    expect(check).not.toHaveBeenCalled();
    expect(auth.signUp).not.toHaveBeenCalled();
  });

  it("when the check itself fails the person is told to retry or go without", async () => {
    check.mockRejectedValue(new Error("network"));
    const state = await signUp("WINGZ10");
    expect(state.fields?.referralCode).toMatch(/could not check this code/);
    expect(auth.signUp).not.toHaveBeenCalled();
  });

  it("Google sign-up keeps a checked code in a cookie, and refuses a bad one first", async () => {
    await expect(signInWithGoogleAction(form({ referralCode: "wingz10" }))).rejects.toThrow(
      "REDIRECT https://accounts.google.com/o",
    );
    expect(jar.get(REFERRAL_COOKIE)).toBe("WINGZ10");

    jar.clear();
    check.mockResolvedValue(unusable);
    await expect(signInWithGoogleAction(form({ referralCode: "BAD CODE" }))).rejects.toThrow(
      "REDIRECT /signup?error=referral&ref=BAD%20CODE",
    );
    expect(jar.size).toBe(0);
    expect(auth.signInWithOAuth).toHaveBeenCalledTimes(1);

    // The sign-in page's button sends no code at all.
    await expect(signInWithGoogleAction(form({}))).rejects.toThrow("REDIRECT https://");
    expect(jar.size).toBe(0);
  });
});

describe("handing the code over at sign-in", () => {
  it("reads the code from sign-up metadata, and only if it looks like a code", () => {
    expect(referralCodeFromToken(token({ referral_code: "WINGZ10" }))).toBe("WINGZ10");
    for (const metadata of [{}, { referral_code: 42 }, { referral_code: "<b>" }, null]) {
      expect(referralCodeFromToken(token(metadata))).toBeNull();
    }
    for (const broken of [null, undefined, "", "not-a-token", "a.%%%.c"]) {
      expect(referralCodeFromToken(broken)).toBeNull();
    }
  });

  it("a cookie from Google sign-up wins, and is used once", async () => {
    jar.set(REFERRAL_COOKIE, "FROMGOOGLE");
    const withMetadata = token({ referral_code: "FROMEMAIL" });

    expect(await pendingReferralCode(withMetadata)).toBe("FROMGOOGLE");
    expect(jar.has(REFERRAL_COOKIE)).toBe(false);
    expect(await pendingReferralCode(withMetadata)).toBe("FROMEMAIL");
    expect(await pendingReferralCode(null)).toBeNull();

    // A cookie someone tampered with is dropped, not sent.
    jar.set(REFERRAL_COOKIE, "'; drop table");
    expect(await pendingReferralCode(null)).toBeNull();
    expect(jar.has(REFERRAL_COOKIE)).toBe(false);
  });
});

describe("referral code text", () => {
  it("normalises what a person types and names a discount", () => {
    expect(normalizeReferralCode(" wingz - 10 ")).toBe("WINGZ10");
    expect(REFERRAL_CODE_SHAPE.test("wingz 10")).toBe(true);
    expect(REFERRAL_CODE_SHAPE.test("-wingz")).toBe(false);
    expect(REFERRAL_CODE_SHAPE.test("x".repeat(41))).toBe(false);
    expect(discountLabel("percent", "12.50")).toBe("12.5% off");
    expect(discountLabel("amount", "1500.00")).toBe("₹1,500 off");
    expect(discountLabel("amount", "oops")).toBe("a discount");
  });
});

describe("the admin's referral code form", () => {
  const values = { ...valuesOf(), code: "wingz10", discount_value: "10" };
  const problems = (change: Partial<typeof values>) => {
    const result = referralCodeSchema.safeParse({ ...values, ...change });
    return result.success ? [] : result.error.issues.map((issue) => String(issue.path[0]));
  };

  it("accepts a plain code and sends it in capitals", () => {
    expect(problems({})).toEqual([]);
    expect(toCreateBody(referralCodeSchema.parse(values))).toEqual({
      code: "WINGZ10",
      discount_type: "percent",
      discount_value: "10",
      max_redemptions: null,
      starts_on: null,
      expires_on: null,
      note: null,
      is_active: true,
    });
  });

  it("says what is wrong before anything is sent", () => {
    expect(problems({ code: "ab" })).toEqual(["code"]);
    expect(problems({ code: "has space" })).toEqual(["code"]);
    expect(problems({ discount_value: "0" })).toEqual(["discount_value"]);
    expect(problems({ discount_value: "101" })).toEqual(["discount_value"]);
    expect(problems({ discount_type: "amount", discount_value: "101" })).toEqual([]);
    expect(problems({ max_redemptions: "0" })).toEqual(["max_redemptions"]);
    expect(problems({ max_redemptions: "2.5" })).toEqual(["max_redemptions"]);
    expect(problems({ starts_on: "2027-02-01", expires_on: "2027-01-31" })).toEqual(["expires_on"]);
  });

  it("generates codes without look-alike characters", () => {
    const codes = Array.from({ length: 200 }, () => generateCode());
    for (const code of codes) expect(code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect(new Set(codes).size).toBe(200);
  });

  it("describes a code in a line", () => {
    expect(signupLink("https://hub.example", "WINGZ10")).toBe(
      "https://hub.example/signup?ref=WINGZ10",
    );
    expect(usesLine({ redemptions: 3, max_redemptions: 50 })).toBe("3 of 50 sign-ups used");
    expect(usesLine({ redemptions: 1, max_redemptions: null })).toBe("1 sign-up");
    expect(usesLine({ redemptions: 0, max_redemptions: null })).toBe("No sign-ups yet");
    expect(codeDiscount({ discount_type: "amount", discount_value: "500.00" })).toBe("₹500 off");
  });
});
