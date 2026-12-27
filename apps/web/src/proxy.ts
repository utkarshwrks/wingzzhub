import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";

import { decideRoute, wakeDue } from "@/lib/routing";
import { buildCsp, parseOrigins } from "@/lib/security";

/**
 * Runs before every page and API request.
 *
 * 1. Sets a per-request Content Security Policy with a nonce.
 * 2. Refreshes the session and rewrites the httpOnly session cookies.
 * 3. Sends signed-out visitors to the login page, except at "/", where they
 *    are shown the public landing page (the rules are in `lib/routing.ts`).
 * 4. When any page is opened, signed in or not, nudges the API (at most once a
 *    minute from each running copy of this server) so that a host which
 *    stops idle services has it running by the time it is needed.
 *
 * This is a convenience gate only. The real permission checks are in the API,
 * which is asked again on every page render and every data request.
 */

const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax",
  path: "/",
} as const;

/** When this copy of the server last nudged the API. */
let lastWake = 0;

/** Ask the API's health address, without waiting for or using the answer. */
function wakeApi(event: NextFetchEvent): void {
  const api = process.env.API_URL;
  if (!api) return;
  const now = Date.now();
  if (!wakeDue(now, lastWake)) return;
  lastWake = now;
  event.waitUntil(
    fetch(new URL("/api/v1/health", api), {
      headers: { "User-Agent": "wingzhub-web wake-up" },
      signal: AbortSignal.timeout(4000),
    }).then(
      () => undefined,
      () => undefined,
    ),
  );
}

export async function proxy(request: NextRequest, event: NextFetchEvent) {
  const isDev = process.env.NODE_ENV === "development";
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const nonce = btoa(crypto.randomUUID());
  const csp = buildCsp({
    nonce,
    isDev,
    supabaseOrigin: supabaseUrl ? new URL(supabaseUrl).origin : "'self'",
    turnstile: Boolean(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY),
    storageOrigins: parseOrigins(process.env.STORAGE_ORIGINS, isDev),
  });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  let response = NextResponse.next({ request: { headers: requestHeaders } });

  const supabase = createServerClient(
    supabaseUrl,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "",
    {
      cookieOptions: COOKIE_OPTIONS,
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
          response = NextResponse.next({ request: { headers: requestHeaders } });
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, { ...options, ...COOKIE_OPTIONS });
          }
        },
      },
    },
  );

  // Verifies the token and, if it has expired, exchanges the refresh token for
  // a new pair (Supabase rotates refresh tokens on every use).
  const { data } = await supabase.auth.getClaims();
  const signedIn = Boolean(data?.claims?.sub);

  const { pathname } = request.nextUrl;
  const isApi = pathname.startsWith("/api/");
  // Every page, not only sign-in: a signed-in page asks the API anyway, and
  // this starts it a moment earlier, alongside the session check above.
  if (!isApi && request.method === "GET") wakeApi(event);

  const route = decideRoute({
    pathname,
    signedIn,
    designPreview: process.env.DESIGN_PREVIEW === "1",
  });
  if (route.kind !== "continue") {
    const target = new URL(route.path, request.url);
    let replaced: NextResponse;
    if (route.kind === "redirect") {
      if (route.next) target.searchParams.set("next", route.next);
      replaced = NextResponse.redirect(target);
    } else {
      replaced = NextResponse.rewrite(target, { request: { headers: requestHeaders } });
    }
    for (const cookie of response.cookies.getAll()) replaced.cookies.set(cookie);
    response = replaced;
  }

  response.headers.set("Content-Security-Policy", csp);
  // Pages are per-user: never let a shared cache keep them.
  if (!isApi) response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const config = {
  matcher: [
    // Everything except static files and image optimisation.
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|svg|webp|ico|txt|webmanifest)$).*)",
  ],
};
