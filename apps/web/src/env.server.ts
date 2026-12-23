import "server-only";

import { z } from "zod";

import { TRUSTED_IP_HEADERS } from "./lib/security";

/**
 * Settings that exist only on the web server. This file can never be bundled
 * for the browser: importing it from browser code fails the build.
 */

/** An unset setting and one left empty in the env file mean the same thing. */
const blankAsUnset = (value: unknown) => (value === "" ? undefined : value);

const serverSchema = z.object({
  API_URL: z.url(),
  PROXY_SHARED_SECRET: z.string().optional().default(""),
  /** Comma-separated origins of the private file storage. */
  STORAGE_ORIGINS: z.string().optional().default(""),
  /**
   * The one request header in which OUR host reports the caller's address.
   * Every other address header is ignored, because a caller can send them.
   */
  TRUSTED_IP_HEADER: z.preprocess(
    (value) => (typeof value === "string" ? blankAsUnset(value.trim().toLowerCase()) : value),
    z.enum(TRUSTED_IP_HEADERS).default("x-forwarded-for"),
  ),
  /**
   * Only for x-forwarded-for: how many proxies we trust in front of this
   * server. The address is read that many entries from the right.
   */
  TRUSTED_PROXY_HOPS: z.preprocess(blankAsUnset, z.coerce.number().int().min(1).max(10).default(1)),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
});

function parseEnv<T extends z.ZodType>(schema: T, values: unknown, label: string): z.infer<T> {
  const result = schema.safeParse(values);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid ${label} environment configuration: ${problems}`);
  }
  return result.data;
}

/** Server-only values, validated on first use. */
export function serverEnv() {
  const env = parseEnv(serverSchema, process.env, "server");
  if (env.NODE_ENV === "production" && env.PROXY_SHARED_SECRET.length < 32) {
    throw new Error("PROXY_SHARED_SECRET is required in production");
  }
  return env;
}
