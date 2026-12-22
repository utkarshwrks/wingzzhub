import "server-only";

import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

import { publicEnv } from "@/env";

/**
 * Cookie settings for the session. httpOnly means page JavaScript can never
 * read the tokens, so a script injected into a page cannot steal them. This
 * works because the browser never talks to Supabase itself: sign-in and token
 * refresh happen on this server.
 */
export const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax",
  path: "/",
} as const;

export async function createSupabaseServerClient() {
  const cookieStore = await cookies();

  return createServerClient(
    publicEnv.NEXT_PUBLIC_SUPABASE_URL,
    publicEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookieOptions: SESSION_COOKIE_OPTIONS,
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            for (const { name, value, options } of cookiesToSet) {
              cookieStore.set(name, value, { ...options, ...SESSION_COOKIE_OPTIONS });
            }
          } catch {
            // Server Components cannot set cookies. The session is refreshed in
            // src/proxy.ts on every request, so this is safe to ignore.
          }
        },
      },
    },
  );
}

/** The current access token, or null when nobody is signed in. */
export async function getAccessToken(): Promise<string | null> {
  const supabase = await createSupabaseServerClient();
  // The token is only forwarded to our API, which verifies its signature,
  // expiry, audience and session on every request.
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}
