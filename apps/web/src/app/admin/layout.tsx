import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { QueryProvider } from "@/app/providers";
import { AppShell } from "@/components/shell/app-shell";
import { ADMIN_NAV, TRAINER_NAV } from "@/components/shell/nav";
import { requireMe } from "@/lib/auth/guard";

/**
 * The frame around everything under /admin.
 *
 * Admins get the whole area. Trainers get the review queue, their counselling
 * sessions and the question bank review, and nothing else: their menu lists
 * only those, and every other admin page calls `requireAdmin()`
 * (src/features/admin/require-role.ts), which answers them with "not found"
 * on the server. Anyone else gets "not found" here, and none of the admin
 * screens are rendered or linked for them. The API enforces the same rules
 * again on every request.
 */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const me = await requireMe();
  if (me.role !== "admin" && me.role !== "trainer") notFound();
  const admin = me.role === "admin";
  return (
    <AppShell
      nav={admin ? ADMIN_NAV : TRAINER_NAV}
      user={{ name: me.full_name, email: me.email }}
      homeHref={admin ? "/admin" : "/admin/reviews"}
      area={admin ? "Admin" : "Trainer"}
      navLabel={admin ? "Admin sections" : "Trainer sections"}
    >
      <QueryProvider>{children}</QueryProvider>
    </AppShell>
  );
}
