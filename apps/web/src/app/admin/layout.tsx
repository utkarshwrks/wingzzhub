import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { AppShell } from "@/components/shell/app-shell";
import { ADMIN_NAV } from "@/components/shell/nav";
import { requireMe } from "@/lib/auth/guard";

/**
 * Everything under /admin is rendered only after the API has confirmed the
 * caller is an admin. Anyone else gets a plain "not found", and none of the
 * admin screens are rendered or linked for them. The API enforces the same
 * rule again on every admin request.
 */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const me = await requireMe();
  if (me.role !== "admin") notFound();
  return (
    <AppShell
      nav={ADMIN_NAV}
      user={{ name: me.full_name, email: me.email }}
      homeHref="/admin"
      area="Admin"
      navLabel="Admin sections"
    >
      {children}
    </AppShell>
  );
}
