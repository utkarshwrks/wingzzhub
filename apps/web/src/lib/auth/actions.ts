"use server";

import { redirect } from "next/navigation";
import { z } from "zod";

import { publicEnv } from "@/env";
import { ApiError } from "@/lib/api/errors";
import { call, serverApi } from "@/lib/api/server";
import { authFailureLog, signUpProblem } from "@/lib/auth/auth-errors";
import { clientIp } from "@/lib/auth/device";
import { parseEmailLink, redeemEmailLink } from "@/lib/auth/email-link";
import { checkReferralCode, rememberReferralCode } from "@/lib/auth/referral";
import { completeSignIn } from "@/lib/auth/session";
import { AttemptLimiter } from "@/lib/security";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Sign-in, sign-up, sign-out and password actions.
 *
 * These run on the web server. The browser posts the form here; it never
 * talks to Supabase and never holds a token it can read.
 */

export interface FormState {
  error?: string;
  notice?: string;
  fields?: Record<string, string>;
  /** Non-secret values to put back in the form after a failed attempt. Never a password. */
  values?: { email?: string; fullName?: string; referralCode?: string };
}

// Per-IP attempt limits on this server, on top of Supabase Auth's own limits
// and the CAPTCHA. Kept in memory: see docs/DECISIONS.md.
const signInLimiter = new AttemptLimiter(10, 5 * 60_000);
const signUpLimiter = new AttemptLimiter(5, 60 * 60_000);
const resetLimiter = new AttemptLimiter(5, 60 * 60_000);

const TOO_MANY = "Too many attempts. Please wait a few minutes and try again.";

const email = z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address."));
const captcha = z.string().max(4000).optional();

const signInSchema = z.object({
  email,
  password: z.string().min(1, "Enter your password.").max(200),
  next: z.string().optional(),
  captchaToken: captcha,
});

const signUpSchema = z.object({
  fullName: z.string().trim().min(2, "Enter your full name.").max(120),
  email,
  password: z.string().min(10, "Use at least 10 characters.").max(72, "Use at most 72 characters."),
  // Optional. Whether the code can be used is the API's answer, asked below.
  referralCode: z.string().trim().max(40, "This code is too long.").optional(),
  captchaToken: captcha,
});

const passwordSchema = z
  .object({
    password: z.string().min(10, "Use at least 10 characters.").max(72),
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, {
    path: ["confirm"],
    message: "The two passwords do not match.",
  });

function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? "form");
    out[key] ??= issue.message;
  }
  return out;
}

function keep(formData: FormData): FormState["values"] {
  const text = (name: string) => {
    const value = formData.get(name);
    return typeof value === "string" ? value.slice(0, 200) : undefined;
  };
  return { email: text("email"), fullName: text("fullName"), referralCode: text("referralCode") };
}

async function limiterKey(): Promise<string> {
  return (await clientIp()) ?? "unknown";
}

export async function signInAction(_prev: FormState, formData: FormData): Promise<FormState> {
  if (!signInLimiter.allow(await limiterKey())) return { error: TOO_MANY, values: keep(formData) };

  const parsed = signInSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: keep(formData) };

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
    options: { captchaToken: parsed.data.captchaToken },
  });
  if (error) {
    // One message for a wrong email and a wrong password, so the form does not
    // reveal which emails have accounts.
    if (error.code === "email_not_confirmed") {
      return {
        error: "Please confirm your email first. Check your inbox for the link.",
        values: keep(formData),
      };
    }
    if (error.code === "captcha_failed") {
      return { error: "Please complete the security check and try again.", values: keep(formData) };
    }
    if (error.status === 429) return { error: TOO_MANY, values: keep(formData) };
    // This includes `user_banned`. Supabase Auth refuses a banned account
    // BEFORE it checks the password, so saying "on hold" here would tell
    // anyone who types an address that it has an account and that the account
    // is blocked. "On hold" is only said below, by the API, once the password
    // has been accepted.
    return { error: "Incorrect email or password.", values: keep(formData) };
  }
  const outcome = await completeSignIn(parsed.data.next);
  if (!outcome.ok) return { error: outcome.error, values: keep(formData) };
  redirect(outcome.path);
}

