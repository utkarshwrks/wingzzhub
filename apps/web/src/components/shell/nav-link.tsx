"use client";

import { usePathname } from "next/navigation";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";

import { IntentLink } from "@/components/ui/intent-link";
import { cn } from "@/lib/utils";

/**
 * The one link that was clicked and whose page has not arrived yet: where the
 * click was made and where it leads. Shared by every copy of the menu, so only
 * the last link clicked is lit, and cleared as soon as the address changes.
 */
let asked: { from: string; href: string } | null = null;
const listeners = new Set<() => void>();
function setAsked(next: typeof asked) {
  asked = next;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const readAsked = () => asked;
const noneAsked = () => null;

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
  // slow page never looks like a click that did nothing.
  const pending = useSyncExternalStore(subscribe, readAsked, noneAsked);
  useEffect(() => {
    // The address changed: whatever was asked for has arrived or was given up.
    if (asked && asked.from !== pathname) setAsked(null);
  }, [pathname]);
  const current = isActive(pathname, href);
  const waiting = pending?.href === href && pending.from === pathname && !current;
  // While one page is on its way, the page being left stops looking current.
  const active = waiting || (current && !(pending && pending.from === pathname));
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
      aria-current={current ? "page" : undefined}
      aria-busy={waiting ? true : undefined}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        setAsked(current ? null : { from: pathname, href });
      }}
      className={cn(className, active && activeClassName)}
    >
      {children}
    </IntentLink>
  );
}
