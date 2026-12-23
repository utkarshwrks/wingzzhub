"use client";

import * as Primitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useRef, type ReactNode } from "react";

import { cn } from "@/lib/utils";

export const Dialog = Primitive.Root;
export const DialogTrigger = Primitive.Trigger;
export const DialogClose = Primitive.Close;

// A control that has been switched off cannot take focus: asking it to would
// leave focus on nothing, the same as if it had gone.
const usable = (element: Element | null | undefined): element is HTMLElement =>
  element instanceof HTMLElement &&
  element.isConnected &&
  element !== document.body &&
  !element.matches(":disabled");

/**
 * Where keyboard focus goes when a dialog closes: back to what opened it. If
 * that is gone (the dialog deleted it), to the place the caller names, else to
 * the nearest part of the page around it that still exists. Never to nothing,
 * which would send a keyboard or screen-reader user back to the top of the page.
 */
export function focusAfterClose(
  opener: Element | null,
  around: readonly Element[],
  preferred?: () => HTMLElement | null,
): HTMLElement | null {
  const target = usable(opener) ? opener : [preferred?.(), ...around].find(usable);
  if (!target) return null;
  if (target.tabIndex < 0 && !target.hasAttribute("tabindex")) target.tabIndex = -1;
  target.focus();
  return target;
}

/** A modal dialog. On phones it rises from the bottom, within thumb reach. */
export function DialogContent({
  title,
  description,
  children,
  className,
  returnFocusTo,
  initialFocus,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
  /** Where focus should go on closing when whatever opened the dialog no longer exists. */
  returnFocusTo?: () => HTMLElement | null;
  /**
   * What gets the keyboard focus when the dialog opens. Without it focus goes
   * to the first control, which is the Close button; a dialog whose point is
   * one field should start in that field.
   */
  initialFocus?: () => HTMLElement | null;
}) {
  const opener = useRef<Element | null>(null);
  const around = useRef<Element[]>([]);
  return (
    <Primitive.Portal>
      <Primitive.Overlay className="bg-overlay fixed inset-0 z-50" />
      <Primitive.Content
        onOpenAutoFocus={(event) => {
          // Still the element that opened the dialog: focus has not moved in yet.
          const from = document.activeElement;
          opener.current = from;
          around.current = [];
          for (let el = from?.parentElement; el && el !== document.body; el = el.parentElement) {
            if (el.matches("li, tr, form")) continue;
            around.current.push(el);
          }
          const first = initialFocus?.();
          if (first) {
            event.preventDefault();
            first.focus();
          }
        }}
        onCloseAutoFocus={(event) => {
          if (focusAfterClose(opener.current, around.current, returnFocusTo)) {
            event.preventDefault();
          }
        }}
        className={cn(
          "safe-bottom border-border bg-surface text-text shadow-lift fixed inset-x-0 bottom-0 z-50 max-h-[90dvh] overflow-y-auto rounded-t-2xl border p-5 sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:p-6",
          className,
        )}
      >
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <Primitive.Title className="font-display text-xl font-semibold">
              {title}
            </Primitive.Title>
            {description ? (
              <Primitive.Description className="text-muted mt-1 text-sm">
                {description}
              </Primitive.Description>
            ) : null}
          </div>
          <Primitive.Close
            aria-label="Close"
            className="tap-target text-muted hover:bg-surface-2 hover:text-text -mt-2 -mr-2 inline-flex items-center justify-center rounded-full"
          >
            <X className="size-5" aria-hidden="true" />
          </Primitive.Close>
        </div>
        {children}
      </Primitive.Content>
    </Primitive.Portal>
  );
}
