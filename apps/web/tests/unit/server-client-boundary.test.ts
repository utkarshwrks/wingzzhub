import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

const SRC = join(process.cwd(), "src");
const APP = join(SRC, "app");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

/** True when the file's first statement is the "use client" directive. */
export function isClientModule(text: string): boolean {
  return /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*["']use client["']/.test(text);
}

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith("@/")
    ? join(SRC, spec.slice(2))
    : spec.startsWith(".")
      ? resolve(dirname(from), spec)
      : null;
  if (!base) return null;
  const candidates = [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

/**
 * The lower-camel-case values (functions, not components and not types) that
 * `text` imports from modules for which `isClient` answers true.
 */
export function clientHelpersImported(
  text: string,
  isClient: (spec: string) => boolean,
): { name: string; from: string }[] {
  const found: { name: string; from: string }[] = [];
  const imports = /import\s+(type\s+)?(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g;
  for (const match of text.matchAll(imports)) {
    if (match[1] || !isClient(match[3]!)) continue;
    for (const raw of match[2]!.split(",")) {
      const entry = raw.trim();
      if (!entry || entry.startsWith("type ")) continue;
      const name = entry.split(/\s+as\s+/)[0]!;
      if (/^[a-z]/.test(name)) found.push({ name, from: match[3]! });
    }
  }
  return found;
}

/**
 * A server file may render a component from a "use client" module, but it
 * cannot call a function from one: on the server such an export is only a
 * reference, and calling it throws ("Attempted to call isLibraryKind() from
 * the server"). That crashed /admin/library. Helpers a server file needs
 * belong in a module without "use client".
 */
describe("server files never call helpers from client modules", () => {
  const serverFiles = files(APP)
    .filter((file) =>
      /[\\/](page|layout|route|loading|not-found|template|default)\.tsx?$/.test(file),
    )
    .map((file) => ({ file, name: file.slice(SRC.length + 1), text: readFileSync(file, "utf8") }))
    .filter(({ text }) => !isClientModule(text));

  it("finds the server pages, layouts and routes", () => {
    expect(serverFiles.length).toBeGreaterThan(30);
  });

  it.each(serverFiles)("$name", ({ file, text }) => {
    const offending = clientHelpersImported(text, (spec) => {
      const target = resolveImport(file, spec);
      return target !== null && isClientModule(readFileSync(target, "utf8"));
    });
    expect(offending).toEqual([]);
  });

  it("the check itself catches the mistake", () => {
    const page = `import { Screen, isKind, type Kind } from "./screen";\nimport { helper } from "./plain";`;
    expect(clientHelpersImported(page, (spec) => spec === "./screen")).toEqual([
      { name: "isKind", from: "./screen" },
    ]);
    expect(isClientModule(`// note\n"use client";\nexport const a = 1;`)).toBe(true);
    expect(isClientModule(`import a from "b";\n"use client";`)).toBe(false);
  });
});
