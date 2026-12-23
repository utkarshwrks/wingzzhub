import { Suspense, type ReactNode } from "react";

import { AppShell } from "@/components/shell/app-shell";
import { DeviceWatch } from "@/components/shell/device-watch";
import { studentNav } from "@/components/shell/nav";
import { ShellSkeleton } from "@/components/shell/shell-skeleton";
import { Watermark } from "@/components/shell/watermark";
import { requireMe } from "@/lib/auth/guard";

/** The real frame, once the API has said who is signed in and what they may open. */
async function StudentFrame({ children }: { children: ReactNode }) {
  const me = await requireMe();
  return (
    <>
      <AppShell
        nav={studentNav(me.features)}
        user={{ name: me.full_name, email: me.email }}
        homeHref="/"
        navLabel="Sections"
      >
        {children}
      </AppShell>
      {me.role === "student" ? (
        <>
          <Watermark name={me.full_name} phone={me.phone} />
          <DeviceWatch />
        </>
      ) : null}
    </>
  );
}

/**
 * The outline of the frame is sent at once and the real one replaces it when
 * "who is signed in" has been answered, so a slow API never means a blank
 * screen. No page content is rendered into the outline: pages still render
 * only inside the real frame, after the sign-in check.
 */
export default function StudentLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<ShellSkeleton />}>
      <StudentFrame>{children}</StudentFrame>
    </Suspense>
  );
}
