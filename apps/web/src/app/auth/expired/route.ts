import { NextResponse, type NextRequest } from "next/server";

import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Reached when the API says this session is no longer valid (signed out
 * elsewhere, or the account was blocked). Clears the session cookies and
 * returns to the login page with an explanation.
 */
export async function GET(request: NextRequest) {
  const reason = request.nextUrl.searchParams.get("reason") === "blocked" ? "blocked" : "session";
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut({ scope: "local" });
  return NextResponse.redirect(new URL(`/login?error=${reason}`, request.nextUrl.origin));
}
