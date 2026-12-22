import "server-only";

import { z } from "zod";

import { parseEnv } from "./env";

/**
 * Settings that exist only on the web server. This file can never be bundled
 * for the browser: importing it from browser code fails the build.
 */

const serverSchema = z.object({
  API_URL: z.url(),
  PROXY_SHARED_SECRET: z.string().optional().default(""),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
});

/** Server-only values, validated on first use. */
export function serverEnv() {
  const env = parseEnv(serverSchema, process.env, "server");
  if (env.NODE_ENV === "production" && env.PROXY_SHARED_SECRET.length < 32) {
    throw new Error("PROXY_SHARED_SECRET is required in production");
  }
  return env;
}
