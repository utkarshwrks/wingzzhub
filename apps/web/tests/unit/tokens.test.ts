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
];

const UI_PAIRS: [string, string][] = [
  ["border-strong", "surface"],
  ["border-strong", "bg"],
  ["accent", "surface-2"],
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
});

it("both dark blocks define the same colours", () => {
  expect(tokens(':root:not([data-theme="light"]) {')).toEqual(tokens(':root[data-theme="dark"] {'));
});
