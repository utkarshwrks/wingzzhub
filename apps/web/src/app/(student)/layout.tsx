import type { ReactNode } from "react";

import { AppShell } from "@/components/shell/app-shell";
import { DeviceWatch } from "@/components/shell/device-watch";
import { studentNav } from "@/components/shell/nav";
import { Watermark } from "@/components/shell/watermark";
import { requireMe } from "@/lib/auth/guard";

export default async function StudentLayout({ children }: { children: ReactNode }) {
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
