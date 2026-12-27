import "server-only";

import { ApiError } from "@/lib/api/errors";
import { call, serverApi } from "@/lib/api/server";
import { deviceLabel, ensureDeviceId } from "@/lib/auth/device";
import { pendingReferralCode } from "@/lib/auth/referral";
import { safeNextPath } from "@/lib/security";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type SignInOutcome = { ok: true; path: string } | { ok: false; error: string };

/**
 * Runs after Supabase has accepted a sign-in (password, Google or email link).
 * Records the sign-in with the API, registers this device, hands over the
 * referral code given at sign-up (the API claims it once), and picks where to
 * go next. If the API refuses (blocked account, device limit), the brand-new
 * session is ended again.
 */
export async function completeSignIn(next: string | null | undefined): Promise<SignInOutcome> {
  const supabase = await createSupabaseServerClient();
  const deviceId = await ensureDeviceId();
  try {
    const api = await serverApi();
    const label = await deviceLabel();
    const { data } = await supabase.auth.getSession();
    const referralCode = await pendingReferralCode(data.session?.access_token);
    const session = await call(() =>
      api.POST("/api/v1/me/session", {
        params: { header: { "x-device-id": deviceId } },
        body: { device_label: label, ...(referralCode ? { referral_code: referralCode } : {}) },
      }),
    );
    if (session.device === "limit") {
      await supabase.auth.signOut();
      return {
        ok: false,
        error:
          "This account is already used on 2 devices. Ask WINGZ Academy to reset your devices.",
      };
    }
    const me = await call(() => api.GET("/api/v1/me", { headers: { "X-Device-Id": deviceId } }));
    if (me.must_change_password) return { ok: true, path: "/change-password" };
    const home = me.role === "admin" ? "/admin" : me.role === "trainer" ? "/admin/reviews" : "/";
    return { ok: true, path: safeNextPath(next, home) };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.code === "password_change_required") return { ok: true, path: "/change-password" };
    await supabase.auth.signOut();
    return {
      ok: false,
      error:
        error.code === "account_blocked"
          ? "Your access is on hold. Please contact WINGZ Academy."
          : error.kind === "unavailable"
            ? "We could not finish signing you in. Please try again."
            : error.message,
    };
  }
}
