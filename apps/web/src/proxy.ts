import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";

import { buildCsp, parseOrigins } from "@/lib/security";

/**
 * Runs before every page and API request.
 *
 * 1. Sets a per-request Content Security Policy with a nonce.
 * 2. Refreshes the session and rewrites the httpOnly session cookies.
 * 3. Sends signed-out visitors to the login page.
 * 4. When the login page is opened, nudges the API so that a host which
 *    stops idle services has it running by the time the form is submitted.
 *
 * This is a convenience gate only. The real permission checks are in the API,
 * which is asked again on every page render and every data request.
 */

const PUBLIC_PATHS = ["/login", "/signup", "/forgot-password", "/auth/"];
const SIGNED_OUT_ONLY = ["/login", "/signup", "/forgot-password"];

const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax",
  path: "/",
} as const;

function isPublic(pathname: string): boolean {
  if (process.env.DESIGN_PREVIEW === "1" && pathname.startsWith("/design")) return true;
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(p));
}

/** Ask the API's health address, without waiting for or using the answer. */
function wakeApi(event: NextFetchEvent): void {
  const api = process.env.API_URL;
  if (!api) return;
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
  if (pathname === "/login" && request.method === "GET" && !signedIn) wakeApi(event);

  let redirectTo: URL | null = null;
  if (!signedIn && !isApi && !isPublic(pathname)) {
    redirectTo = new URL("/login", request.url);
    if (pathname !== "/") redirectTo.searchParams.set("next", pathname);
  } else if (signedIn && SIGNED_OUT_ONLY.includes(pathname)) {
    redirectTo = new URL("/", request.url);
  }

  if (redirectTo) {
    const redirect = NextResponse.redirect(redirectTo);
    for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
    response = redirect;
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
