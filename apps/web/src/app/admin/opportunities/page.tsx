import type { Metadata } from "next";

import { OpportunitiesScreen } from "@/features/admin/opportunities/opportunities-screen";
import { requireStaff } from "@/features/admin/require-role";

export const metadata: Metadata = { title: "Internships and jobs" };

export default async function Page() {
  const me = await requireStaff();
  return <OpportunitiesScreen isAdmin={me.role === "admin"} />;
}