export async function signUpAction(_prev: FormState, formData: FormData): Promise<FormState> {
  if (!signUpLimiter.allow(await limiterKey())) return { error: TOO_MANY, values: keep(formData) };

  const parsed = signUpSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: keep(formData) };

  // A referral code is checked before the account is made, so a mistyped one
  // is said now and not found out later.
  let referral: { code: string; discount: string } | null = null;
  if (parsed.data.referralCode) {
    const verdict = await checkReferralCode(parsed.data.referralCode);
    if (!verdict.ok) {
      return { fields: { referralCode: verdict.message }, values: keep(formData) };
    }
    referral = verdict;
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
    options: {
      // Display name, and the referral code as typed text. Roles are never
      // read from this metadata, and the code gives nothing by being here:
      // the API checks it again and claims it at the first sign-in.
      data: {
        full_name: parsed.data.fullName,
        ...(referral ? { referral_code: referral.code } : {}),
      },
      emailRedirectTo: `${publicEnv.NEXT_PUBLIC_SITE_URL}/auth/callback`,
      captchaToken: parsed.data.captchaToken,
    },
  });
  if (error) {
    const problem = signUpProblem(error);
    if (problem.kind !== "as_success") {
      // Code and status only: the error's text can contain the address.
      console.error(authFailureLog("sign_up_failed", error));
      if (problem.kind === "field") {
        return { fields: { [problem.field]: problem.message }, values: keep(formData) };
      }
      return { error: problem.message, values: keep(formData) };
    }
  }
  // Same message whether or not the email already had an account.
  return {
    notice:
      "Check your email. We sent a link to confirm your address. You can sign in after you open it." +
      (referral
        ? ` Referral code ${referral.code} (${referral.discount} your first course fee) is added when you first sign in.`
        : ""),
  };
}

/**
 * Starts Google sign-in. From the sign-up page the form may carry a referral
 * code: it is checked first and kept in a short-lived cookie until Google
 * sends the person back.
 */
export async function signInWithGoogleAction(formData?: FormData): Promise<void> {
  const typed = formData?.get("referralCode");
  if (typeof typed === "string" && typed.trim()) {
    const code = typed.trim().slice(0, 40);
    const verdict = await checkReferralCode(code);
    if (!verdict.ok) redirect(`/signup?error=referral&ref=${encodeURIComponent(code)}`);
    await rememberReferralCode(verdict.code);
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: `${publicEnv.NEXT_PUBLIC_SITE_URL}/auth/callback` },
  });
  if (error || !data.url) redirect("/login?error=google");
  redirect(data.url);
}

export async function signOutAction(): Promise<void> {
  const supabase = await createSupabaseServerClient();
  // Ends the session at Supabase. The API then refuses this session's token
  // immediately, even though the token itself has not expired yet.
  await supabase.auth.signOut();
  // No redirect here: the browser then loads /login as a whole new page, which
  // throws away everything the signed-out account had loaded into this tab.
}

/**
 * The "continue" button on /auth/switch: the user has agreed to leave the
 * account they are signed in to and use the emailed link instead. Being a
 * server action, it is only accepted as a POST from our own pages.
 */
export async function continueWithEmailLinkAction(formData: FormData): Promise<void> {
  const params = new URLSearchParams();
  for (const name of ["token_hash", "type", "next"]) {
    const value = formData.get(name);
    if (typeof value === "string") params.set(name, value);
  }
  const link = parseEmailLink(params);
  if (!link) redirect("/login?error=link");

  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut({ scope: "local" });
  redirect(await redeemEmailLink(link));
}

export async function requestPasswordResetAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  if (!resetLimiter.allow(await limiterKey())) return { error: TOO_MANY, values: keep(formData) };

  const parsed = z.object({ email, captchaToken: captcha }).safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values: keep(formData) };

  const supabase = await createSupabaseServerClient();
  await supabase.auth.resetPasswordForEmail(parsed.data.email, {
    redirectTo: `${publicEnv.NEXT_PUBLIC_SITE_URL}/auth/callback?next=/change-password`,
    captchaToken: parsed.data.captchaToken,
  });
  // Always the same answer, so this form cannot be used to find out who has an account.
  return { notice: "If that email has an account, we have sent a link to reset the password." };
}

export async function changePasswordAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const parsed = passwordSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { fields: fieldErrors(parsed.error) };

  let email: string;
  try {
    const api = await serverApi();
    email = (await call(() => api.GET("/api/v1/me"))).email;
    await call(() =>
      api.POST("/api/v1/me/password", { body: { new_password: parsed.data.password } }),
    );
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.kind === "unauthenticated") redirect("/auth/expired?reason=session");
      return { error: error.message };
    }
    throw error;
  }

  // Changing a password ends every session of the account, including this one.
  // Sign in again here with the new password so the user is not sent back to
  // the login page. If that is not possible (for example a CAPTCHA is
  // required), they sign in again themselves.
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signInWithPassword({
    email,
    password: parsed.data.password,
  });
  if (error) {
    await supabase.auth.signOut({ scope: "local" });
    redirect("/login?notice=password_changed");
  }
  const outcome = await completeSignIn(null);
  redirect(outcome.ok ? outcome.path : "/login?notice=password_changed");
}
