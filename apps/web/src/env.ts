/**
 * Validated configuration. The app fails at start-up, with a clear message,
 * if a value is missing or malformed.
 *
 * Only NEXT_PUBLIC_* values reach the browser. They are the Supabase URL and
 * publishable key (public by design) and display settings. No secret is ever
 * given a NEXT_PUBLIC_ name.
 *
 * The five checks are written out by hand rather than with the validation
 * library the server settings use (`env.server.ts`): this file is loaded by
 * the sign-in pages, and the library would add about 30 kB to them.
 */

const isUrl = (value: string | undefined): value is string => {
  if (!value) return false;
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
};

interface PublicEnv {
  NEXT_PUBLIC_SUPABASE_URL: string;
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: string;
  NEXT_PUBLIC_SITE_URL: string;
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: string;
  NEXT_PUBLIC_GOOGLE_AUTH_ENABLED: boolean;
}

export function parsePublicEnv(values: Record<keyof PublicEnv, string | undefined>): PublicEnv {
  const problems: string[] = [];
  const url = (name: "NEXT_PUBLIC_SUPABASE_URL" | "NEXT_PUBLIC_SITE_URL") => {
    const value = values[name];
    if (!isUrl(value)) problems.push(`${name}: must be a URL`);
    return value ?? "";
  };

  const supabaseUrl = url("NEXT_PUBLIC_SUPABASE_URL");
  const key = values.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (typeof key !== "string" || key.length < 20) {
    problems.push("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: must be at least 20 characters");
  }
  const siteUrl = url("NEXT_PUBLIC_SITE_URL");
  const google = values.NEXT_PUBLIC_GOOGLE_AUTH_ENABLED ?? "false";
  if (google !== "true" && google !== "false") {
    problems.push('NEXT_PUBLIC_GOOGLE_AUTH_ENABLED: must be "true" or "false"');
  }

  if (problems.length) {
    throw new Error(`Invalid public environment configuration: ${problems.join("; ")}`);
  }
  return {
    NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key ?? "",
    NEXT_PUBLIC_SITE_URL: siteUrl,
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: values.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "",
    NEXT_PUBLIC_GOOGLE_AUTH_ENABLED: google === "true",
  };
}

// Next.js inlines NEXT_PUBLIC_* only when they are referenced one by one.
export const publicEnv = parsePublicEnv({
  NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY,
  NEXT_PUBLIC_GOOGLE_AUTH_ENABLED: process.env.NEXT_PUBLIC_GOOGLE_AUTH_ENABLED,
});
