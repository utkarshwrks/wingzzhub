import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

/*
 * Who ships what.
 *
 * L1: a control only an admin may use (delete, import, the admin-only tabs)
 * lives in an `admin-only` folder. Such a module is imported only by a server
 * page that has read the role, or by another admin-only module, never by a
 * screen a trainer also gets. The screen receives the finished element from
 * the server page instead.
 *
 * L12: nothing a student's page loads imports staff code, directly or through
 * another module.
 */

const SRC = join(process.cwd(), "src");
const rel = (file: string) => file.slice(SRC.length + 1);

function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith("@/")
    ? join(SRC, spec.slice(2))
    : spec.startsWith(".")
      ? resolve(dirname(from), spec)
      : null;
  if (!base) return null;
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ];
  return candidates.find((c) => existsSync(c) && statSync(c).isFile()) ?? null;
}

/** Every module a file pulls in at run time: static, re-exported and dynamic. Types do not ship. */
function importsOf(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const specs = new Set<string>();
  const patterns = [
    /^\s*import\s+(?!type\s)(?:[\s\S]*?\sfrom\s+)?["']([^"']+)["']/gm,
    /^\s*export\s+(?!type\s)(?:\*|\{[\s\S]*?\})\s*(?:as\s+\w+\s+)?from\s+["']([^"']+)["']/gm,
    /\bimport\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) specs.add(match[1]!);
  }
  return [...specs]
    .map((spec) => resolveImport(file, spec))
    .filter((target): target is string => target !== null);
}

const ALL = files(SRC);
const GRAPH = new Map(ALL.map((file) => [file, importsOf(file)]));

/** Everything reachable from `start`, with the path that reached it. */
function reach(start: string): Map<string, string[]> {
  const seen = new Map<string, string[]>([[start, [start]]]);
  const queue = [start];
  while (queue.length) {
    const file = queue.shift()!;
    for (const next of GRAPH.get(file) ?? []) {
      if (seen.has(next)) continue;
      seen.set(next, [...seen.get(file)!, next]);
      queue.push(next);
    }
  }
  return seen;
}

const isAdminOnly = (file: string) => /[\\/]admin-only[\\/]/.test(file);
const isStaffCode = (file: string) =>
  file.startsWith(join(SRC, "features", "admin") + "/") ||
  file.startsWith(join(SRC, "app", "admin") + "/");

describe("the import reader", () => {
  it("reads the whole source tree and follows the kinds of import in use", () => {
    expect(ALL.length).toBeGreaterThan(200);
    const page = join(SRC, "app/admin/question-bank/page.tsx");
    expect(GRAPH.get(page)!.map(rel)).toEqual(
      expect.arrayContaining([
        "features/admin/question-bank/bank-screen.tsx",
        "features/admin/question-bank/admin-only/import-link.tsx",
      ]),
    );
  });

  it("does not count a type-only import, which ships nothing", () => {
    const dir = join(SRC, "features/admin/question-bank");
    const typeOnly = ALL.filter(
      (file) =>
        file.startsWith(dir) &&
        /import type [^;]*from "[^"]*admin-only/.test(readFileSync(file, "utf8")),
    );
    for (const file of typeOnly) {
      expect(GRAPH.get(file)!.some(isAdminOnly) && !isAdminOnly(file)).toBe(false);
    }
  });
});

