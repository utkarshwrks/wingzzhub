"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";

/**
 * Shows a temporary password once.
 *
 * The password exists only in the caller's component state. Closing the
 * dialog calls `onClose`, where the caller must drop it AND call `reset()` on
 * the mutation that returned it (with `gcTime: 0`), because a finished
 * mutation keeps its result too. It is never written to storage, to the
 * address bar or to a log, and it cannot be shown again.
 */
export function TempPasswordDialog({
  password,
  who,
  onClose,
}: {
  /** The password to show, or null when there is nothing to show. */
  password: string | null;
  /** Who it belongs to, e.g. an email address. */
  who: string;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState<"no" | "yes" | "failed">("no");

  function close() {
    setCopied("no");
    onClose();
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied("yes");
    } catch {
      setCopied("failed");
    }
  }

  return (
    <Dialog
      open={password !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      {password !== null ? (
        <DialogContent
          title="Temporary password"
          description={`For ${who}. They must choose their own password when they next sign in.`}
        >
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-2">
              <code
                data-testid="temp-password"
                className="border-border-strong bg-surface-2 flex min-h-11 min-w-0 flex-1 items-center rounded-md border px-3 font-mono text-base break-all select-all"
              >
                {password}
              </code>
              <Button variant="secondary" onClick={() => void copy(password)}>
                {copied === "yes" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                {copied === "yes" ? "Copied" : "Copy"}
              </Button>
            </div>
            <p role="status" className="sr-only">
              {copied === "yes" ? "Password copied." : ""}
            </p>
            {copied === "failed" ? (
              <Alert tone="danger">
                Could not copy. Select the password above and copy it yourself.
              </Alert>
            ) : null}
            <Alert tone="warning" live={false}>
              This is shown only once and is not saved anywhere. Share it now. If it is lost, reset
              the password again.
            </Alert>
            <div className="flex justify-end">
              <Button onClick={close}>Done</Button>
            </div>
          </div>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
