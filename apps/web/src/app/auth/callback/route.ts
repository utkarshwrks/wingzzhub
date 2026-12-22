import { NextResponse, type NextRequest } from "next/server";

import { completeSignIn } from "@/lib/auth/session";
import { safeNextPath } from "@/lib/security";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Where Supabase sends the browser back after Google sign-in, an email
 * confirmation link or a password-reset link. The one-time code is exchanged
 * for a session here, on the server, and stored in httpOnly cookies.
 */
export async function GET(request: NextRequest) {
  const url = request.nextUrl;
  const code = url.searchParams.get("code");
  const next = safeNextPath(url.searchParams.get("next"), "");

  const fail = (reason: string) =>
    NextResponse.redirect(new URL(`/login?error=${reason}`, url.origin));

  if (!code || code.length > 512) return fail("link");

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) return fail("link");

  const outcome = await completeSignIn(next || null);
  if (!outcome.ok) {
    const reason = outcome.error.includes("on hold")
      ? "blocked"
      : outcome.error.includes("devices")
        ? "devices"
        : "failed";
    return fail(reason);
  }
  return NextResponse.redirect(new URL(outcome.path, url.origin));
}
