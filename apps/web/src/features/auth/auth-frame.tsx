import type { ReactNode } from "react";

import { Logo } from "@/components/shell/logo";
import { ThemeToggle } from "@/components/shell/theme-toggle";

/** The frame around login, sign-up and password pages. */
export function AuthFrame({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 items-center justify-between px-4 sm:px-6">
        <Logo size={32} />
        <ThemeToggle />
      </header>
      <main
        id="main"
        className="flex flex-1 items-start justify-center px-4 pt-6 pb-10 sm:items-center sm:pt-0"
      >
        <div className="w-full max-w-sm">
          <h1 className="text-2xl font-bold">{title}</h1>
          {subtitle ? <p className="text-muted mt-1.5">{subtitle}</p> : null}
          <div className="mt-6">{children}</div>
          {footer ? <div className="text-muted mt-6 text-sm">{footer}</div> : null}
        </div>
      </main>
    </div>
  );
}
