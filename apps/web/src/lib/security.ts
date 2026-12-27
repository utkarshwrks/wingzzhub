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

/**
 * Whether a forwarded API call waits on an AI model, so the gateway gives it
 * longer. `segments` is the path after /api/v1.
 */
export function waitsOnModel(segments: readonly string[], method: string): boolean {
  if (segments[0] === "ai") return true;
  if (method !== "POST") return false;
  const [area, kind, , action] = segments;
  if (area === "writing") {
    return kind === "attempts" && action === "review" && segments.length === 4;
  }
  if (area === "gd" && kind === "sessions") {
    return segments.length === 2 || (segments.length === 4 && action === "turns");
  }
  return false;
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

type HeaderReader = { get(name: string): string | null };

/**
 * True when a browser says the request was started by another website.
 *
 * Browsers attach `Sec-Fetch-Site` to every request and page script cannot
 * change it. Our own pages send "same-origin"; an address typed or opened
 * from a bookmark sends "none". Anything else ("cross-site", "same-site") is
 * a different site driving the signed-in browser, which is refused for every
 * method: some reads write audit and access-log rows or download personal data.
 * Old browsers and non-browser clients send no such header and fall back to
 * the other checks.
 */
export function isCrossSiteRequest(headers: HeaderReader): boolean {
  const site = headers.get("sec-fetch-site");
  if (site === null || site === "") return false;
  const value = site.trim().toLowerCase();
  return value !== "same-origin" && value !== "none";
}

const TOKEN = "[A-Za-z0-9._~%=-]+";
const MEDIA_LINK = new RegExp(`^/api/v1/media\\?token=${TOKEN}$`);
const MBA_FILE_LINK = new RegExp(`^/api/v1/mba/media\\?token=${TOKEN}$`);
const WRITING_PICTURE_LINK = new RegExp(`^/api/v1/writing/media\\?token=${TOKEN}$`);
const SUBMISSION_FILE_LINK = new RegExp(`^/api/v1/staff/submission-files\\?token=${TOKEN}$`);

/**
 * A lesson file link as the API issues it: a path on our own site, under the
 * media route, with one token. Checked before a returned link becomes a `src`,
 * an `href` or a new tab, so a wrong answer can never point the page elsewhere.
 */
export function isMediaLink(url: unknown): url is string {
  return typeof url === "string" && url.length <= 4096 && MEDIA_LINK.test(url);
}

/** The same, for a PDF in the MBA corner. */
export function isMbaFileLink(url: unknown): url is string {
  return typeof url === "string" && url.length <= 4096 && MBA_FILE_LINK.test(url);
}

/** The same, for a writing prompt's picture. */
export function isWritingPictureLink(url: unknown): url is string {
  return typeof url === "string" && url.length <= 4096 && WRITING_PICTURE_LINK.test(url);
}

/** The same, for a student's submitted file opened by staff. */
export function isSubmissionFileLink(url: unknown): url is string {
  return typeof url === "string" && url.length <= 4096 && SUBMISSION_FILE_LINK.test(url);
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

/**
 * Whether the gateway may pass on a redirect from the API. The only redirects
 * the API makes are to private file storage, so the target must be an absolute
 * https address on a configured storage origin. Plain http is accepted only
 * for a storage origin on this machine (local development).
 */
export function isAllowedRedirect(
  location: string | null | undefined,
  storageOrigins: readonly string[],
): boolean {
  if (!location || !/^https?:\/\/[^/\\@\s]+(\/|\?|$)/i.test(location)) return false;
  let url: URL;
  try {
    url = new URL(location);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  const secure =
    url.protocol === "https:" || (url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname));
  return secure && storageOrigins.includes(url.origin);
}

/** What is wrong with a Content-Length header, before any of the body is read. */
export function contentLengthProblem(
  value: string | null,
  maxBytes: number,
): "malformed" | "too_large" | null {
  if (value === null) return null;
  if (!/^\d{1,15}$/.test(value.trim())) return "malformed";
  return Number(value.trim()) > maxBytes ? "too_large" : null;
}

/**
 * Reads a request body, giving up as soon as it passes the cap. Returns null
 * when it is too large. This also covers bodies sent in chunks, which carry
 * no Content-Length to check first.
 */
export async function readBodyCapped(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export const TRUSTED_IP_HEADERS = [
  "x-forwarded-for",
  "x-vercel-forwarded-for",
  "cf-connecting-ip",
  "fly-client-ip",
  "x-real-ip",
] as const;
export type TrustedIpHeader = (typeof TRUSTED_IP_HEADERS)[number];

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/** True for a well-formed IPv4 or IPv6 address (no port, no brackets). */
export function isIpAddress(value: string): boolean {
  if (IPV4.test(value)) return true;
  if (value.length > 45 || !value.includes(":") || !/^[0-9A-Fa-f:.]+$/.test(value)) return false;
  const halves = value.split("::");
  if (halves.length > 2) return false;
  const groups = halves.flatMap((half) => (half === "" ? [] : half.split(":")));
  // An IPv4 tail ("::ffff:1.2.3.4") stands for two groups.
  const last = groups[groups.length - 1];
  let count = groups.length;
  if (last !== undefined && last.includes(".")) {
    if (!IPV4.test(last)) return false;
    groups.pop();
    count += 1;
  }
  if (!groups.every((group) => /^[0-9A-Fa-f]{1,4}$/.test(group))) return false;
  return halves.length === 2 ? count <= 7 : count === 8;
}

/**
 * The caller's address, from the one header our host is known to set.
 *
 * For `X-Forwarded-For` the caller can put anything on the left, and each
 * proxy appends the address it saw on the right. So the entry is counted from
 * the RIGHT: with one trusted proxy in front of us, the last entry is the
 * address that proxy saw. The left-most entry is never used. Anything that is
 * not a well-formed address gives null.
 */
export function clientIpFromHeaders(
  headers: HeaderReader,
  header: TrustedIpHeader = "x-forwarded-for",
  trustedHops = 1,
): string | null {
  const raw = headers.get(header);
  if (!raw) return null;
  let candidate: string | undefined;
  if (header === "x-forwarded-for") {
    const entries = raw.split(",").map((entry) => entry.trim());
    const hops = Number.isInteger(trustedHops) && trustedHops >= 1 ? trustedHops : 1;
    candidate = entries[entries.length - hops];
  } else {
    candidate = raw.trim();
  }
  return candidate && isIpAddress(candidate) ? candidate.toLowerCase() : null;
}

/** "as***@example.com": enough to recognise your own address, not enough to copy it. */
export function maskEmail(email: string | null | undefined): string {
  if (!email) return "another account";
  const at = email.lastIndexOf("@");
  if (at < 1) return "another account";
  const name = email.slice(0, at);
  return `${name.slice(0, Math.min(2, name.length - 1) || 1)}***${email.slice(at)}`;
}
