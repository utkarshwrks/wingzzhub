import { NextResponse, type NextRequest } from "next/server";

import { publicEnv } from "@/env";
import { serverEnv } from "@/env.server";
import { apiHeaders } from "@/lib/api/server";
import { isForwardablePath, passesCsrfCheck } from "@/lib/security";
import { getAccessToken } from "@/lib/supabase/server";

/**
 * Same-origin gateway from the browser to the API.
 *
 * The browser cannot read its own session token (it is in an httpOnly cookie),
 * so it calls /api/v1/... here and this handler attaches the token on the
 * server. It adds no permissions of its own: the API decides everything.
 */

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 1_048_576;
const FORWARD_REQUEST_HEADERS = ["content-type", "accept", "idempotency-key"];
const FORWARD_RESPONSE_HEADERS = [
  "content-type",
  "content-disposition",
  "location",
  "retry-after",
  "x-request-id",
];

function problem(status: number, code: string, message: string) {
  return NextResponse.json(
    { error: { code, message, request_id: null, details: [] } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

async function forward(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const { path } = await context.params;
  if (!isForwardablePath(path)) return problem(404, "not_found", "Not found.");

  const allowedOrigins = [new URL(publicEnv.NEXT_PUBLIC_SITE_URL).origin, request.nextUrl.origin];
  if (!passesCsrfCheck(request.method, request.headers, allowedOrigins)) {
    return problem(403, "csrf_failed", "This request was blocked for your safety.");
  }

  const token = await getAccessToken();
  if (!token) return problem(401, "unauthorized", "Please sign in again.");

  const headers = new Headers(await apiHeaders(token));
  for (const name of FORWARD_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  let body: ArrayBuffer | undefined;
  if (!["GET", "HEAD"].includes(request.method)) {
    body = await request.arrayBuffer();
    if (body.byteLength > MAX_BODY_BYTES) {
      return problem(413, "payload_too_large", "The request is too large.");
    }
  }

  const target = new URL(`/api/v1/${path.join("/")}${request.nextUrl.search}`, serverEnv().API_URL);
  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: request.method,
      headers,
      body,
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return problem(503, "api_unreachable", "We could not reach WINGZHub. Please try again.");
  }

  const responseHeaders = new Headers({ "Cache-Control": "no-store" });
  for (const name of FORWARD_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders.set(name, value);
  }
  return new NextResponse(upstream.status === 204 ? null : upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });
}

export { forward as GET, forward as POST, forward as PUT, forward as PATCH, forward as DELETE };
