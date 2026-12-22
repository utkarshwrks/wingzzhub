"use client";

import * as Menu from "@radix-ui/react-dropdown-menu";
import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

export const Dropdown = Menu.Root;
export const DropdownTrigger = Menu.Trigger;

export function DropdownContent({ className, ...props }: ComponentProps<typeof Menu.Content>) {
  return (
    <Menu.Portal>
      <Menu.Content
        sideOffset={8}
        align="end"
        className={cn(
          "border-border bg-surface text-text shadow-card z-50 min-w-52 rounded-md border p-1",
          className,
        )}
        {...props}
      />
    </Menu.Portal>
  );
}

export function DropdownItem({ className, ...props }: ComponentProps<typeof Menu.Item>) {
  return (
    <Menu.Item
      className={cn(
        "data-[highlighted]:bg-surface-2 [&_svg]:text-muted flex min-h-11 cursor-pointer items-center gap-2 rounded-sm px-3 text-sm outline-none [&_svg]:size-4",
        className,
      )}
      {...props}
    />
  );
}

export function DropdownLabel({ className, ...props }: ComponentProps<typeof Menu.Label>) {
  return <Menu.Label className={cn("px-3 py-2 text-sm", className)} {...props} />;
}

export function DropdownSeparator() {
  return <Menu.Separator className="bg-border my-1 h-px" />;
}
