import "server-only";

import { completeSignIn } from "@/lib/auth/session";
import { safeNextPath } from "@/lib/security";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const LINK_TYPES = ["email", "signup", "recovery", "magiclink", "invite"] as const;
export type LinkType = (typeof LINK_TYPES)[number];

export interface EmailLink {
  tokenHash: string;
  type: LinkType;
  /** Where to go afterwards, already checked to be a path on this site ("" for the default). */
  next: string;
}

type Params = { get(name: string): string | null };

/** Reads and checks the parts of an emailed link. Null when it is not one of ours. */
export function parseEmailLink(params: Params): EmailLink | null {
  const tokenHash = params.get("token_hash");
  const type = params.get("type");
  if (!tokenHash || tokenHash.length > 256 || !/^[A-Za-z0-9._~-]+$/.test(tokenHash)) return null;
  if (!type || !(LINK_TYPES as readonly string[]).includes(type)) return null;
  return { tokenHash, type: type as LinkType, next: safeNextPath(params.get("next"), "") };
}

/**
 * Whether an emailed link may be used straight away. If this browser is
 * already signed in, it may not: the link could have been sent by someone
 * else to move this browser into THEIR account without the user noticing.
 * The user is asked first.
 */
export function needsSwitchConfirmation(signedInUserId: string | null | undefined): boolean {
  return Boolean(signedInUserId);
}

/**
 * Checks the one-time token with Supabase and finishes the sign-in. Returns
 * the path to send the browser to (a page on success, the login page with a
 * reason on failure).
 */
export async function redeemEmailLink(link: EmailLink): Promise<string> {
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.verifyOtp({ type: link.type, token_hash: link.tokenHash });
  if (error) return "/login?error=link";

  const next = link.type === "recovery" ? "/change-password" : link.next;
  const outcome = await completeSignIn(next || null);
  if (!outcome.ok) {
    const reason = outcome.error.includes("on hold")
      ? "blocked"
      : outcome.error.includes("devices")
        ? "devices"
        : "failed";
    return `/login?error=${reason}`;
  }
  // A reset link always lands on the password page, whatever the account's home is.
  return link.type === "recovery" ? "/change-password" : outcome.path;
}
