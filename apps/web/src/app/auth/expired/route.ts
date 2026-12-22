import { NextResponse, type NextRequest } from "next/server";

import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Reached when the API says this session is no longer valid (signed out
 * elsewhere, opened on another device, or the account was blocked). Clears the session cookies and
 * returns to the login page with an explanation.
 */
export async function GET(request: NextRequest) {
  const asked = request.nextUrl.searchParams.get("reason");
  const reason = asked === "blocked" || asked === "device" ? asked : "session";
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut({ scope: "local" });
  return NextResponse.redirect(new URL(`/login?error=${reason}`, request.nextUrl.origin));
}
