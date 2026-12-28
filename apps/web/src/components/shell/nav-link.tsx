"use client";

import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";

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
  // The link lights up on the click itself, before the page has arrived, so a
  // slow page never looks like a click that did nothing. `asked` remembers the
  // page the click was made on; once the address changes it no longer applies.
  const [asked, setAsked] = useState<string | null>(null);
  const active = isActive(pathname, href) || asked === pathname;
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
      aria-current={isActive(pathname, href) ? "page" : undefined}
      aria-busy={asked === pathname && !isActive(pathname, href) ? true : undefined}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        setAsked(pathname);
      }}
      className={cn(className, active && activeClassName)}
    >
      {children}
    </IntentLink>
  );
}
