"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { IntentLink } from "@/components/ui/intent-link";
import { cn } from "@/lib/utils";

function isActive(pathname: string, href: string): boolean {
  if (href === "/" || href === "/admin") return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * A navigation link that knows whether it is the current page.
 *
 * The frame holds every section two or three times over (sidebar, tab bar,
 * More sheet), so these links fetch ahead only on intent (see `IntentLink`).
 */
export function NavLink({
  href,
  children,
  className,
  activeClassName,
  disabled,
}: {
  href: string;
  children: ReactNode;
  className?: string;
  activeClassName?: string;
  disabled?: boolean;
}) {
  const pathname = usePathname();
  const active = isActive(pathname, href);
  if (disabled) {
    return (
      <span aria-disabled="true" className={cn(className, "cursor-default")}>
        {children}
      </span>
    );
  }
  return (
    <IntentLink
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(className, active && activeClassName)}
    >
      {children}
    </IntentLink>
  );
}
