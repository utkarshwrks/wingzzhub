import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { DashboardScreen } from "@/features/admin/dashboard/dashboard-screen";
import { requireAdmin } from "@/features/admin/require-role";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Admin" };

export default async function AdminPage() {
  // A trainer's home is the review queue.
  const me = await requireMe();
  if (me.role === "trainer") redirect("/admin/reviews");
  await requireAdmin();
  return <DashboardScreen />;
}
