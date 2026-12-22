"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

function isActive(pathname: string, href: string): boolean {
  if (href === "/" || href === "/admin") return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** A navigation link that knows whether it is the current page. */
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
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(className, active && activeClassName)}
    >
      {children}
    </Link>
  );
}
