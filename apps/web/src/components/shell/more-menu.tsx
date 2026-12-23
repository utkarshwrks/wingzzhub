"use client";

import { Menu } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";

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
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className="text-muted flex h-16 w-full flex-col items-center justify-center gap-1 text-xs font-medium">
        <span className="flex h-7 w-14 items-center justify-center rounded-full">
          <Menu className="size-5" aria-hidden="true" />
        </span>
        More
      </DialogTrigger>
      <DialogContent title={label}>
        {/* Choosing the section already shown changes no address: close anyway. */}
        <div
          onClick={(event) => {
            if ((event.target as Element).closest("a[href]")) setOpen(false);
          }}
        >
          {children}
        </div>
      </DialogContent>
    </Dialog>
  );
}
