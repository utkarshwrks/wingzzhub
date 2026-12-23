import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Reads the real design tokens from globals.css and checks every text/background
 * pair the components use against WCAG AA (4.5:1 for text, 3:1 for UI parts).
 */

const css = fs.readFileSync(path.resolve(import.meta.dirname, "../../src/app/globals.css"), "utf8");

function tokens(blockStart: string): Record<string, string> {
  const start = css.indexOf(blockStart);
  if (start < 0) throw new Error(`block not found: ${blockStart}`);
  const block = css.slice(start, css.indexOf("}", start));
  return Object.fromEntries(
    [...block.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map((m) => [m[1]!, m[2]!]),
  );
}

function luminance(hex: string): number {
  const channel = (i: number) => {
    const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT_PAIRS: [string, string][] = [
  ["text", "bg"],
  ["text", "surface"],
  ["text", "surface-2"],
  ["text-muted", "bg"],
  ["text-muted", "surface"],
  ["text-muted", "surface-2"],
  ["on-primary", "primary"],
  ["on-accent", "accent"],
  ["accent", "bg"],
  ["accent", "surface"],
  ["on-accent-soft", "accent-soft"],
  ["text", "accent-soft"],
  ["success", "surface"],
  ["success", "success-soft"],
  ["warning", "warning-soft"],
  ["danger", "surface"],
  ["danger", "danger-soft"],
  ["info", "info-soft"],
  ["text", "danger-soft"],
  ["text", "warning-soft"],
  ["text", "success-soft"],
  ["text", "info-soft"],
  ["surface", "danger"],
  // Added with the "first light" identity (docs/DESIGN.md).
  ["accent", "surface-2"],
  ["text-muted", "accent-soft"],
  ["on-ink", "ink"],
  ["data", "bg"],
  ["data", "surface"],
  ["data", "data-soft"],
  ["text", "data-soft"],
  ["success", "bg"],
  ["warning", "surface"],
  ["info", "surface"],
  ["danger", "bg"],
];

/** Large text (24 px and up, or 19 px bold) and graphics: 3:1. */
const LARGE_PAIRS: [string, string][] = [
  // The sunrise colours on the deep panel (sign-in pane, landing page).
  ["sun-1", "ink"],
  ["sun-2", "ink"],
  // Stars and quote marks on a card; the far end of the progress bar.
  ["sun-2", "surface"],
  ["sun-2", "surface-2"],
  ["sun-3", "surface"],
  // The activity heatmap on a card: an empty day (a dot) and the four filled steps.
  ["border-strong", "surface"],
  ["heat-1", "surface"],
  ["heat-2", "surface"],
  ["heat-3", "surface"],
  ["heat-4", "surface"],
];

const UI_PAIRS: [string, string][] = [
  ["border-strong", "surface"],
  ["border-strong", "bg"],
  ["accent", "surface-2"],
  ["border-strong", "surface-2"],
  ["data", "surface-2"],
];

describe.each([
  ["light", ":root {"],
  ["dark", ':root[data-theme="dark"] {'],
  ["dark (system setting)", ':root:not([data-theme="light"]) {'],
])("%s theme", (_name, selector) => {
  const t = tokens(selector);

  it.each(TEXT_PAIRS)("%s on %s is readable (AA 4.5:1)", (fg, bg) => {
    expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(UI_PAIRS)("%s against %s is visible (AA 3:1)", (fg, bg) => {
    expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(3);
  });

  it.each(LARGE_PAIRS)("%s on %s is readable as large text or a graphic (AA 3:1)", (fg, bg) => {
    expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(3);
  });

  it("defines every colour the stylesheet hands to Tailwind", () => {
    const used = [...css.matchAll(/--color-[a-z0-9-]+:\s*var\(--([a-z0-9-]+)\)/g)].map(
      (m) => m[1]!,
    );
    const hexless = new Set(["overlay"]);
    expect(used.filter((name) => !hexless.has(name) && !t[name])).toEqual([]);
  });
});

it("the warm paper theme is the default, and dark is a choice or the system setting", () => {
  // Paper is light and ink is dark in the block that applies with no choice made.
  const light = tokens(":root {");
  expect(luminance(light.bg!)).toBeGreaterThan(0.85);
  expect(luminance(light.text!)).toBeLessThan(0.05);
  expect(css).toMatch(/:root\[data-theme="dark"\]/);
  expect(css).toMatch(/@media \(prefers-color-scheme: dark\)/);
});

it("motion stops for people who ask for less of it", () => {
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
  expect(reduced).toMatch(/animation-duration: 0\.01ms !important/);
  expect(reduced).toMatch(/animation-iteration-count: 1 !important/);
  expect(reduced).toMatch(/transition-duration: 0\.01ms !important/);
});

describe.each([
  ["light", ":root {"],
  ["dark", ':root[data-theme="dark"] {'],
])("the heatmap steps in the %s theme", (_name, start) => {
  const t = tokens(start);
  it("each step is told from the next by lightness, not by hue alone", () => {
    const steps = [1, 2, 3, 4].map((n) => luminance(t[`heat-${n}`]!));
    const rising = luminance(t.surface!) < 0.5;
    for (let i = 1; i < steps.length; i++) {
      // Away from the card: darker on paper, lighter on the dark theme.
      expect(rising ? steps[i]! > steps[i - 1]! : steps[i]! < steps[i - 1]!).toBe(true);
      expect(contrast(t[`heat-${i}`]!, t[`heat-${i + 1}`]!)).toBeGreaterThanOrEqual(1.3);
    }
  });
});

it("both dark blocks define the same colours", () => {
  expect(tokens(':root:not([data-theme="light"]) {')).toEqual(tokens(':root[data-theme="dark"] {'));
});
