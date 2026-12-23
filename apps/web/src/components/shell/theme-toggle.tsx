"use client";

import { Moon, Sun } from "lucide-react";

/**
 * Switches between light and dark. The choice is kept in a cookie so the
 * server can render the right theme on the next visit with no flash. Until a
 * choice is made, the phone's own setting is followed.
 */
export function ThemeToggle() {
  function toggle() {
    const root = document.documentElement;
    const current =
      root.dataset.theme ??
      (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    const next = current === "dark" ? "light" : "dark";
    root.dataset.theme = next;
    document.cookie = `wz_theme=${next}; path=/; max-age=31536000; samesite=lax`;
  }

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label="Switch between light and dark theme"
      className="tap-target text-text hover:bg-surface-2 inline-flex items-center justify-center rounded-full transition-colors"
    >
      <Sun className="dark-only size-5" aria-hidden="true" />
      <Moon className="light-only size-5" aria-hidden="true" />
    </button>
  );
}
