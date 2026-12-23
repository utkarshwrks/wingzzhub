import { Lock } from "lucide-react";
import type { ReactNode } from "react";

import { WingMark } from "@/components/brand/art";
import { Badge } from "@/components/ui/badge";
import { IntentLink } from "@/components/ui/intent-link";
import { cn } from "@/lib/utils";

import { Logo } from "./logo";
import { MoreMenu } from "./more-menu";
import type { NavItem } from "./nav";
import { NavLink } from "./nav-link";
import { ThemeToggle } from "./theme-toggle";
import { UserMenu } from "./user-menu";

interface AppShellProps {
  nav: NavItem[];
  user: { name: string; email: string };
  homeHref: string;
  /** Short label beside the logo, e.g. "Admin". */
  area?: string;
  navLabel: string;
  /** Room for wide tables: the staff area. Reading pages stay narrower. */
  wide?: boolean;
  children: ReactNode;
}

/**
 * The frame around every signed-in page.
 *
 * Phone: a slim top bar and a bottom tab bar with the four or five main
 * destinations (thumb reach). Desktop: a sidebar with everything.
 */
export function AppShell({ nav, user, homeHref, area, navLabel, wide, children }: AppShellProps) {
  const primary = nav.filter((item) => item.primary && item.state !== "soon").slice(0, 4);
  const hasMore = nav.length > primary.length;

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[17rem_1fr]">
      <a
        href="#main"
        className="focus:bg-primary focus:text-on-primary sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-full focus:px-4 focus:py-2"
      >
        Skip to content
      </a>

      <aside className="border-border bg-surface/80 sticky top-0 hidden h-dvh flex-col border-r lg:flex">
        <div className="flex h-18 shrink-0 items-center justify-between gap-2 px-5">
          <IntentLink href={homeHref} aria-label="WINGZHub home" className="rounded-full">
            <Logo size={34} />
          </IntentLink>
          {area ? <Badge tone="accent">{area}</Badge> : null}
        </div>
        <nav aria-label={navLabel} className="flex-1 overflow-y-auto px-3 pt-2 pb-4">
          <ul className="flex flex-col gap-1">
            {nav.map((item) => (
              <li key={item.href}>
                <NavLink
                  href={item.href}
                  disabled={item.state === "soon"}
                  className="text-muted hover:bg-surface-2 hover:text-text flex min-h-11 items-center gap-3 rounded-full px-4 text-[0.9375rem] font-medium transition-colors"
                  activeClassName="bg-accent-soft text-on-accent-soft hover:bg-accent-soft hover:text-on-accent-soft font-bold"
                >
                  <item.icon className="size-[1.15rem] shrink-0" aria-hidden="true" />
                  <span className="flex-1">{item.label}</span>
                  {item.state === "soon" ? <Badge>Soon</Badge> : null}
                  {item.state === "locked" ? (
                    <Lock className="size-4" aria-label="Not open to you" />
                  ) : null}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <p className="text-muted border-border flex shrink-0 items-center gap-2 border-t px-6 py-4 text-xs font-semibold">
          <WingMark className="size-4" />
          WINGZ Academy
        </p>
      </aside>

      <div className="flex min-w-0 flex-col">
        <header className="border-border bg-bg/85 sticky top-0 z-30 flex h-14 items-center justify-between gap-2 border-b px-4 backdrop-blur lg:h-16 lg:border-transparent lg:px-8">
          <div className="flex items-center gap-2 lg:invisible">
            <IntentLink href={homeHref} aria-label="WINGZHub home" className="rounded-full">
              <Logo size={32} />
            </IntentLink>
            {area ? <Badge tone="accent">{area}</Badge> : null}
          </div>
          <div className="flex items-center gap-1">
            <ThemeToggle />
            <UserMenu name={user.name} email={user.email} />
          </div>
        </header>

        <main
          id="main"
          className={cn(
            "mx-auto w-full flex-1 px-4 pt-5 pb-28 sm:px-6 lg:px-8 lg:pt-4 lg:pb-16",
            wide ? "max-w-7xl" : "max-w-5xl",
          )}
        >
          {children}
        </main>
      </div>

      <nav
        aria-label={`${navLabel} (main)`}
        className="safe-bottom border-border bg-surface/95 fixed inset-x-0 bottom-0 z-30 border-t shadow-[0_-6px_20px_-12px_rgb(60_40_20/0.25)] backdrop-blur lg:hidden"
      >
        <ul className="mx-auto flex max-w-md">
          {primary.map((item) => (
            <li key={item.href} className="flex-1">
              <NavLink
                href={item.href}
                className="text-muted flex h-16 flex-col items-center justify-center gap-0.5 text-xs font-semibold"
                activeClassName="text-on-accent-soft font-bold [&>span:first-child]:bg-accent-soft [&>span:first-child]:text-on-accent-soft"
              >
                <span className="flex h-8 w-16 items-center justify-center rounded-full transition-colors">
                  <item.icon className="size-5" aria-hidden="true" />
                </span>
                {item.label}
              </NavLink>
            </li>
          ))}
          {hasMore ? (
            <li className="flex-1">
              <MoreMenu label={navLabel}>
                <ul className="-mx-2 flex flex-col">
                  {nav.map((item) => (
                    <li key={item.href}>
                      <NavLink
                        href={item.href}
                        disabled={item.state === "soon"}
                        className="text-text hover:bg-surface-2 flex min-h-12 items-center gap-3 rounded-full px-4 font-medium"
                        activeClassName="bg-accent-soft text-on-accent-soft hover:bg-accent-soft font-bold [&>svg]:text-on-accent-soft"
                      >
                        <item.icon className="text-muted size-5 shrink-0" aria-hidden="true" />
                        <span className="flex-1">{item.label}</span>
                        {item.state === "soon" ? <Badge>Soon</Badge> : null}
                        {item.state === "locked" ? (
                          <Lock className="text-muted size-4" aria-label="Not open to you" />
                        ) : null}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </MoreMenu>
            </li>
          ) : null}
        </ul>
      </nav>
    </div>
  );
}
