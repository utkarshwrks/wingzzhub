/**
 * Small, pure security helpers. Kept free of framework imports so they are
 * easy to unit test.
 */

export const CSRF_HEADER = "x-requested-with";
export const CSRF_HEADER_VALUE = "wingz-web";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CSRF check for the cookie-authenticated API proxy.
 *
 * A request that changes something must (1) come from our own origin and
 * (2) carry a custom header. Another website cannot do either: browsers send
 * the real Origin, and a cross-site page cannot add custom headers without a
 * CORS preflight that we never approve. Session cookies are also SameSite=Lax.
 */
export function passesCsrfCheck(
  method: string,
  headers: { get(name: string): string | null },
  allowedOrigins: readonly string[],
): boolean {
  if (SAFE_METHODS.has(method.toUpperCase())) return true;
  const origin = headers.get("origin");
  if (!origin || !allowedOrigins.includes(origin)) return false;
  return headers.get(CSRF_HEADER) === CSRF_HEADER_VALUE;
}

/** Only same-site paths are accepted as a post-login destination. */
export function safeNextPath(next: string | null | undefined, fallback = "/"): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.includes("\\")) {
    return fallback;
  }
  try {
    const url = new URL(next, "http://localhost");
    return url.origin === "http://localhost" ? `${url.pathname}${url.search}` : fallback;
  } catch {
    return fallback;
  }
}

/** API paths the proxy will forward. Anything else is refused. */
export function isForwardablePath(segments: readonly string[]): boolean {
  return (
    segments.length > 0 &&
    segments.length <= 8 &&
    // Letters, digits, "_" and "-", with single dots only between them
    // ("export.csv"). A segment can never be "." or "..", or start or end with a dot.
    segments.every((s) => s.length <= 64 && /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/.test(s))
  );
}

export interface CspOptions {
  nonce: string;
  isDev: boolean;
  supabaseOrigin: string;
  turnstile: boolean;
  /** Origins of the private file storage: uploads go straight there, media plays from there. */
  storageOrigins?: readonly string[];
}

/**
 * Content Security Policy. Scripts run only with this request's nonce, the
 * page cannot be framed, and forms can post only to us.
 *
 * style-src allows inline styles because the UI primitives position menus and
 * dialogs with style attributes; inline styles cannot run code.
 */
export function buildCsp({
  nonce,
  isDev,
  supabaseOrigin,
  turnstile,
  storageOrigins = [],
}: CspOptions): string {
  const turnstileOrigin = "https://challenges.cloudflare.com";
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": [
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      ...(isDev ? ["'unsafe-eval'"] : []),
    ],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:"],
    "font-src": ["'self'"],
    // The browser talks to our own origin, plus the file storage for uploads.
    "connect-src": ["'self'", ...storageOrigins, ...(isDev ? ["ws:", "wss:"] : [])],
    // Lesson media is served from private storage through short-lived links.
    "media-src": ["'self'", "blob:", ...storageOrigins],
    "frame-src": turnstile ? [turnstileOrigin] : ["'none'"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'", supabaseOrigin],
    "frame-ancestors": ["'none'"],
  };
  if (turnstile) directives["script-src"]!.push(turnstileOrigin);
  const policy = Object.entries(directives).map(([name, values]) => `${name} ${values.join(" ")}`);
  if (!isDev) policy.push("upgrade-insecure-requests");
  return policy.join("; ");
}

/** Fixed-window limiter for sign-in, sign-up and password reset attempts. */
export class AttemptLimiter {
  private hits = new Map<string, { windowId: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Counts one attempt. Returns false when the caller is over the limit. */
  allow(key: string): boolean {
    const windowId = Math.floor(this.now() / this.windowMs);
    const current = this.hits.get(key);
    const count = current && current.windowId === windowId ? current.count + 1 : 1;
    this.hits.set(key, { windowId, count });
    if (this.hits.size > 20_000) {
      for (const [k, v] of this.hits) if (v.windowId !== windowId) this.hits.delete(k);
    }
    return count <= this.limit;
  }
}

/** Parses the STORAGE_ORIGINS setting: a comma-separated list of https origins. */
export function parseOrigins(value: string | undefined, allowHttp = false): string[] {
  return (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .flatMap((entry) => {
      try {
        const url = new URL(entry);
        const ok = url.protocol === "https:" || (allowHttp && url.protocol === "http:");
        return ok ? [url.origin] : [];
      } catch {
        return [];
      }
    });
}
