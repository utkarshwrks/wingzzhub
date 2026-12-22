"use client";

import { Menu } from "lucide-react";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";

import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";

/**
 * The last tab on a phone: opens a sheet with every section, so nothing is
 * desktop-only. The sheet is tied to the page it was opened on, so choosing a
 * section closes it.
 */
export function MoreMenu({ label, children }: { label: string; children: ReactNode }) {
  const pathname = usePathname();
  const [openedOn, setOpenedOn] = useState<string | null>(null);

  return (
    <Dialog
      open={openedOn === pathname}
      onOpenChange={(open) => setOpenedOn(open ? pathname : null)}
    >
      <DialogTrigger className="text-muted flex h-16 w-full flex-col items-center justify-center gap-1 text-xs font-medium">
        <span className="flex h-7 w-14 items-center justify-center rounded-full">
          <Menu className="size-5" aria-hidden="true" />
        </span>
        More
      </DialogTrigger>
      <DialogContent title={label}>{children}</DialogContent>
    </Dialog>
  );
}
