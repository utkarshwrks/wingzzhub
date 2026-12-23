import type { ReactNode } from "react";

import { WingMark } from "@/components/brand/art";
import { PageSkeleton } from "@/components/ui/page-skeleton";
import { Skeleton } from "@/components/ui/state";

import { Logo } from "./logo";

/**
 * The app frame before we know who is signed in: the same sidebar, top bar
 * and bottom bar as `AppShell`, with placeholders where the sections and the
 * account will be. It is sent at once, so the first thing a person sees is
 * the place they are going to, not a blank page. Nothing in it is a link:
 * what may be opened is decided once the API has answered.
 */
export function ShellSkeleton({ children }: { children?: ReactNode }) {
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[17rem_1fr]">
      <aside
        aria-hidden="true"
        className="border-border bg-surface/80 sticky top-0 hidden h-dvh flex-col border-r lg:flex"
      >
        <div className="flex h-18 shrink-0 items-center px-5">
          <Logo size={34} />
        </div>
        <div className="flex flex-1 flex-col gap-1 px-3 pt-2">
          {[70, 55, 62, 48, 66, 58, 52].map((width, i) => (
            <div key={i} className="flex min-h-11 items-center gap-3 px-4">
              <Skeleton className="size-5 shrink-0 rounded-full" />
              <Skeleton className="h-3.5" style={{ width: `${width}%` }} />
            </div>
          ))}
        </div>
        <p className="text-muted border-border flex shrink-0 items-center gap-2 border-t px-6 py-4 text-xs font-semibold">
          <WingMark className="size-4" />
          WINGZ Academy
        </p>
      </aside>

      <div className="flex min-w-0 flex-col">
        <div
          aria-hidden="true"
          className="border-border bg-bg/85 sticky top-0 z-30 flex h-14 items-center justify-between gap-2 border-b px-4 lg:h-16 lg:border-transparent lg:px-8"
        >
          <div className="lg:invisible">
            <Logo size={32} />
          </div>
          <Skeleton className="size-9 rounded-full" />
        </div>
        <main
          id="main"
          className="mx-auto w-full max-w-5xl flex-1 px-4 pt-5 pb-28 sm:px-6 lg:px-8 lg:pt-4 lg:pb-16"
        >
          {children ?? <PageSkeleton />}
        </main>
      </div>

      <div
        aria-hidden="true"
        className="safe-bottom border-border bg-surface/95 fixed inset-x-0 bottom-0 z-30 border-t lg:hidden"
      >
        <div className="mx-auto flex h-16 max-w-md items-center justify-around px-4">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="flex flex-col items-center gap-1.5">
              <Skeleton className="h-6 w-12 rounded-full" />
              <Skeleton className="h-2.5 w-9" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
