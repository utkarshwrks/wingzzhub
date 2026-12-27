import type { Metadata } from "next";

import { AiHealthScreen } from "@/features/admin/ai/ai-health-screen";
import { requireAdmin } from "@/features/admin/require-role";

export const metadata: Metadata = { title: "AI health" };

export default async function Page() {
  await requireAdmin();
  return <AiHealthScreen />;
}
