import { NextResponse, type NextRequest } from "next/server";

import { publicEnv } from "@/env";
import { serverEnv } from "@/env.server";
import { apiHeaders } from "@/lib/api/server";
import {
  contentLengthProblem,
  isAllowedRedirect,
  isCrossSiteRequest,
  isForwardablePath,
  waitsOnModel,
  parseOrigins,
  passesCsrfCheck,
  readBodyCapped,
} from "@/lib/security";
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
const BODY_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const FORWARD_REQUEST_HEADERS = ["content-type", "accept", "idempotency-key"];
const FORWARD_RESPONSE_HEADERS = [
  "content-type",
  "content-disposition",
  "retry-after",
  "x-request-id",
];

const UPSTREAM_TIMEOUT_MS = 15_000;
const AI_UPSTREAM_TIMEOUT_MS = 25_000;

/**
 * How long the API is given to answer. Routes that wait on a model (the API
 * allows one call 12 seconds, plus its own database work) get longer: AI
 * practice, the writing review and the GD bot. Everything else keeps the
 * short limit.
 */
function upstreamTimeoutMs(path: readonly string[], method: string): number {
  return waitsOnModel(path, method) ? AI_UPSTREAM_TIMEOUT_MS : UPSTREAM_TIMEOUT_MS;
}

function problem(status: number, code: string, message: string) {
  return NextResponse.json(
    { error: { code, message, request_id: null, details: [] } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

function tooLarge() {
  return problem(413, "payload_too_large", "The request is too large.");
}

async function forward(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const { path } = await context.params;
  if (!isForwardablePath(path)) return problem(404, "not_found", "Not found.");

  // Another website may not drive a signed-in browser through here at all, not
  // even for reads: some reads download personal data or write log rows.
  if (isCrossSiteRequest(request.headers)) {
    return problem(403, "csrf_failed", "This request was blocked for your safety.");
  }
  const allowedOrigins = [new URL(publicEnv.NEXT_PUBLIC_SITE_URL).origin, request.nextUrl.origin];
  if (!passesCsrfCheck(request.method, request.headers, allowedOrigins)) {
    return problem(403, "csrf_failed", "This request was blocked for your safety.");
  }

  // Size is checked before anything else is done with the request: first the
  // declared length, then the bytes as they arrive (a chunked body declares none).
  const hasBody = BODY_METHODS.has(request.method);
  if (hasBody) {
    const declared = contentLengthProblem(request.headers.get("content-length"), MAX_BODY_BYTES);
    if (declared === "malformed") return problem(400, "bad_request", "The request is not valid.");
    if (declared === "too_large") return tooLarge();
  }

  const token = await getAccessToken();
  if (!token) return problem(401, "unauthorized", "Please sign in again.");

  let body: Uint8Array<ArrayBuffer> | undefined;
  if (hasBody) {
    let read: Uint8Array<ArrayBuffer> | null;
    try {
      read = await readBodyCapped(request.body, MAX_BODY_BYTES);
    } catch {
      return problem(400, "bad_request", "The request is not valid.");
    }
    if (read === null) return tooLarge();
    if (read.byteLength > 0) body = read;
  }

  const headers = new Headers(await apiHeaders(token));
  for (const name of FORWARD_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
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
      signal: AbortSignal.timeout(upstreamTimeoutMs(path, request.method)),
    });
  } catch {
    return problem(503, "api_unreachable", "We could not reach WINGZHub. Please try again.");
  }

  const responseHeaders = new Headers({ "Cache-Control": "no-store" });
  for (const name of FORWARD_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders.set(name, value);
  }

  // The API redirects only to private file storage. A redirect anywhere else
  // is refused, and a Location on any other kind of answer is dropped.
  const location = upstream.headers.get("location");
  if (upstream.status >= 300 && upstream.status < 400 && upstream.status !== 304) {
    const env = serverEnv();
    const storage = parseOrigins(env.STORAGE_ORIGINS, env.NODE_ENV === "development");
    if (!isAllowedRedirect(location, storage)) {
      await upstream.body?.cancel().catch(() => {});
      return problem(502, "bad_gateway", "We could not open that. Please try again.");
    }
    responseHeaders.set("location", location!);
  }
  return new NextResponse(upstream.status === 204 ? null : upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });
}

export { forward as GET, forward as POST, forward as PUT, forward as PATCH, forward as DELETE };
