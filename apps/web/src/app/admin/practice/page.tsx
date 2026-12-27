import type { Metadata } from "next";

import { requireStaff } from "@/features/admin/require-role";
import { PracticeScreen } from "@/features/admin/weekly/practice-screen";

export const metadata: Metadata = { title: "Practice sets" };

export default async function Page() {
  await requireStaff();
  return <PracticeScreen />;
}
