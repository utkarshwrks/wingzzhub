import Link from "next/link";
import type { ReactNode } from "react";

import { displayItalic } from "@/app/fonts-accent";
import { SunLine, WingArt } from "@/components/brand/art";
import { Logo } from "@/components/shell/logo";
import { ThemeToggle } from "@/components/shell/theme-toggle";
import { cn } from "@/lib/utils";

/**
 * The frame around login, sign-up and password pages.
 *
 * Phones get one column: the form, and nothing in its way. Wide screens add a
 * second pane with the wing and a line of encouragement; it is decoration and
 * is hidden from screen readers.
 */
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
    <div
      className={cn(
        "grid min-h-dvh grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]",
        displayItalic.variable,
      )}
    >
      <div className="flex min-w-0 flex-col">
        <header className="flex h-16 items-center justify-between px-4 sm:px-8">
          <Link href="/" aria-label="WINGZHub home" className="rounded-full">
            <Logo size={32} />
          </Link>
          <ThemeToggle />
        </header>
        <main
          id="main"
          className="flex flex-1 items-start justify-center px-4 pt-6 pb-12 sm:items-center sm:px-8 sm:pt-0"
        >
          <div className="w-full max-w-sm">
            <SunLine />
            <h1 className="mt-4 text-3xl font-semibold">{title}</h1>
            {subtitle ? <p className="text-muted mt-2 text-pretty">{subtitle}</p> : null}
            <div className="mt-7">{children}</div>
            {footer ? <div className="text-muted mt-7 text-sm">{footer}</div> : null}
          </div>
        </main>
      </div>

      <aside
        aria-hidden="true"
        className="bg-ink text-on-ink relative hidden overflow-hidden lg:flex lg:flex-col lg:gap-12 lg:p-14 xl:p-20"
      >
        <p className="eyebrow relative opacity-70">WINGZ Academy</p>
        <WingArt
          plain
          className="pointer-events-none absolute -right-24 -bottom-16 w-[40rem] max-w-none"
        />
        <div className="relative max-w-md">
          <p className="font-display text-4xl leading-[1.1] font-semibold xl:text-5xl xl:leading-[1.08]">
            Every confident speaker began with{" "}
            <span className="text-sun-1 font-(family-name:--font-fraunces-italic) font-medium italic">
              one shaky sentence.
            </span>
          </p>
          <p className="mt-5 text-lg opacity-80">Say yours here. We will help with the next one.</p>
        </div>
      </aside>
    </div>
  );
}
