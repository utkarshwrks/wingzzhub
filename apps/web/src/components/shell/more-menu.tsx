"use client";

import { Menu, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/**
 * The sheet itself: a modal dialog that rises from the bottom of a phone.
 *
 * Written by hand so that no dialog library is loaded with every page for
 * the one sheet in the frame. While it is open it behaves as a modal must:
 * focus moves into it and Tab stays inside, the page behind cannot be
 * reached (it is made inert, for screen readers too) and does not scroll,
 * Escape or a tap outside closes it, and focus goes back to the button that
 * opened it.
 */
function Sheet({
  id,
  title,
  onClose,
  returnFocusTo,
  children,
}: {
  id: string;
  title: string;
  onClose: () => void;
  returnFocusTo: () => HTMLElement | null;
  children: ReactNode;
}) {
  const layer = useRef<HTMLDivElement | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  // The latest of each, without re-running the effect below when they change.
  const latest = useRef({ onClose, returnFocusTo });
  useEffect(() => {
    latest.current = { onClose, returnFocusTo };
  });

  useEffect(() => {
    const self = layer.current;
    if (!self) return;
    // Everything else on the page is out of reach while the sheet is open.
    const behind = Array.from(document.body.children).filter(
      (el) => el !== self && !el.hasAttribute("inert"),
    );
    for (const el of behind) el.setAttribute("inert", "");
    const root = document.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = "hidden";

    (panel.current?.querySelector<HTMLElement>(FOCUSABLE) ?? panel.current)?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        latest.current.onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      for (const el of behind) el.removeAttribute("inert");
      root.style.overflow = overflow;
      const opener = latest.current.returnFocusTo();
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  return createPortal(
    <div ref={layer}>
      <div className="bg-overlay fixed inset-0 z-50" onClick={onClose} />
      <div
        ref={panel}
        id={id}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key !== "Tab") return;
          // Tab goes round inside the sheet, never out to the browser's bars.
          const all = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE));
          const first = all[0];
          const last = all[all.length - 1];
          if (!first || !last) {
            event.preventDefault();
          } else if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }}
        className="safe-bottom border-border bg-surface text-text shadow-card shadow-lift fixed inset-x-0 bottom-0 z-50 max-h-[90dvh] overflow-y-auto rounded-t-2xl border p-5 outline-none sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl"
      >
        <div className="mb-4 flex items-start justify-between gap-4">
          <h2 id={`${id}-title`} className="font-display text-xl font-semibold">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="tap-target text-muted hover:bg-surface-2 -mt-2 -mr-2 inline-flex items-center justify-center rounded-full"
          >
            <X className="size-5" aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/**
 * The last tab on a phone: opens a sheet with every section, so nothing is
 * desktop-only.
 *
 * The sheet never outlives the page it was opened on: it closes when the
 * address changes (a section was chosen), on Back and Forward, and when the
 * browser shows the page again from its history cache. Otherwise pressing
 * Back would bring the sheet back up over the page.
 */
export function MoreMenu({ label, children }: { label: string; children: ReactNode }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [openedOn, setOpenedOn] = useState(pathname);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const id = useId();

  // Closing during render, not in an effect, so the sheet is never painted
  // open on the page that was navigated to.
  if (openedOn !== pathname) {
    setOpenedOn(pathname);
    setOpen(false);
  }

  useEffect(() => {
    const close = () => setOpen(false);
    window.addEventListener("pageshow", close);
    window.addEventListener("popstate", close);
    return () => {
      window.removeEventListener("pageshow", close);
      window.removeEventListener("popstate", close);
    };
  }, []);

  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(true)}
        className="text-muted flex h-16 w-full flex-col items-center justify-center gap-0.5 text-xs font-semibold"
      >
        <span className="flex h-8 w-16 items-center justify-center rounded-full">
          <Menu className="size-5" aria-hidden="true" />
        </span>
        More
      </button>
      {open ? (
        <Sheet
          id={id}
          title={label}
          onClose={() => setOpen(false)}
          returnFocusTo={() => trigger.current}
        >
          {/* Choosing the section already shown changes no address: close anyway. */}
          <div
            onClick={(event) => {
              if ((event.target as Element).closest("a[href]")) setOpen(false);
            }}
          >
            {children}
          </div>
        </Sheet>
      ) : null}
    </>
  );
}
