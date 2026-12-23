// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Sign-up and sign-in with Supabase Auth as a stub: what a person is told when
 * it refuses, and what reaches the server log.
 */

const auth = vi.hoisted(() => ({
  signUp: vi.fn(),
  signInWithPassword: vi.fn(),
  signOut: vi.fn(),
}));
const completeSignIn = vi.hoisted(() => vi.fn());
const redirect = vi.hoisted(() =>
  vi.fn((path: string) => {
    throw new Error(`REDIRECT ${path}`);
  }),
);
let ip = 0;
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth }),
}));
vi.mock("@/lib/auth/session", () => ({ completeSignIn }));
vi.mock("@/lib/api/server", () => ({ call: vi.fn(), serverApi: vi.fn() }));
// A new address for every call, so the per-address limiter never interferes.
vi.mock("@/lib/auth/device", () => ({ clientIp: async () => `203.0.113.${ip}` }));
vi.mock("next/navigation", () => ({ redirect }));

import { signInAction, signUpAction } from "@/lib/auth/actions";
import { authFailureLog, SIGN_UP_MESSAGES, signUpProblem } from "@/lib/auth/auth-errors";

const EMAIL = "asha.student@example.com";
const SUCCESS_NOTICE = /^Check your email\./;

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}
const signUp = () =>
  signUpAction({}, form({ fullName: "Asha Rao", email: EMAIL, password: "long-enough-pass" }));
const refuse = (code: string, status: number, message = `refused for ${EMAIL}`) => ({
  data: { user: null, session: null },
  error: { code, status, message, name: "AuthApiError" },
});

let logged: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  ip += 1;
  auth.signUp.mockReset().mockResolvedValue({ data: {}, error: null });
  auth.signInWithPassword.mockReset().mockResolvedValue({ data: {}, error: null });
  auth.signOut.mockReset().mockResolvedValue({ error: null });
  completeSignIn.mockReset().mockResolvedValue({ ok: true, path: "/" });
  redirect.mockClear();
  logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => logged.mockRestore());

describe("sign-up refusals", () => {
  it.each([
    ["over_email_send_rate_limit", 429, SIGN_UP_MESSAGES.busy],
    ["over_request_rate_limit", 429, SIGN_UP_MESSAGES.busy],
    ["email_address_not_authorized", 400, SIGN_UP_MESSAGES.noEmail],
    ["email_provider_disabled", 400, SIGN_UP_MESSAGES.noEmail],
    ["signup_disabled", 422, SIGN_UP_MESSAGES.closed],
    ["captcha_failed", 400, SIGN_UP_MESSAGES.captcha],
    ["something_new", 400, SIGN_UP_MESSAGES.unknown],
  ])("%s (%i) is explained honestly", async (code, status, message) => {
    auth.signUp.mockResolvedValue(refuse(code, status));
    const state = await signUp();
    expect(state.error).toBe(message);
    expect(state.notice).toBeUndefined();
    // The name and email go back into the form; the password never does.
    expect(state.values).toEqual({ email: EMAIL, fullName: "Asha Rao" });
    expect(JSON.stringify(state)).not.toContain("long-enough-pass");
  });

  it("uses the words the academy asked for", () => {
    expect(SIGN_UP_MESSAGES.busy).toBe("Too many sign-ups right now. Please try again in an hour.");
    expect(SIGN_UP_MESSAGES.noEmail).toBe(
      "We cannot send confirmation emails yet. Please contact WINGZ Academy.",
    );
  });

  it("a sender that fails to send is 'cannot send emails', not 'try again'", async () => {
    auth.signUp.mockResolvedValue(
      refuse("unexpected_failure", 500, "Error sending confirmation email"),
    );
    expect((await signUp()).error).toBe(SIGN_UP_MESSAGES.noEmail);
    // Any other server failure stays generic.
    expect(signUpProblem({ code: "unexpected_failure", status: 500, message: "boom" })).toEqual({
      kind: "error",
      message: SIGN_UP_MESSAGES.unknown,
    });
  });

  it("weak password and bad address are shown beside their fields", async () => {
    auth.signUp.mockResolvedValue(refuse("weak_password", 422));
    expect((await signUp()).fields).toEqual({ password: SIGN_UP_MESSAGES.weakPassword });
    auth.signUp.mockResolvedValue(refuse("email_address_invalid", 400));
    expect((await signUp()).fields).toEqual({ email: SIGN_UP_MESSAGES.badEmail });
  });

  it.each(["user_already_exists", "email_exists"])(
    "%s answers exactly as a new address does, and logs nothing",
    async (code) => {
      const fresh = await signUp();
      auth.signUp.mockResolvedValue(refuse(code, 422));
      const existing = await signUp();
      expect(existing).toEqual(fresh);
      expect(existing.notice).toMatch(SUCCESS_NOTICE);
      expect(logged).not.toHaveBeenCalled();
    },
  );

  it("logs one structured line with the code and status, and never the address", async () => {
    auth.signUp.mockResolvedValue(refuse("over_email_send_rate_limit", 429));
    await signUp();
    expect(logged).toHaveBeenCalledTimes(1);
    const args = logged.mock.calls[0]!;
    expect(args).toHaveLength(1);
    expect(JSON.parse(String(args[0]))).toEqual({
      event: "sign_up_failed",
      code: "over_email_send_rate_limit",
      status: 429,
    });
    expect(String(args[0])).not.toContain("example.com");
  });

  it("a code that is not a plain code is not written to the log", () => {
    expect(JSON.parse(authFailureLog("sign_up_failed", { code: EMAIL, status: 400 }))).toEqual({
      event: "sign_up_failed",
      code: "unknown",
      status: 400,
    });
  });
});

describe("a blocked student signing in", () => {
  const signIn = () => signInAction({}, form({ email: EMAIL, password: "the-right-password" }));

  it("is told access is on hold once the password has been accepted", async () => {
    completeSignIn.mockResolvedValue({
      ok: false,
      error: "Your access is on hold. Please contact WINGZ Academy.",
    });
    const state = await signIn();
    expect(state.error).toBe("Your access is on hold. Please contact WINGZ Academy.");
    expect(redirect).not.toHaveBeenCalled();
  });

  it("a ban reported before the password is checked reveals nothing", async () => {
    // Supabase Auth answers `user_banned` without looking at the password, so
    // this is what a stranger guessing addresses would get too.
    auth.signInWithPassword.mockResolvedValue(refuse("user_banned", 400, "User is banned"));
    const banned = await signIn();
    auth.signInWithPassword.mockResolvedValue(
      refuse("invalid_credentials", 400, "Invalid login credentials"),
    );
    const wrong = await signIn();
    expect(banned).toEqual(wrong);
    expect(banned.error).toBe("Incorrect email or password.");
    expect(completeSignIn).not.toHaveBeenCalled();
  });
});
