"use client";

import { Lock, Menu } from "lucide-react";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";

import type { NavItem } from "./nav";
import { NavLink } from "./nav-link";

/** The last tab on a phone: opens a sheet with every section, so nothing is desktop-only. */
export function MoreMenu({ nav, label }: { nav: NavItem[]; label: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className="text-muted flex h-16 w-full flex-col items-center justify-center gap-1 text-xs font-medium">
        <span className="flex h-7 w-14 items-center justify-center rounded-full">
          <Menu className="size-5" aria-hidden="true" />
        </span>
        More
      </DialogTrigger>
      <DialogContent title={label}>
        <ul className="-mx-2 flex flex-col">
          {nav.map((item) => (
            <li key={item.href}>
              <NavLink
                href={item.href}
                disabled={item.state === "soon"}
                onNavigate={() => setOpen(false)}
                className="text-text hover:bg-surface-2 flex min-h-12 items-center gap-3 rounded-md px-3 font-medium"
                activeClassName="bg-surface-2"
              >
                <item.icon className="text-muted size-5 shrink-0" aria-hidden="true" />
                <span className="flex-1">{item.label}</span>
                {item.state === "soon" ? <Badge>Soon</Badge> : null}
                {item.state === "locked" ? (
                  <Lock className="text-muted size-4" aria-label="Needs enrolment" />
                ) : null}
              </NavLink>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
