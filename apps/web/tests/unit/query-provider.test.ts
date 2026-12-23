import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

/*
 * The data-fetching library is loaded only by pages that fetch in the browser.
 *
 * It used to be provided by the root layout, so every page paid for it. Now a
 * page (or the layout of an area) that renders a screen using it wraps that
 * screen in `QueryProvider`. Two mistakes are possible, and both fail here:
 * a page that needs the provider and has none (it would crash when opened),
 * and the frame around every page importing the library again.
 */

const SRC = join(process.cwd(), "src");
const APP = join(SRC, "app");
const rel = (file: string) => file.slice(SRC.length + 1);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) && !name.endsWith(".d.ts") ? [path] : [];
  });
}

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith("@/")
    ? join(SRC, spec.slice(2))
    : spec.startsWith(".")
      ? resolve(dirname(from), spec)
      : null;
  if (!base) return null;
  const candidates = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")];
  return candidates.find((c) => existsSync(c) && statSync(c).isFile()) ?? null;
}

/** Run-time imports only: `import type` does not ship. */
const IMPORT = /^\s*(?:import|export)\s+(?!type\s)(?:[\s\S]*?\sfrom\s+)?["']([^"']+)["']/gm;
const LAZY = /\bimport\(\s*["']([^"']+)["']\s*\)/g;

function specsOf(file: string): string[] {
  const text = readFileSync(file, "utf8");
  return [...text.matchAll(IMPORT), ...text.matchAll(LAZY)].map((match) => match[1]!);
}

const ALL = files(SRC);
const SPECS = new Map(ALL.map((file) => [file, specsOf(file)]));
const usesLibrary = (file: string) => (SPECS.get(file) ?? []).includes("@tanstack/react-query");
const PROVIDERS = join(APP, "providers.tsx");

/** Everything a file loads, directly or through another module. */
function reach(start: string): string[] {
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length) {
    const file = queue.shift()!;
    for (const spec of SPECS.get(file) ?? []) {
      const next = resolveImport(file, spec);
      if (next && !seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return [...seen];
}

const wraps = (file: string) =>
  SPECS.get(file)!.some((spec) => resolveImport(file, spec) === PROVIDERS) &&
  /<QueryProvider>/.test(readFileSync(file, "utf8"));

/** The layouts around a page, nearest first. */
function layoutsAbove(page: string): string[] {
  const found: string[] = [];
  for (let dir = dirname(page); dir.startsWith(APP); dir = dirname(dir)) {
    const layout = join(dir, "layout.tsx");
    if (existsSync(layout)) found.push(layout);
  }
  return found;
}

const PAGES = ALL.filter((file) => file.startsWith(APP) && /[\\/]page\.tsx$/.test(file));

describe("the data-fetching library", () => {
  it("has a provider on every page that renders a screen using it", () => {
    const missing = PAGES.filter((page) => {
      const needs = reach(page).some((file) => file !== PROVIDERS && usesLibrary(file));
      return needs && !wraps(page) && !layoutsAbove(page).some(wraps);
    });
    expect(missing.map(rel)).toEqual([]);
  });

  it("is not loaded by the frame around every page", () => {
    const frame = [
      join(APP, "layout.tsx"),
      join(APP, "(student)/layout.tsx"),
      join(APP, "loading.tsx"),
      join(APP, "error.tsx"),
      join(APP, "not-found.tsx"),
      join(APP, "(student)/loading.tsx"),
      join(APP, "(student)/error.tsx"),
    ];
    const loaded = frame.flatMap((file) =>
      reach(file)
        .filter((reached) => usesLibrary(reached) || reached === PROVIDERS)
        .map((reached) => `${rel(file)} loads ${rel(reached)}`),
    );
    expect(loaded).toEqual([]);
  });

  it("is not loaded by the pages that only show what the server rendered", () => {
    const serverOnly = [
      "(student)/page.tsx",
      "(student)/courses/page.tsx",
      "(student)/courses/[slug]/page.tsx",
      "(student)/quizzes/page.tsx",
      "(student)/fees/page.tsx",
      "(student)/library/page.tsx",
      "(student)/leaderboard/page.tsx",
      "(auth)/login/page.tsx",
      "(auth)/signup/page.tsx",
    ];
    const loaded = serverOnly.flatMap((page) =>
      reach(join(APP, page))
        .filter((reached) => usesLibrary(reached) || reached === PROVIDERS)
        .map((reached) => `${page} loads ${rel(reached)}`),
    );
    expect(loaded).toEqual([]);
  });
});
