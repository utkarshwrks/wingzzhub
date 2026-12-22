import { NextResponse, type NextRequest } from "next/server";

import { needsSwitchConfirmation, parseEmailLink, redeemEmailLink } from "@/lib/auth/email-link";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Where the links in our emails point: confirm a new account, or reset a
 * password. The one-time token in the link is checked by Supabase here, on the
 * server, and the session goes into httpOnly cookies.
 *
 * Unlike /auth/callback, this works when the email is opened on a different
 * device or browser from the one that asked for it.
 *
 * If this browser is already signed in, the link is NOT used silently. Anyone
 * can send a link that carries a token for their own account; opening it
 * would quietly swap the signed-in account for theirs. The user is shown who
 * they are signed in as and must choose to continue (/auth/switch).
 */
export async function GET(request: NextRequest) {
  const url = request.nextUrl;
  const link = parseEmailLink(url.searchParams);
  if (!link) return NextResponse.redirect(new URL("/login?error=link", url.origin));

  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getClaims();
  if (needsSwitchConfirmation(data?.claims?.sub)) {
    const ask = new URL("/auth/switch", url.origin);
    ask.searchParams.set("token_hash", link.tokenHash);
    ask.searchParams.set("type", link.type);
    if (link.next) ask.searchParams.set("next", link.next);
    return NextResponse.redirect(ask);
  }

  return NextResponse.redirect(new URL(await redeemEmailLink(link), url.origin));
}
