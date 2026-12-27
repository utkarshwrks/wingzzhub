import "server-only";

import createClient from "openapi-fetch";
import { cache } from "react";

import { serverEnv } from "@/env.server";
import { clientIp, getDeviceId } from "@/lib/auth/device";
import { getAccessToken } from "@/lib/supabase/server";

import { ApiError, NetworkError, toApiError } from "./errors";
import type { components, paths } from "./schema";

export type Me = components["schemas"]["Me"];
export type Dashboard = components["schemas"]["Dashboard"];
export type CourseCard = components["schemas"]["CourseCard"];
export type Overview = components["schemas"]["Overview"];
export type StudentSummary = components["schemas"]["StudentSummary"];
export type FeatureSetting = components["schemas"]["FeatureSetting"];

/** Proves to the API that the call comes from this server, and passes on the visitor's address. */
async function proxyHeaders(): Promise<Record<string, string>> {
  const env = serverEnv();
  const headers: Record<string, string> = {};
  if (env.PROXY_SHARED_SECRET) {
    headers["X-Proxy-Secret"] = env.PROXY_SHARED_SECRET;
    const ip = await clientIp();
    if (ip) headers["X-Forwarded-For"] = ip;
  }
  return headers;
}

/** Headers the API needs from the web server on every call. */
export async function apiHeaders(token: string): Promise<Record<string, string>> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  const device = await getDeviceId();
  if (device) headers["X-Device-Id"] = device;
  return { ...headers, ...(await proxyHeaders()) };
}

/**
 * API client for the few calls made before anyone is signed in (the sign-up
 * form checking a referral code). It carries no token, so it can only reach
 * routes that need none.
 */
export async function publicApi() {
  return createClient<paths>({
    baseUrl: serverEnv().API_URL,
    headers: await proxyHeaders(),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
}

/** Typed API client for Server Components and Server Actions. */
export async function serverApi() {
  const token = await getAccessToken();
  if (!token) throw new ApiError(401, { code: "unauthorized", message: "Please sign in." });
  const headers = await apiHeaders(token);
  return createClient<paths>({
    baseUrl: serverEnv().API_URL,
    headers,
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
}

/** Runs one API call and turns every failure into an ApiError. */
export async function call<T>(
  request: () => Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  let result: { data?: T; error?: unknown; response: Response };
  try {
    result = await request();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new NetworkError();
  }
  if (!result.response.ok) {
    const body = (result.error as { error?: components["schemas"]["ErrorBody"] } | undefined)
      ?.error;
    throw body ? new ApiError(result.response.status, body) : await toApiError(result.response);
  }
  return result.data as T;
}

/** The signed-in user, loaded once per request and shared by layouts and pages. */
export const getMe = cache(async (): Promise<Me> => {
  const api = await serverApi();
  return call(() => api.GET("/api/v1/me"));
});

/** The caller's progress dashboard, asked for once per request however many parts show it. */
export const getDashboard = cache(async (): Promise<Dashboard> => {
  const api = await serverApi();
  return call(() => api.GET("/api/v1/me/dashboard"));
});
