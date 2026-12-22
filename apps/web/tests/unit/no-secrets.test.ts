import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Guards for "nothing valuable in the browser". These read the source tree.
 */

const SRC = path.resolve(import.meta.dirname, "../../src");

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return files(full);
    return /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith(".d.ts") ? [full] : [];
  });
}

const all = files(SRC).map((file) => ({
  file: path.relative(SRC, file),
  text: fs.readFileSync(file, "utf8"),
}));

const ALLOWED_PUBLIC = new Set([
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "NEXT_PUBLIC_SITE_URL",
  "NEXT_PUBLIC_TURNSTILE_SITE_KEY",
  "NEXT_PUBLIC_GOOGLE_AUTH_ENABLED",
]);

describe("web source", () => {
  it("exposes only the approved public settings", () => {
    const used = new Set(all.flatMap(({ text }) => text.match(/NEXT_PUBLIC_[A-Z0-9_]+/g) ?? []));
    expect([...used].filter((name) => !ALLOWED_PUBLIC.has(name))).toEqual([]);
  });

  it("never mentions server secrets", () => {
    const forbidden =
      /SUPABASE_SECRET|SERVICE_ROLE|sb_secret_|R2_SECRET|R2_ACCESS|MEDIA_SIGNING|ANTHROPIC_API|OPENAI_API|JWT_SECRET/;
    expect(all.filter(({ text }) => forbidden.test(text)).map((f) => f.file)).toEqual([]);
  });

  it("never renders raw HTML", () => {
    expect(
      all
        .filter(({ text }) => /dangerouslySetInnerHTML|innerHTML\s*=/.test(text))
        .map((f) => f.file),
    ).toEqual([]);
  });

  it("keeps tokens out of browser storage", () => {
    // One exception: the upload helper remembers the id of an unfinished upload
    // so it can continue after a refresh. That id is not a credential; the API
    // checks who owns the upload on every call.
    const allowed = /lib\/uploads\/upload\.ts$/;
    expect(
      all
        .filter(({ file, text }) => !allowed.test(file) && /localStorage|sessionStorage/.test(text))
        .map((f) => f.file),
    ).toEqual([]);
  });

  it("browser components never import server-only modules", () => {
    const serverOnly = /from "@\/lib\/(supabase\/server|api\/server|auth\/(session|guard|device))"/;
    const offenders = all.filter(
      ({ text }) => /^"use client";/.test(text) && serverOnly.test(text),
    );
    expect(offenders.map((f) => f.file)).toEqual([]);
  });

  it("no browser component talks to Supabase", () => {
    const offenders = all.filter(
      ({ text }) => /^"use client";/.test(text) && /@supabase\//.test(text),
    );
    expect(offenders.map((f) => f.file)).toEqual([]);
  });
});
