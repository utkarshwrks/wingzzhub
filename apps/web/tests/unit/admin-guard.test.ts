import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const ADMIN = join(process.cwd(), "src/app/admin");

function pages(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return pages(path);
    return name === "page.tsx" ? [path] : [];
  });
}

/**
 * The admin layout cannot see which page is being asked for, so each page
 * must check the role itself. A new admin page without the check would be
 * rendered for a trainer who types its address; this test stops that.
 */
describe("admin pages", () => {
  const all = pages(ADMIN).map((file) => ({
    file: file.slice(ADMIN.length + 1),
    text: readFileSync(file, "utf8"),
  }));

  it("finds the admin pages", () => {
    expect(all.length).toBeGreaterThan(10);
  });

  it.each(all)("$file checks the caller's role before rendering", ({ text }) => {
    expect(text).toMatch(/await require(Admin|Staff)\(\)/);
  });

  it("only the trainer areas admit trainers", () => {
    const trainerAreas = [
      "reviews/",
      "counselling/",
      "question-bank/",
      // Weekly content that trainers prepare; deleting stays with admins in the API.
      "notice-board/",
      "practice/",
      "gd-topics/",
      "words/",
      "writing/",
      "mba/",
      // Academy openings; the sources and hiding a listing are admin-only in the API.
      "opportunities/",
    ];
    const staff = all.filter(({ text }) => /await requireStaff\(\)/.test(text)).map((p) => p.file);
    expect(staff.every((file) => trainerAreas.some((area) => file.startsWith(area)))).toBe(true);
  });
});
