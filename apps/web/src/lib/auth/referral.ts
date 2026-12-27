import "server-only";

import { cookies } from "next/headers";

import { ApiError } from "@/lib/api/errors";
import { call, publicApi } from "@/lib/api/server";
import { discountLabel, normalizeReferralCode, REFERRAL_CODE_SHAPE } from "@/lib/referral";

/**
 * The referral code a person gives when they sign up.
 *
 * It is checked with the API before the account is made, so a mistyped code
 * is said at once. It is claimed later, by the API, at the first sign-in: the
 * code travels there in the sign-up metadata (email sign-up, where the link
 * may be opened on another device) or in a short-lived cookie (Google).
 */

export const REFERRAL_COOKIE = "wz_ref";
const COOKIE_MINUTES = 30;

export const REFERRAL_INVALID = "This code is not valid. Check it, or leave the box empty.";
const REFERRAL_UNAVAILABLE =
  "We could not check this code right now. Try again, or leave the box empty.";

export type ReferralVerdict =
  { ok: true; code: string; discount: string } | { ok: false; message: string };

/** Asks the API whether a typed code can be used. Never throws. */
export async function checkReferralCode(typed: string): Promise<ReferralVerdict> {
  if (!REFERRAL_CODE_SHAPE.test(typed)) return { ok: false, message: REFERRAL_INVALID };
  try {
    const api = await publicApi();
    const answer = await call(() =>
      api.POST("/api/v1/referral-codes/check", { body: { code: typed } }),
    );
    if (!answer.valid || !answer.discount_type || !answer.discount_value) {
      return { ok: false, message: REFERRAL_INVALID };
    }
    return {
      ok: true,
      code: normalizeReferralCode(typed),
      discount: discountLabel(answer.discount_type, answer.discount_value),
    };
  } catch (error) {
    if (error instanceof ApiError && error.status === 422) {
      return { ok: false, message: REFERRAL_INVALID };
    }
    return { ok: false, message: REFERRAL_UNAVAILABLE };
  }
}

/** Keeps a checked code for the trip to Google and back. Only where cookies can be set. */
export async function rememberReferralCode(code: string): Promise<void> {
  (await cookies()).set(REFERRAL_COOKIE, code, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: COOKIE_MINUTES * 60,
  });
}

/** The code in sign-up metadata, read from the access token. Unverified: the API checks it. */
export function referralCodeFromToken(token: string | null | undefined): string | null {
  const payload = token?.split(".")[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      user_metadata?: { referral_code?: unknown };
    };
    const code = claims.user_metadata?.referral_code;
    return typeof code === "string" && REFERRAL_CODE_SHAPE.test(code) ? code : null;
  } catch {
    return null;
  }
}

/**
 * The code to send with this sign-in, if any: the cookie from a Google sign-up
 * (used once, then removed), otherwise the one given at email sign-up.
 */
export async function pendingReferralCode(
  token: string | null | undefined,
): Promise<string | null> {
  const store = await cookies();
  const fromCookie = store.get(REFERRAL_COOKIE)?.value;
  if (fromCookie !== undefined) {
    try {
      store.delete(REFERRAL_COOKIE);
    } catch {
      // Not somewhere cookies can be changed. It expires on its own.
    }
    if (REFERRAL_CODE_SHAPE.test(fromCookie)) return fromCookie;
  }
  return referralCodeFromToken(token);
}
