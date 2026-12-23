"use client";

import { useRef, useState, type ReactNode } from "react";

import { Alert } from "./alert";
import { Button, type ButtonProps } from "./button";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "./dialog";

/**
 * A button that asks before doing something that cannot be undone. The dialog
 * closes itself when `onConfirm` resolves, and stays open if it throws. Pass
 * the failure as `error` to show it inside the dialog, next to the buttons.
 */
export function ConfirmButton({
  title,
  description,
  confirmLabel,
  onConfirm,
  children,
  danger = true,
  error,
  onOpenChange,
  returnFocusTo,
  ...button
}: Omit<ButtonProps, "onClick" | "title"> & {
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => Promise<unknown>;
  children: ReactNode;
  danger?: boolean;
  /** Why the last try failed, shown inside the open dialog. */
  error?: ReactNode;
  /** Told when the dialog opens or closes, e.g. to clear an old error. */
  onOpenChange?: (open: boolean) => void;
  /** Where focus goes afterwards when the action removed this button (e.g. a deleted row). */
  returnFocusTo?: () => HTMLElement | null;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // Set in the same tick as the first tap: a second tap before the button has
  // been drawn as disabled must not run the action twice.
  const running = useRef(false);

  function change(next: boolean) {
    setOpen(next);
    onOpenChange?.(next);
  }

  async function confirm() {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await onConfirm();
      change(false);
    } catch {
      // The caller shows the error; keep the dialog open so the user can retry or cancel.
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogTrigger asChild>
        <Button variant={danger ? "danger" : "primary"} {...button}>
          {children}
        </Button>
      </DialogTrigger>
      <DialogContent title={title} description={description} returnFocusTo={returnFocusTo}>
        {error ? (
          <Alert tone="danger" className="mb-4">
            {error}
          </Alert>
        ) : null}
        <div className="flex justify-end gap-2">
          <DialogClose asChild>
            <Button variant="secondary">Cancel</Button>
          </DialogClose>
          <Button
            variant={danger ? "danger" : "primary"}
            loading={busy}
            onClick={() => void confirm()}
          >
            {confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