describe("L1: admin-only controls are imported only where the server has read the role", () => {
  const adminOnly = ALL.filter(isAdminOnly);

  it("finds the admin-only modules", () => {
    expect(adminOnly.map(rel).sort()).toEqual([
      "features/admin/counselling/admin-only/admin-tabs.ts",
      "features/admin/question-bank/admin-only/delete-controls.tsx",
      "features/admin/question-bank/admin-only/import-link.tsx",
    ]);
  });

  const importers = ALL.filter(
    (file) => !isAdminOnly(file) && GRAPH.get(file)!.some(isAdminOnly),
  ).map((file) => ({ name: rel(file), file }));

  it("something imports them", () => {
    expect(importers.length).toBeGreaterThanOrEqual(7);
  });

  it.each(importers)("$name is a server page under /admin that checks the role", ({ file }) => {
    const text = readFileSync(file, "utf8");
    expect(rel(file)).toMatch(/^app[\\/]admin[\\/].*[\\/]?page\.tsx$/);
    // A server file: the choice is made before anything is sent.
    expect(text).not.toMatch(/^\s*["']use client["']/m);
    expect(text).toMatch(/await (requireStaff|requireAdmin)\(\)/);
    // Each use of an admin-only import sits behind the role, unless the
    // whole page is for admins.
    if (!/await requireAdmin\(\)/.test(text)) {
      expect(text).toMatch(/me\.role === "admin"/);
    }
  });

  it("no screen a trainer also gets reaches an admin-only module", () => {
    const shared = ALL.filter(
      (file) => file.startsWith(join(SRC, "features") + "/") && !isAdminOnly(file),
    );
    const leaks = shared.flatMap((file) => {
      const hit = [...reach(file)].find(([target]) => isAdminOnly(target));
      return hit ? [hit[1].map(rel).join(" -> ")] : [];
    });
    expect(leaks).toEqual([]);
  });

  it("the shared screens are not told the role: they are handed finished elements", () => {
    for (const name of [
      "features/admin/question-bank/bank-screen.tsx",
      "features/admin/question-bank/question-detail.tsx",
      "features/admin/question-bank/company-detail.tsx",
      "features/admin/counselling/counselling-tabs.tsx",
    ]) {
      const text = readFileSync(join(SRC, name), "utf8");
      expect(text, name).not.toMatch(/\bisAdmin\b|role === "admin"/);
    }
  });

  it("the words only an admin sees are not in a module a trainer gets", () => {
    const shared = [
      "features/admin/question-bank/bank-screen.tsx",
      "features/admin/question-bank/question-detail.tsx",
      "features/admin/question-bank/company-detail.tsx",
      "features/admin/question-bank/review.tsx",
      "features/admin/question-bank/questions-tab.tsx",
      "features/admin/question-bank/companies-tab.tsx",
    ].filter((name) => existsSync(join(SRC, name)));
    for (const name of shared) {
      const text = readFileSync(join(SRC, name), "utf8");
      expect(text, name).not.toMatch(/Delete (this )?(question|company|round)|\/import["'`]/);
    }
  });
});

describe("L12: student pages load no staff code", () => {
  const AREAS = [
    "counselling",
    "question-bank",
    "ai-practice",
    "learn",
    "quiz",
    "library",
    "fees",
    "reviews",
    "home",
    "leaderboard",
  ];
  const roots = [
    ...files(join(SRC, "app", "(student)")),
    ...AREAS.flatMap((area) => files(join(SRC, "features", area))),
  ];

  it("finds the student pages and features", () => {
    expect(roots.length).toBeGreaterThan(60);
    for (const area of ["counselling", "question-bank", "ai-practice"]) {
      expect(files(join(SRC, "features", area)).length).toBeGreaterThan(0);
    }
  });

  it("none of them reaches features/admin or app/admin, however indirectly", () => {
    const leaks = roots.flatMap((file) => {
      const hit = [...reach(file)].find(([target]) => isStaffCode(target));
      return hit ? [hit[1].map(rel).join(" -> ")] : [];
    });
    expect(leaks).toEqual([]);
  });

  it("the check would catch one: a staff screen does reach staff code", () => {
    const staffPage = join(SRC, "app/admin/question-bank/page.tsx");
    expect([...reach(staffPage).keys()].some(isStaffCode)).toBe(true);
    // And through a hop, not only directly.
    const viaHop = reach(staffPage).get(join(SRC, "features/admin/question-bank/data.ts"));
    expect(viaHop && viaHop.length).toBeGreaterThanOrEqual(2);
  });
});
