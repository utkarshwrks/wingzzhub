import { Lock } from "lucide-react";
import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { IntentLink } from "@/components/ui/intent-link";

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
  children: ReactNode;
}

/**
 * The frame around every signed-in page.
 *
 * Phone: a slim top bar and a bottom tab bar with the four or five main
 * destinations (thumb reach). Desktop: a sidebar with everything.
 */
export function AppShell({ nav, user, homeHref, area, navLabel, children }: AppShellProps) {
  const primary = nav.filter((item) => item.primary && item.state !== "soon").slice(0, 4);
  const hasMore = nav.length > primary.length;

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[16rem_1fr]">
      <a
        href="#main"
        className="focus:bg-primary focus:text-on-primary sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:px-4 focus:py-2"
      >
        Skip to content
      </a>

      <aside className="border-border bg-surface sticky top-0 hidden h-dvh flex-col border-r lg:flex">
        <div className="flex h-16 items-center gap-2 px-5">
          <IntentLink href={homeHref} aria-label="WINGZHub home">
            <Logo />
          </IntentLink>
          {area ? <Badge tone="accent">{area}</Badge> : null}
        </div>
        <nav aria-label={navLabel} className="flex-1 overflow-y-auto px-3 py-2">
          <ul className="flex flex-col gap-0.5">
            {nav.map((item) => (
              <li key={item.href}>
                <NavLink
                  href={item.href}
                  disabled={item.state === "soon"}
                  className="text-muted hover:bg-surface-2 hover:text-text flex min-h-11 items-center gap-3 rounded-md px-3 text-sm font-medium"
                  activeClassName="bg-surface-2 text-text shadow-[inset_3px_0_0_var(--accent)]"
                >
                  <item.icon className="size-5 shrink-0" aria-hidden="true" />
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
      </aside>

      <div className="flex min-w-0 flex-col">
        <header className="border-border bg-surface/95 sticky top-0 z-30 flex h-14 items-center justify-between gap-2 border-b px-4 backdrop-blur lg:h-16 lg:px-8">
          <div className="flex items-center gap-2 lg:invisible">
            <IntentLink href={homeHref} aria-label="WINGZHub home">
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
          className="mx-auto w-full max-w-5xl flex-1 px-4 pt-5 pb-28 lg:px-8 lg:pt-8 lg:pb-12"
        >
          {children}
        </main>
      </div>

      <nav
        aria-label={`${navLabel} (main)`}
        className="safe-bottom border-border bg-surface fixed inset-x-0 bottom-0 z-30 border-t lg:hidden"
      >
        <ul className="mx-auto flex max-w-md">
          {primary.map((item) => (
            <li key={item.href} className="flex-1">
              <NavLink
                href={item.href}
                className="text-muted flex h-16 flex-col items-center justify-center gap-1 text-xs font-medium"
                activeClassName="text-text [&>span:first-child]:bg-accent-soft [&>span:first-child]:text-on-accent-soft"
              >
                <span className="flex h-7 w-14 items-center justify-center rounded-full">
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
                        className="text-text hover:bg-surface-2 flex min-h-12 items-center gap-3 rounded-md px-3 font-medium"
                        activeClassName="bg-surface-2"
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
