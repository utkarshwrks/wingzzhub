import Link from "next/link";

import { cn } from "@/lib/utils";

export interface TabLink {
  href: string;
  label: string;
  count?: number;
}

/**
 * Tabs that are links, so the chosen tab is in the address, survives a
 * refresh, and works before scripts load.
 */
export function LinkTabs({
  label,
  tabs,
  current,
  className,
}: {
  label: string;
  tabs: TabLink[];
  /** The href of the active tab. */
  current: string;
  className?: string;
}) {
  return (
    <nav aria-label={label} className={cn("-mx-4 overflow-x-auto px-4", className)}>
      <ul className="border-border flex min-w-max gap-1 border-b">
        {tabs.map((tab) => {
          const active = tab.href === current;
          return (
            <li key={tab.href}>
              <Link
                href={tab.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "text-muted hover:text-text -mb-px flex min-h-11 items-center gap-2 border-b-2 border-transparent px-3.5 text-sm font-semibold",
                  active &&
                    "border-accent text-text [&>span]:bg-accent-soft [&>span]:text-on-accent-soft",
                )}
              >
                {tab.label}
                {tab.count !== undefined ? (
                  <span className="bg-surface-2 rounded-full px-2 py-0.5 text-xs tabular-nums">
                    {tab.count}
                  </span>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
