import { NextResponse, type NextRequest } from "next/server";

import { isCrossSiteRequest } from "@/lib/security";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Reached when the API says this session is no longer valid (signed out
 * elsewhere, opened on another device, or the account was blocked). Clears the
 * session cookies and returns to the login page with an explanation.
 *
 * Only our own pages send people here. A link or image on another website
 * that points at this address must not sign anyone out, so a request the
 * browser marks as coming from another site is sent home untouched.
 */
export async function GET(request: NextRequest) {
  if (isCrossSiteRequest(request.headers)) {
    return NextResponse.redirect(new URL("/", request.nextUrl.origin));
  }
  const asked = request.nextUrl.searchParams.get("reason");
  const reason = asked === "blocked" || asked === "device" ? asked : "session";
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut({ scope: "local" });
  return NextResponse.redirect(new URL(`/login?error=${reason}`, request.nextUrl.origin));
}
