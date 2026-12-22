import "server-only";

import { cookies, headers } from "next/headers";

import { serverEnv } from "@/env.server";
import { clientIpFromHeaders } from "@/lib/security";

export const DEVICE_COOKIE = "wz_device";

/** This browser's device id: a random value in an httpOnly cookie. */
export async function getDeviceId(): Promise<string | null> {
  return (await cookies()).get(DEVICE_COOKIE)?.value ?? null;
}

/** Reads the device id, creating one if this browser has none. Only callable where cookies can be set. */
export async function ensureDeviceId(): Promise<string> {
  const store = await cookies();
  const existing = store.get(DEVICE_COOKIE)?.value;
  if (existing && /^[a-f0-9]{32,64}$/.test(existing)) return existing;

  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const id = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  store.set(DEVICE_COOKIE, id, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 400,
  });
  return id;
}

/** A short human label, e.g. "Chrome on Android", shown to admins when managing devices. */
export async function deviceLabel(): Promise<string> {
  const ua = (await headers()).get("user-agent") ?? "";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\//.test(ua)
      ? "Opera"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Firefox\//.test(ua)
          ? "Firefox"
          : /Safari\//.test(ua)
            ? "Safari"
            : "Browser";
  const os = /Android/.test(ua)
    ? "Android"
    : /iPhone|iPad|iPod/.test(ua)
      ? "iOS"
      : /Windows/.test(ua)
        ? "Windows"
        : /Mac OS X/.test(ua)
          ? "Mac"
          : /Linux/.test(ua)
            ? "Linux"
            : "Unknown";
  return `${browser} on ${os}`;
}

/**
 * The caller's address as seen by our own edge, used for sign-in rate limits
 * and forwarded to the API for its rate limits and logs.
 *
 * It is read only from the header named in TRUSTED_IP_HEADER, and for
 * X-Forwarded-For from the right-hand end, so a caller cannot choose it.
 */
export async function clientIp(): Promise<string | null> {
  const env = serverEnv();
  return clientIpFromHeaders(await headers(), env.TRUSTED_IP_HEADER, env.TRUSTED_PROXY_HOPS);
}
