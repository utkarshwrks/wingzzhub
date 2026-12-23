"use client";

import { useEffect, useState, type ReactNode } from "react";

type DialogParts = typeof import("./dialog");

// The dialog code, once this tab has loaded it. Code only: nothing of a person's data.
let loaded: DialogParts | null = null;
let loading: Promise<DialogParts> | null = null;

/**
 * Starts loading the dialog code. Call it when someone shows they are about
 * to open a dialog (the pointer or a finger reaches the button, or the
 * keyboard does), so it is there by the time they press.
 */
export function preloadDialog(): Promise<DialogParts> {
  loading ??= import("./dialog").then(
    (parts) => (loaded = parts),
    (error: unknown) => {
      // Offline, say. The next try starts again.
      loading = null;
      throw error;
    },
  );
  return loading;
}

/** For a button that opens a `LazyDialog`: spread onto it. */
export const dialogIntent = {
  onPointerEnter: () => void preloadDialog().catch(() => undefined),
  onTouchStart: () => void preloadDialog().catch(() => undefined),
  onFocus: () => void preloadDialog().catch(() => undefined),
} as const;

/**
 * A dialog whose code is downloaded when it is first needed rather than with
 * the page: a page with a "Cancel" button should not make every visitor
 * download a dialog most of them never open.
 *
 * It is the same dialog as `Dialog` (focus kept inside, Escape, focus given
 * back on closing). The parts are handed to `children` once they are loaded.
 * If they cannot be loaded, the dialog is reported closed again, so pressing
 * the button once more tries again.
 */
export function LazyDialog({
  open,
  onOpenChange,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: (parts: DialogParts) => ReactNode;
}) {
  const [parts, setParts] = useState(loaded);

  useEffect(() => {
    if (!open || parts) return;
    let current = true;
    preloadDialog().then(
      (ready) => {
        if (current) setParts(ready);
      },
      () => {
        if (current) onOpenChange(false);
      },
    );
    return () => {
      current = false;
    };
  }, [open, parts, onOpenChange]);

  if (!parts) return null;
  return (
    <parts.Dialog open={open} onOpenChange={onOpenChange}>
      {children(parts)}
    </parts.Dialog>
  );
}
