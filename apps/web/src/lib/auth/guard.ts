import "server-only";

import { redirect } from "next/navigation";

import { ApiError } from "@/lib/api/errors";
import { getMe, type Me } from "@/lib/api/server";

/**
 * Loads the signed-in user for a page, or sends the browser somewhere useful.
 * The answer always comes from the API, never from the cookie or the token's
 * own contents.
 */
export async function requireMe(options: { allowPasswordChange?: boolean } = {}): Promise<Me> {
  let me: Me;
  try {
    me = await getMe();
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.code === "account_blocked") redirect("/auth/expired?reason=blocked");
      if (error.kind === "unauthenticated") redirect("/auth/expired?reason=session");
    }
    // Anything else (API down, network) is shown by the nearest error screen.
    throw error;
  }
  if (me.must_change_password && !options.allowPasswordChange) redirect("/change-password");
  return me;
}
