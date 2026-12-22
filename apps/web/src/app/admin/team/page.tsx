import type { Metadata } from "next";

import { requireAdmin } from "@/features/admin/require-role";
import { TeamScreen } from "@/features/admin/team/team-screen";

export const metadata: Metadata = { title: "Team" };

export default async function TeamPage() {
  await requireAdmin();
  return <TeamScreen />;
}
