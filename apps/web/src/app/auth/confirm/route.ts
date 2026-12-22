import { NextResponse, type NextRequest } from "next/server";

import { completeSignIn } from "@/lib/auth/session";
import { safeNextPath } from "@/lib/security";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const LINK_TYPES = ["email", "signup", "recovery", "magiclink", "invite"] as const;
type LinkType = (typeof LINK_TYPES)[number];

/**
 * Where the links in our emails point: confirm a new account, or reset a
 * password. The one-time token in the link is checked by Supabase here, on the
 * server, and the session goes into httpOnly cookies.
 *
 * Unlike /auth/callback, this works when the email is opened on a different
 * device or browser from the one that asked for it.
 */
export async function GET(request: NextRequest) {
  const url = request.nextUrl;
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type") as LinkType | null;

  const fail = (reason: string) =>
    NextResponse.redirect(new URL(`/login?error=${reason}`, url.origin));

  if (!tokenHash || tokenHash.length > 256 || !type || !LINK_TYPES.includes(type)) {
    return fail("link");
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
  if (error) return fail("link");

  const next =
    type === "recovery" ? "/change-password" : safeNextPath(url.searchParams.get("next"), "");
  const outcome = await completeSignIn(next || null);
  if (!outcome.ok) {
    const reason = outcome.error.includes("on hold")
      ? "blocked"
      : outcome.error.includes("devices")
        ? "devices"
        : "failed";
    return fail(reason);
  }
  // A reset link always lands on the password page, whatever the account's home is.
  const target = type === "recovery" ? "/change-password" : outcome.path;
  return NextResponse.redirect(new URL(target, url.origin));
}
